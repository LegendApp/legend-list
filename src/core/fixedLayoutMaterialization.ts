import { EDGE_POSITION_EPSILON } from "@/constants";
import { getContentInsetTop } from "@/core/clampScrollOffset";
import { getDataItem } from "@/core/IndexedData";
import type { ActiveLayoutStore } from "@/core/LayoutStoreRuntime";
import { getObservedScrollOffset } from "@/core/observedScroll";
import { PrefixLayoutStore } from "@/core/PrefixLayoutStore";
import {
    getBufferedRenderEnd,
    getRenderBufferMultiplier,
    getRenderScrollOffset,
    getRenderViewportEnd,
} from "@/core/renderScrollRange";
import { Platform } from "@/platform/Platform";
import { getContentSize } from "@/state/getContentSize";
import type { StateContext } from "@/state/state";
import { getEffectiveDrawDistance } from "@/utils/getEffectiveDrawDistance";
import { getFixedItemLayoutSize } from "@/utils/getItemSize";
import { roundSize } from "@/utils/helpers";
import { getLayoutStorePropEstimatedSize } from "@/utils/layoutMeasurement";
import { isHorizontalRTL } from "@/utils/rtl";

function materializeLayoutStoreItem(
    ctx: StateContext,
    store: ActiveLayoutStore,
    index: number,
    averageSizeMode?: "replace" | "grow",
) {
    const { state } = ctx;
    const existingKey = state.idCache[index];
    const knownSize = existingKey === undefined ? undefined : state.sizesKnown.get(existingKey);
    if (knownSize !== undefined) return store.setMeasuredSize(index, knownSize);

    const item = getDataItem(state, index);
    const itemType = averageSizeMode && item !== undefined ? (state.props.getItemType?.(item, index) ?? "") : undefined;
    const fixedSize = getFixedItemLayoutSize(ctx, index, item, itemType === undefined ? undefined : { itemType });
    if (fixedSize !== undefined) {
        const didChange = store.setMeasuredSize(index, fixedSize);
        if (existingKey !== undefined) {
            state.sizesKnown.set(existingKey, fixedSize);
            state.sizes.set(existingKey, fixedSize);
            state.fixedItemSizeKeys ??= new Set();
            state.fixedItemSizeKeys.add(existingKey);
        }
        return didChange;
    }
    if (itemType !== undefined && store instanceof PrefixLayoutStore) {
        const average = state.averageSizes[itemType];
        if (average?.num > 0) {
            const size = roundSize(average.avg);
            if (averageSizeMode === "replace" || size > store.getSize(index)) {
                return store.setCachedSize(index, size);
            }
        } else if (averageSizeMode === "replace") {
            const size = getLayoutStorePropEstimatedSize(ctx);
            if (size > store.getSize(index)) {
                return store.setCachedSize(index, size);
            }
        }
    }
    return false;
}

// A smaller learned estimate at publication would expose more unresolved rows before the anchor.
export function materializePrependedPredecessor(ctx: StateContext, index: number) {
    const { state } = ctx;
    const store = state.layoutStoreRuntime?.store;
    const didChange =
        store instanceof PrefixLayoutStore &&
        store.findFirstUnknownIndex(index) === index &&
        materializeLayoutStoreItem(ctx, store, index, "grow");
    if (didChange) state.containerSyncAdjust = undefined;
    return didChange;
}

export function materializeFixedLayoutStoreRange(ctx: StateContext, startIndex: number, endIndex: number) {
    const state = ctx.state;
    const store = state.layoutStoreRuntime?.store;
    let didChange = false;

    if (store && state.props.getFixedItemSize) {
        const start = Math.max(0, Math.trunc(startIndex));
        const end = Math.min(store.length - 1, Math.trunc(endIndex));
        for (let index = start; index <= end; index++) {
            didChange = materializeLayoutStoreItem(ctx, store, index) || didChange;
        }
    }

    if (didChange) state.containerSyncAdjust = undefined;
    return didChange;
}

