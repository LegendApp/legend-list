import { findIndexForKey } from "@/core/IndexedData";
import type { ContainerItemMetadata, InternalState } from "@/types.internal";
import { forgetItemSize, resolveFixedItemSize } from "@/utils/layoutMeasurement";

export interface ContainerAllocation extends ContainerItemMetadata {
    containerIndex: number;
}

export type PreparedItems = Map<number, ContainerAllocation>;

export function createContainerAllocation(state: InternalState, itemIndex: number) {
    return createContainerItemMetadata(state, itemIndex, state.indexedData.getItem(itemIndex));
}

// A physical container outlives its item. Keep its generation through removal and reuse.
export function getContainerSlot(state: InternalState, id: number) {
    state.containerSlots[id] ??= { generation: 0 };
    return state.containerSlots[id];
}

// The row passed to sizing becomes the slot's assignment, including its resolved size.
export function createContainerItemMetadata(
    state: InternalState,
    itemIndex: number,
    itemData: any,
    itemType = itemData === undefined ? undefined : state.props.getItemType?.(itemData, itemIndex),
): ContainerAllocation {
    const { data, dataSource, getItemType } = state.props;
    return {
        containerIndex: -1,
        data,
        dataChangeEpoch: state.dataChangeEpoch,
        dataSource,
        getItemType,
        itemData,
        itemIndex,
        itemType: getItemType ? (itemType ?? "") : itemType,
    };
}

export function updateContainerItemMetadata(
    state: InternalState,
    containerId: number,
    itemIndex: number,
    itemData: any,
) {
    const { getItemType } = state.props;
    const slot = getContainerSlot(state, containerId);
    const previousMetadata = slot.item;
    if (
        previousMetadata?.dataChangeEpoch === state.dataChangeEpoch &&
        previousMetadata.getItemType === getItemType &&
        previousMetadata.itemData === itemData &&
        previousMetadata.itemIndex === itemIndex
    ) {
        return previousMetadata;
    }

    slot.item = createContainerItemMetadata(state, itemIndex, itemData);
    return slot.item;
}

export function resolveContainerItemMetadata(
    state: InternalState,
    containerId: number,
    itemIndex: number,
    itemData: any,
) {
    const metadata = updateContainerItemMetadata(state, containerId, itemIndex, itemData);
    resolveFixedItemSize(state, itemIndex, itemData, metadata);
    return metadata;
}

export function clearItemSizeHistory(state: InternalState, mode: "sizes" | "full" = "full") {
    if (mode === "full") {
        state.sizes.clear();
        state.fixedItemSizeKeys?.clear();
    } else if (state.layout) {
        // Retain geometry as estimates until mounted rows measure again.
        for (const [key, size] of state.sizesKnown) state.sizes.set(key, size);
    }
    state.sizesKnown.clear();
    state.averageSizes = {};
    invalidateFixedItemSizes(state);
}

// Rows can return after a filter or refresh, so sweep only once enough removed keys accumulate.
const MAX_REMOVED_ITEM_SIZES = 1000;

// Data sources report their removals. Arrays need a comparison with the current keys.
export function pruneRemovedItemSizes(state: InternalState) {
    const { indexedData, props, sizes, sizesKnown } = state;
    const length = indexedData.array?.length;
    if (!length || !props.hasReliableKeyExtractor || sizesKnown.size + sizes.size <= length + MAX_REMOVED_ITEM_SIZES) {
        return;
    }
    const keys = new Set<string>();
    for (let index = 0; index < length; index++) keys.add(indexedData.getKey(index));
    for (const cache of [sizesKnown, sizes]) {
        for (const key of cache.keys()) {
            if (!keys.has(key)) forgetItemSize(state, key);
        }
    }
}

// A fixed height can depend on both the item and its position.
export function clearChangedFixedSizes(state: InternalState, previous?: readonly unknown[]) {
    const keys = state.fixedItemSizeKeys;
    if (!keys?.size) return;
    const data = state.props.data;
    for (const key of keys) {
        const i = state.indexByKey.get(key);
        if (previous && i !== undefined && i < data.length && previous[i] === data[i]) continue;
        forgetItemSize(state, key);
    }
}

export function invalidateFixedItemSizes(state: InternalState) {
    clearChangedFixedSizes(state);
    if (state.props.getFixedItemSize) {
        const data = state.indexedData;
        for (const key of state.sizesKnown.keys()) {
            const index = findIndexForKey(state, key);
            if (index === undefined) continue;
            if (resolveFixedItemSize(state, index, data.getItem(index)) !== undefined) forgetItemSize(state, key);
        }
    }
    for (const slot of state.containerSlots) {
        const metadata = slot?.item;
        if (!metadata) continue;
        metadata.getFixedItemSize = undefined;
        metadata.fixedItemSize = undefined;
    }
}

// A reset can retain container keys while replacing the content they measured.
// Revoke callbacks immediately, before the queued render/layout measures the new content.
export function invalidateContainerMeasurements(state: InternalState) {
    for (const slot of state.containerSlots) {
        if (!slot) continue;
        slot.generation++;
        slot.item = undefined;
    }
}
