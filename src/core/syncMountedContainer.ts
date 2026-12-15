import { POSITION_OUT_OF_VIEW } from "@/constants";
import { getDataComparison } from "@/core/checkStructuralDataChange";
import { updateContainerItemMetadata } from "@/core/containerItemMetadata";
import { getIndexedData } from "@/core/IndexedData";
import type { LayoutStore } from "@/core/LayoutStore";
import { type DeferredListeners, peek$, type StateContext, set$ } from "@/state/state";
import { getId } from "@/utils/getId";
import { isHorizontalRTL, toPhysicalHorizontalItemPosition } from "@/utils/rtl";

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
    const assigned = options?.assigned ? state.containerItemMetadata.get(containerIndex) : undefined;
    const indexedData = getIndexedData(state);
    const item = assigned ? assigned.itemData : indexedData.getItem(itemIndex);
    if (item === undefined && indexedData.kind === "array") {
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
            set$(ctx, `containerPosition${containerIndex}`, POSITION_OUT_OF_VIEW, deferred);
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
        if (position > POSITION_OUT_OF_VIEW && position !== peek$(ctx, `containerPosition${containerIndex}`)) {
            set$(ctx, `containerPosition${containerIndex}`, position, deferred);
            didChangePosition = true;
        }
        set$(ctx, `containerColumn${containerIndex}`, layout.getColumn?.(itemIndex) ?? 1, deferred);
        set$(ctx, `containerSpan${containerIndex}`, layout.getSpan?.(itemIndex) ?? 1, deferred);
    }

    if (assigned) return { didChangePosition, didRefreshData };

    set$(ctx, `containerItemIndex${containerIndex}`, itemIndex, deferred);
    const prevData = peek$(ctx, `containerItemData${containerIndex}`);
    if (prevData !== item) {
        const data = indexedData.getLegacyData();
        const comparison = data && getDataComparison(state, data);
        const cached = comparison?.byIndex[itemIndex];
        let equal = cached === 1;
        if (
            !cached &&
            data &&
            prevData !== undefined &&
            itemsAreEqual &&
            keyExtractor &&
            keyExtractor(prevData, itemIndex) === (peek$(ctx, `containerItemKey${containerIndex}`) ?? itemKey)
        ) {
            equal = itemsAreEqual(prevData, item, itemIndex, data);
            if (comparison) comparison.byIndex[itemIndex] = equal ? 1 : 2;
        }
        if (!equal) {
            set$(ctx, `containerItemData${containerIndex}`, item, deferred);
            didRefreshData = true;
        }
    }

    return { didChangePosition, didRefreshData };
}
