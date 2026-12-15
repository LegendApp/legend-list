import { getDataItem } from "@/core/IndexedData";
import { setLayoutStoreMeasuredSize } from "@/core/layoutStoreLifecycle";
import { setSize } from "@/core/setSize";
import type { StateContext } from "@/state/state";
import { type ResolvedItemSize, resolveFixedItemLayoutSize } from "@/utils/layoutMeasurement";
import { getId } from "./getId";

export function getKnownOrFixedItemSize(ctx: StateContext, index: number, key?: string) {
    const state = ctx.state;
    // A source keeps its keys until it reports an edit. Arrays can change their key extractor separately.
    if (key === undefined && state.props.dataSource && !state.pendingDataSourceChange && !state.didDataChange) {
        key = state.idCache[index];
    }
    key ??= getId(state, index);
    const known = state.sizesKnown.get(key);
    if (known !== undefined || !state.props.getFixedItemSize) return known;
    const size = resolveFixedItemLayoutSize(ctx, index, getDataItem(state, index), key);
    if (size !== undefined) setLayoutStoreMeasuredSize(ctx, index, size);
    return size;
}

export function areKnownOrFixedItemSizesAvailable(ctx: StateContext, startIndex: number, endIndex: number) {
    for (let index = startIndex; index <= endIndex; index++) {
        if (getKnownOrFixedItemSize(ctx, index) === undefined) {
            return false;
        }
    }
    return true;
}

export function getItemSize(
    ctx: StateContext,
    key: string,
    index: number,
    data: any,
    notifyTotalSize?: boolean,
    resolved?: ResolvedItemSize,
) {
    const state = ctx.state;
    const known = state.sizesKnown.get(key);
    if (known !== undefined) return known;

    const fixed = resolveFixedItemLayoutSize(ctx, index, data, key, resolved);
    if (fixed === undefined) {
        const cached = state.sizes.get(key);
        if (cached !== undefined) return cached;
    }
    const size = fixed ?? state.props.estimatedItemSize! + ctx.scrollAxisGap;
    setSize(ctx, key, size, notifyTotalSize);
    return size;
}

export function getItemSizeAtIndex(ctx: StateContext, index: number | undefined) {
    if (index === undefined || index < 0) return;
    const { state } = ctx;
    const key = getId(state, index);
    return (
        state.sizesKnown.get(key) ??
        getItemSize(ctx, key, index, state.props.getFixedItemSize && getDataItem(state, index))
    );
}
