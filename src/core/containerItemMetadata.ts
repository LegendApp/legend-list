import { findIndexForKey } from "@/core/IndexedData";
import type { ContainerItemMetadata, InternalState } from "@/types.internal";

// A physical container outlives its item. Keep its generation through removal and reuse.
export function getContainerSlot(state: InternalState, id: number) {
    state.containerSlots[id] ??= { generation: 0 };
    return state.containerSlots[id];
}

export function createContainerItemMetadata(
    state: InternalState,
    itemIndex: number,
    itemData: any,
    itemType?: string,
): ContainerItemMetadata {
    return {
        data: state.props.data,
        dataChangeEpoch: state.dataChangeEpoch,
        dataSource: state.props.dataSource,
        getFixedItemSize: state.props.getFixedItemSize,
        getItemType: state.props.getItemType,
        itemData,
        itemIndex,
        itemType,
    };
}

export function updateContainerItemMetadata(
    state: InternalState,
    containerId: number,
    itemIndex: number,
    itemData: any,
    itemType?: string,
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

    const resolvedItemType =
        itemType ?? (itemData !== undefined && getItemType ? (getItemType(itemData, itemIndex) ?? "") : undefined);
    const metadata = createContainerItemMetadata(state, itemIndex, itemData, resolvedItemType);
    slot.item = metadata;
    return metadata;
}

export function resolveContainerItemMetadata(
    state: InternalState,
    containerId: number,
    itemIndex: number,
    itemData: any,
) {
    const { getFixedItemSize } = state.props;
    const metadata = updateContainerItemMetadata(state, containerId, itemIndex, itemData);

    if (metadata.getFixedItemSize !== getFixedItemSize) {
        metadata.didResolveFixedItemSize = false;
        metadata.fixedItemSize = undefined;
        metadata.getFixedItemSize = getFixedItemSize;
    }
    if (itemData !== undefined && getFixedItemSize && !metadata.didResolveFixedItemSize) {
        // The flag also caches an intentional undefined result for dynamic items.
        metadata.fixedItemSize = getFixedItemSize(itemData, itemIndex, metadata.itemType ?? "");
        metadata.didResolveFixedItemSize = true;
    }

    return metadata;
}

export function clearItemSizeHistory(state: InternalState) {
    state.sizes.clear();
    state.sizesKnown.clear();
    state.averageSizes = {};
    invalidateFixedItemSizes(state);
}

// A fixed height can depend on both the item and its position.
export function clearChangedFixedSizes(state: InternalState, previous?: readonly unknown[]) {
    const keys = state.fixedItemSizeKeys;
    if (!keys?.size) return;
    const data = state.props.data;
    for (const key of keys) {
        const i = state.indexByKey.get(key);
        if (previous && i !== undefined && i < data.length && previous[i] === data[i]) continue;
        state.sizesKnown.delete(key);
        state.sizes.delete(key);
        keys.delete(key);
    }
}

export function invalidateFixedItemSizes(state: InternalState) {
    clearChangedFixedSizes(state);
    const { getFixedItemSize, getItemType } = state.props;
    if (getFixedItemSize) {
        const data = state.indexedData;
        for (const key of state.sizesKnown.keys()) {
            const index = findIndexForKey(state, key);
            if (index === undefined) continue;
            const item = data.getItem(index);
            if (item !== undefined && getFixedItemSize(item, index, getItemType?.(item, index) ?? "") !== undefined) {
                state.sizesKnown.delete(key);
            }
        }
    }
    for (const slot of state.containerSlots) {
        const metadata = slot?.item;
        if (!metadata) continue;
        metadata.didResolveFixedItemSize = false;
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