// Array index navigation resolves the prefix; source navigation remains target-only.
// Initial scroll reuses a prefix resolved for the same data and callbacks; other seeks retry its gaps.
export function materializeFixedLayoutStorePrefix(
    ctx: StateContext,
    index: number | undefined,
    isInitialScroll?: boolean,
) {
    const { data, dataSource, getFixedItemSize, getItemType } = ctx.state.props;
    if (dataSource) return materializeFixedLayoutStoreIndex(ctx, index);
    const runtime = ctx.state.layoutStoreRuntime;
    let didChange = false;
    if (getFixedItemSize && runtime?.store.hasIndex(index)) {
        const { fixedPrefix, store } = runtime;
        const resolved =
            isInitialScroll &&
            fixedPrefix?.data === data &&
            fixedPrefix.getFixedItemSize === getFixedItemSize &&
            fixedPrefix.getItemType === getItemType
                ? fixedPrefix.end
                : -1;
        let next = store.findFirstUnmeasuredIndex(resolved + 1);
        while (next !== undefined && next <= index) {
            didChange = materializeFixedLayoutStoreRange(ctx, next, next) || didChange;
            next = store.findFirstUnmeasuredIndex(next + 1);
        }
        if (index > resolved) runtime.fixedPrefix = { data, end: index, getFixedItemSize, getItemType };
    }
    return didChange;
}

export function materializeFixedLayoutStoreIndex(ctx: StateContext, index: number | undefined) {
    let didChange = false;
    if (index !== undefined && Number.isInteger(index)) {
        didChange = materializeFixedLayoutStoreRange(ctx, index, index);
    }
    return didChange;
}

export function materializeFixedLayoutStoreRangeAtOffsets(ctx: StateContext, startOffset: number, endOffset: number) {
    const store = ctx.state.layoutStoreRuntime?.store;
    let range = store?.findIndexRangeAtOffsets(startOffset, endOffset);
    let didChange = false;

    if (store && range && ctx.state.props.getFixedItemSize) {
        let materializedEnd = range.start - 1;
        let nextEnd = range.end;
        while (nextEnd > materializedEnd) {
            if (!materializeFixedLayoutStoreRange(ctx, materializedEnd + 1, nextEnd)) break;
            didChange = true;
            materializedEnd = nextEnd;
            range = store.findIndexRangeAtOffsets(startOffset, endOffset);
            nextEnd = range?.end ?? materializedEnd;
        }
    }

    return { didChange, range };
}

function getPublicStartSeekBufferedEnd(ctx: StateContext, targetOffset: number, itemOffset: number) {
    const { state } = ctx;
    const startLimit = EDGE_POSITION_EPSILON - getContentInsetTop(ctx);
    if (
        itemOffset + state.scrollLength <= 0 ||
        targetOffset > startLimit ||
        getObservedScrollOffset(ctx) <= startLimit
    ) {
        return;
    }

    const totalSize = getContentSize(ctx, Platform.OS === "web" || !isHorizontalRTL(state));
    const scroll = getRenderScrollOffset(state, itemOffset, totalSize);
    const drawDistance = getEffectiveDrawDistance(ctx);
    const bufferMultiplier = getRenderBufferMultiplier(state, scroll, drawDistance);
    const bufferTop = drawDistance * (2 - bufferMultiplier);
    const bufferBottom = drawDistance * bufferMultiplier;
    const scrollStart = state.props.hasExternalScroll ? scroll : Math.max(0, scroll);
    return getBufferedRenderEnd(
        state,
        getRenderViewportEnd(state, scroll, scrollStart, targetOffset),
        scrollStart - bufferTop,
        bufferTop,
        bufferBottom,
    );
}

export function materializeStartSeekPrefix(
    ctx: StateContext,
    range: number | { targetOffset: number; itemOffset: number },
) {
    const { state } = ctx;
    const store = state.layoutStoreRuntime?.store;
    if (
        !state.props.dataSource ||
        !state.props.getItemType ||
        !(store instanceof PrefixLayoutStore) ||
        store.getEstimatedSize() === 0 ||
        Object.keys(state.averageSizes).length === 0
    ) {
        return false;
    }

    const bufferedEnd =
        typeof range === "number" ? range : getPublicStartSeekBufferedEnd(ctx, range.targetOffset, range.itemOffset);
    if (bufferedEnd === undefined) return false;

    let didChange = false;
    for (
        let index = store.findFirstUnknownIndex();
        index !== undefined && store.getOffset(index) <= bufferedEnd;
        index = store.findFirstUnknownIndex(index + 1)
    ) {
        didChange = materializeLayoutStoreItem(ctx, store, index, "replace") || didChange;
    }
    if (didChange) state.containerSyncAdjust = undefined;
    return didChange;
}
