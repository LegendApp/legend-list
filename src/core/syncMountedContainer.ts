import { POSITION_OUT_OF_VIEW } from "@/constants";
import { getDataComparison } from "@/core/checkStructuralDataChange";
import { updateContainerItemMetadata } from "@/core/containerItemMetadata";
import { getDataItem } from "@/core/IndexedData";
import type { LayoutStore } from "@/core/LayoutStore";
import * as slotSignal from "@/state/slotSignals";
import { type DeferredListeners, peek$, type StateContext, set$ } from "@/state/state";
import { getId } from "@/utils/getId";
import { isHorizontalRTL, toPhysicalHorizontalItemPosition } from "@/utils/rtl";

export function refreshContainerData(ctx: StateContext, id: number, deferred?: DeferredListeners) {
    const versionKey = slotSignal.dataVersion(id);
    set$(ctx, versionKey, (peek$(ctx, versionKey) ?? 0) + 1, deferred);
}

export function syncMountedContainer(
    ctx: StateContext,
    containerIndex: number,
    itemIndex: number,
    options?: {
        assigned?: boolean;
        deferred?: DeferredListeners;
        layout?: LayoutStore;
        scrollAdjustPending?: number;
        updateLayout?: boolean;
    },
) {
    const state = ctx.state;
    const {
        props: { itemsAreEqual, keyExtractor },
    } = state;
    // A new assignment already published this exact item and its type. A source
    // may return a different object on a second read, even in the same pass.
    const assigned = options?.assigned ? state.containerSlots[containerIndex]?.item : undefined;
    const indexedData = state.indexedData;
    const item = assigned ? assigned.itemData : getDataItem(state, itemIndex, containerIndex);
    if (item === undefined && indexedData.array) {
        return { didChangePosition: false, didRefreshData: false };
    }
    if (!assigned) updateContainerItemMetadata(state, containerIndex, itemIndex, item);
    const itemKey = state.idCache[itemIndex] ?? getId(state, itemIndex);

    const deferred = options?.deferred;
    const updateLayout = options?.updateLayout ?? true;
    let didChangePosition = false;
    let didRefreshData = false;

    if (updateLayout) {
        const layout: LayoutStore | undefined = options?.layout ?? state.layoutStoreRuntime?.store;
        if (!layout?.hasIndex(itemIndex)) {
            set$(ctx, slotSignal.position(containerIndex), POSITION_OUT_OF_VIEW, deferred);
            return { didChangePosition: false, didRefreshData: false };
        }

        const logicalPosition = layout.getOffset(itemIndex) - (options?.scrollAdjustPending ?? 0);
        const position = isHorizontalRTL(state)
            ? toPhysicalHorizontalItemPosition(
                  state,
                  logicalPosition,
                  layout.getSize(itemIndex),
                  peek$(ctx, "totalSize"),
              )
            : logicalPosition;
        if (position > POSITION_OUT_OF_VIEW && position !== peek$(ctx, slotSignal.position(containerIndex))) {
            set$(ctx, slotSignal.position(containerIndex), position, deferred);
            didChangePosition = true;
        }
        set$(ctx, slotSignal.column(containerIndex), layout.getColumn?.(itemIndex) ?? 1, deferred);
        set$(ctx, slotSignal.span(containerIndex), layout.getSpan?.(itemIndex) ?? 1, deferred);
    }

    if (assigned) return { didChangePosition, didRefreshData };

    set$(ctx, slotSignal.index(containerIndex), itemIndex, deferred);
    const prevData = peek$(ctx, slotSignal.data(containerIndex));
    if (state.dataSourceChange?.batches === null && Object.is(prevData, item)) {
        // A reset can replace the contents of a retained object in place.
        refreshContainerData(ctx, containerIndex, deferred);
        didRefreshData = true;
    } else if (prevData !== item) {
        const data = indexedData.array;
        const comparison = data && getDataComparison(state, data);
        const cached = comparison?.byIndex[itemIndex];
        let equal = cached === 1;
        if (
            !cached &&
            data &&
            prevData !== undefined &&
            itemsAreEqual &&
            keyExtractor &&
            keyExtractor(prevData, itemIndex) === (peek$(ctx, slotSignal.key(containerIndex)) ?? itemKey)
        ) {
            equal = itemsAreEqual(prevData, item, itemIndex, data);
            if (comparison) comparison.byIndex[itemIndex] = equal ? 1 : 2;
        }
        if (!equal) {
            set$(ctx, slotSignal.data(containerIndex), item, deferred);
            didRefreshData = true;
        }
    }

    return { didChangePosition, didRefreshData };
}
