import { getDataItem } from "@/core/IndexedData";
import { setLayoutStoreMeasuredSize } from "@/core/layoutStoreLifecycle";
import type { StateContext } from "@/state/state";
import { resolveFixedItemLayoutSize } from "@/utils/layoutMeasurement";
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

export function getItemSizeAtIndex(ctx: StateContext, index: number | undefined) {
    if (index === undefined || index < 0) return;
    const { state } = ctx;
    const key = getId(state, index);
    const { estimatedItemSize, getFixedItemSize } = state.props;
    return (
        state.sizesKnown.get(key) ??
        (getFixedItemSize && resolveFixedItemLayoutSize(ctx, index, getDataItem(state, index), key)) ??
        state.sizes.get(key) ??
        (estimatedItemSize === undefined ? undefined : estimatedItemSize + ctx.scrollAxisGap)
    );
}
