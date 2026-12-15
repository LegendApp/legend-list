import { EDGE_POSITION_EPSILON } from "@/constants";
import { getContentInsetTop } from "@/core/clampScrollOffset";
import { createContainerAllocation, type PreparedItems } from "@/core/containerItemMetadata";
import { getDataItem, getDataLength } from "@/core/IndexedData";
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
import { roundSize } from "@/utils/helpers";
import { getLayoutStorePropEstimatedSize, resolveFixedItemLayoutSize } from "@/utils/layoutMeasurement";
import { isHorizontalRTL } from "@/utils/rtl";

function materializeLayoutStoreItem(
    ctx: StateContext,
    store: ActiveLayoutStore,
    index: number,
    averageSizeMode?: "replace" | "grow",
    prepared?: PreparedItems,
) {
    const { state } = ctx;
    const existingKey = state.idCache[index];
    const knownSize = existingKey === undefined ? undefined : state.sizesKnown.get(existingKey);
    if (knownSize !== undefined) return store.setMeasuredSize(index, knownSize);

    const request = prepared && (prepared.get(index) ?? createContainerAllocation(state, index));
    const item = request ? request.itemData : getDataItem(state, index);
    const itemType = averageSizeMode && item !== undefined ? (state.props.getItemType?.(item, index) ?? "") : undefined;
    const fixedSize = resolveFixedItemLayoutSize(
        ctx,
        index,
        item,
        existingKey,
        request ?? (itemType === undefined ? undefined : { itemType }),
    );
    // A window can traverse arbitrarily many collapsed rows before finding its first visible one.
    if (request && fixedSize !== 0) prepared!.set(index, request);
    if (fixedSize !== undefined) {
        if (existingKey !== undefined) state.sizes.set(existingKey, fixedSize);
        return store.setMeasuredSize(index, fixedSize);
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
    return didChange;
}

export function materializeFixedLayoutStoreRange(
    ctx: StateContext,
    startIndex: number,
    endIndex: number,
    prepared?: PreparedItems,
) {
    const state = ctx.state;
    const store = state.layoutStoreRuntime?.store;
    let didChange = false;

    if (store && state.props.getFixedItemSize) {
        const start = Math.max(0, Math.trunc(startIndex));
        const end = Math.min(store.length - 1, Math.trunc(endIndex));
        // Only keyed measurements survive edits. Unkeyed hints still need to be
        // resolved when a sparse seek brings them into the mounted window.
        let unresolved = -1;
        for (let index = start; index <= end; index++) {
            const key = state.idCache[index];
            if (key !== undefined && state.sizesKnown.has(key)) {
                if (index > unresolved) unresolved = store.findFirstUnmeasuredIndex(index) ?? store.length;
                if (index < unresolved) continue;
            }
            didChange = materializeLayoutStoreItem(ctx, store, index, undefined, prepared) || didChange;
        }
    }

    return didChange;
}

// Array index navigation resolves the prefix; source navigation remains target-only.
export function materializeFixedLayoutStorePrefix(ctx: StateContext, index: number | undefined) {
    if (ctx.state.props.dataSource) return materializeFixedLayoutStoreIndex(ctx, index);
    const store = ctx.state.layoutStoreRuntime?.store;
    let didChange = false;
    if (ctx.state.props.getFixedItemSize && store?.hasIndex(index)) {
        for (
            let next = store.findFirstUnmeasuredIndex();
            next !== undefined && next <= index;
            next = store.findFirstUnmeasuredIndex(next + 1)
        ) {
            didChange = materializeLayoutStoreItem(ctx, store, next) || didChange;
        }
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

export function materializeFixedLayoutStoreRangeAtOffsets(
    ctx: StateContext,
    startOffset: number,
    endOffset: number,
    prepared?: PreparedItems,
) {
    const store = ctx.state.layoutStoreRuntime?.store;
    let range = store?.findIndexRangeAtOffsets(startOffset, endOffset);
    let didChange = false;

    if (store && range && ctx.state.props.getFixedItemSize) {
        let materializedEnd = range.start - 1;
        let nextEnd = range.end;
        while (nextEnd > materializedEnd) {
            if (!materializeFixedLayoutStoreRange(ctx, materializedEnd + 1, nextEnd, prepared)) break;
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
    const scroll = getRenderScrollOffset(ctx, itemOffset, totalSize);
    const drawDistance = getEffectiveDrawDistance(ctx);
    const bufferMultiplier = getRenderBufferMultiplier(state, scroll, drawDistance);
    const bufferTop = drawDistance * (2 - bufferMultiplier);
    const bufferBottom = drawDistance * bufferMultiplier;
    const scrollStart = state.props.hasExternalScroll ? scroll : Math.max(0, scroll);
    return getBufferedRenderEnd(
        state,
        getRenderViewportEnd(state, scroll, scrollStart, targetOffset),
        scrollStart,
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
    return didChange;
}

export const FIXED_SIZE_SAMPLE_COUNT = 20;

// Leading rows set an all-fixed array's estimate without scanning distant rows. Arrays keep the
// sampled sizes so later passes do not ask for them again; callers publish the store.
export function sampleFixedItemSizes(ctx: StateContext) {
    const state = ctx.state;
    const store = !state.props.dataSource ? state.layoutStoreRuntime?.store : undefined;
    const isFirstSample = store?.getMeasuredCount() === 0;
    let totalSize = 0;
    let areAllFixed = true;
    const num = Math.min(FIXED_SIZE_SAMPLE_COUNT, getDataLength(state));
    for (let i = 0; i < num; i++) {
        let fixedSize: number | undefined;
        if (store && i < store.length) {
            if (store.findFirstUnmeasuredIndex(i) === i) materializeFixedLayoutStoreIndex(ctx, i);
            if (store.findFirstUnmeasuredIndex(i) !== i) fixedSize = store.getSize(i);
        } else {
            fixedSize = resolveFixedItemLayoutSize(ctx, i, getDataItem(state, i));
        }
        areAllFixed &&= fixedSize !== undefined;
        totalSize += fixedSize ?? state.props.estimatedItemSize! + ctx.scrollAxisGap;
    }
    const averageItemSize = totalSize / num;
    if (areAllFixed && isFirstSample && averageItemSize > 0) store!.setEstimatedSize(averageItemSize);
    return averageItemSize;
}
