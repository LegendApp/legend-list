import { clearItemSizeHistory } from "@/core/containerItemMetadata";
import { sampleFixedItemSizes } from "@/core/fixedLayoutMaterialization";
import { getIndexedData } from "@/core/IndexedData";
import {
    rebuildLayoutStoreExact,
    reconcileLayoutStoreDataChange,
    resetLayoutIdentities,
    syncActiveRowLayoutStoreSpans,
    syncLayoutStoreState,
    syncLayoutStoreStructure,
} from "@/core/layoutStoreLifecycle";
import { resetLayoutCachesForDataChange } from "@/core/resetLayoutCachesForDataChange";
import { triggerMountedContainerLayouts } from "@/core/scheduleContainerLayout";
import type { StateContext } from "@/state/state";
import { getFixedItemLayoutSize } from "@/utils/getItemSize";
import { getLayoutStorePropEstimatedSize } from "@/utils/layoutMeasurement";

// On a fresh array the old viewport is gone. Prepare the incoming positions before resolving a target.
export function prepareFreshLayoutStore(ctx: StateContext) {
    const state = ctx.state;
    const { sizesKnown, sizes, props } = state;
    const previous = resetLayoutIdentities(state);
    if (state.didColumnsChange) clearItemSizeHistory(state);
    // Fixed sizes depend on the incoming item and index, even when its key survives.
    for (const key of state.fixedItemSizeKeys ?? []) {
        sizesKnown.delete(key);
        sizes.delete(key);
    }
    state.fixedItemSizeKeys?.clear();
    const hasHistory = sizesKnown.size || sizes.size;
    const needsPrefix = state.initialScroll && state.initialScroll.kind !== "offset";
    if (hasHistory) {
        const data = getIndexedData(state);
        const length = data.getLength();
        if (props.hasReliableKeyExtractor) {
            // An index or end target can depend on any retained key. Otherwise revisit only the leading window and previously materialized slots.
            const count = needsPrefix
                ? length
                : Math.min(
                      length,
                      Math.ceil(
                          (state.scrollLength + 2 * props.drawDistance) /
                              Math.max(1, getLayoutStorePropEstimatedSize(ctx)),
                      ) * props.numColumns,
                  );
            const restore = (index: number) => {
                const key = data.getKey(index);
                if (
                    props.getFixedItemSize &&
                    sizesKnown.has(key) &&
                    getFixedItemLayoutSize(ctx, index, data.getItem(index)) !== undefined
                ) {
                    sizesKnown.delete(key);
                    sizes.delete(key);
                }
                if (sizesKnown.has(key) || sizes.has(key)) {
                    state.idCache[index] = key;
                    state.indexByKey.set(key, index);
                }
            };
            for (let index = 0; index < count; index++) restore(index);
            if (count < length) {
                for (const slot of Object.keys(previous)) {
                    const index = Number(slot);
                    if (index >= count && index < length) restore(index);
                }
            }
        } else {
            // Index keys can estimate a new item but cannot confirm its measurement.
            for (const [key, size] of sizesKnown) {
                const index = Number(key);
                if (index < length) {
                    sizes.set(key, size);
                    state.idCache[index] = key;
                    state.indexByKey.set(key, index);
                }
            }
            sizesKnown.clear();
        }
    }
    rebuildLayoutStoreExact(ctx);
    syncActiveRowLayoutStoreSpans(ctx);
    if (props.getFixedItemSize) sampleFixedItemSizes(ctx);
    state.layoutDataChangeEpoch = state.dataChangeEpoch;
    state.scrollForNextCalculateItemsInView = undefined;
    syncLayoutStoreState(ctx);
}

// For edits, capture the old anchor before calling this. A validated source batch already moved the sizes.
export function prepareDataLayout(ctx: StateContext) {
    const state = ctx.state;
    syncLayoutStoreStructure(ctx);
    syncActiveRowLayoutStoreSpans(ctx);
    state.layoutDataChangeEpoch = state.dataChangeEpoch;
    if (state.dataSourceMutationApplied && !state.dataSourceNeedsReset) return false;
    if (!state.dataSourceNeedsReset && reconcileLayoutStoreDataChange(ctx)) return true;

    // A source reset or ambiguous key mapping invalidates geometry and native measurement suppression together.
    clearItemSizeHistory(state);
    resetLayoutCachesForDataChange(state);
    state.layoutStoreRuntime?.store.setEstimatedSize(getLayoutStorePropEstimatedSize(ctx));
    triggerMountedContainerLayouts(ctx);
    return false;
}
