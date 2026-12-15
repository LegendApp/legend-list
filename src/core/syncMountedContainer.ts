import { POSITION_OUT_OF_VIEW } from "@/constants";
import { updateContainerItemMetadata } from "@/core/containerItemMetadata";
import { getIndexedData } from "@/core/IndexedData";
import type { LayoutStore } from "@/core/LayoutStore";
import {
    getLayoutColumnForStore,
    getLayoutOffsetForStore,
    getLayoutSizeForStore,
    getLayoutSpanForStore,
} from "@/core/layoutAccessors";
import { type DeferredListeners, peek$, type StateContext, set$ } from "@/state/state";
import { getId } from "@/utils/getId";
import { getItemSize } from "@/utils/getItemSize";
import { toPhysicalHorizontalItemPosition } from "@/utils/rtl";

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
    const metadata = assigned ?? updateContainerItemMetadata(state, containerIndex, itemIndex, item);
    const itemKey = state.idCache[itemIndex] ?? getId(state, itemIndex);

    const deferred = options?.deferred;
    const updateLayout = options?.updateLayout ?? true;
    let didChangePosition = false;
    let didRefreshData = false;

    if (updateLayout) {
        const layout = options?.layout ?? state.layoutStoreRuntime?.store;
        const positionValue = getLayoutOffsetForStore(layout, itemIndex);
        if (positionValue === undefined) {
            set$(ctx, `containerPosition${containerIndex}`, POSITION_OUT_OF_VIEW, deferred);
            return { didChangePosition: false, didRefreshData: false };
        }

        const logicalPosition = (positionValue || 0) - (options?.scrollAdjustPending ?? 0);
        const itemSize =
            getLayoutSizeForStore(layout, itemIndex) ?? getItemSize(ctx, itemKey, itemIndex, item, undefined, metadata);
        const position = toPhysicalHorizontalItemPosition(state, logicalPosition, itemSize, peek$(ctx, "totalSize"));
        const column = getLayoutColumnForStore(layout, itemIndex) || 1;
        const span = getLayoutSpanForStore(layout, itemIndex) || 1;

        const prevPos = peek$(ctx, `containerPosition${containerIndex}`);
        const prevColumn = peek$(ctx, `containerColumn${containerIndex}`);
        const prevSpan = peek$(ctx, `containerSpan${containerIndex}`);

        if (position > POSITION_OUT_OF_VIEW && position !== prevPos) {
            set$(ctx, `containerPosition${containerIndex}`, position, deferred);
            didChangePosition = true;
        }
        if (column >= 0 && column !== prevColumn) {
            set$(ctx, `containerColumn${containerIndex}`, column, deferred);
        }
        if (span !== prevSpan) {
            set$(ctx, `containerSpan${containerIndex}`, span, deferred);
        }
    }

    if (assigned) return { didChangePosition, didRefreshData };

    const prevIndex = peek$(ctx, `containerItemIndex${containerIndex}`);
    if (prevIndex !== itemIndex) {
        set$(ctx, `containerItemIndex${containerIndex}`, itemIndex, deferred);
    }

    const prevData = peek$(ctx, `containerItemData${containerIndex}`);
    const updateData = () => {
        set$(ctx, `containerItemData${containerIndex}`, item, deferred);
        didRefreshData = true;
    };

    if (prevData !== item) {
        const data = indexedData.getLegacyData();
        const pendingDataComparison =
            state.pendingDataComparison?.previousData === state.previousData &&
            state.pendingDataComparison?.nextData === data
                ? state.pendingDataComparison
                : undefined;
        const cachedComparison = pendingDataComparison?.byIndex[itemIndex] ?? 0;

        if (indexedData.kind === "dataSource" || cachedComparison === 2) {
            updateData();
        } else if (cachedComparison !== 1) {
            const nextItemKey = peek$(ctx, `containerItemKey${containerIndex}`) ?? itemKey;
            const prevKey = keyExtractor?.(prevData, itemIndex);
            if (prevData === undefined || !keyExtractor || prevKey !== nextItemKey) {
                updateData();
            } else if (!itemsAreEqual) {
                updateData();
            } else {
                const isEqual = itemsAreEqual(prevData, item, itemIndex, data!);

                if (
                    !state.pendingDataComparison ||
                    state.pendingDataComparison.previousData !== state.previousData ||
                    state.pendingDataComparison.nextData !== data
                ) {
                    if (state.previousData) {
                        state.pendingDataComparison = {
                            byIndex: [],
                            nextData: data!,
                            previousData: state.previousData,
                        };
                    }
                }
                if (state.pendingDataComparison?.byIndex) {
                    state.pendingDataComparison.byIndex[itemIndex] = isEqual ? 1 : 2;
                }

                if (!isEqual) {
                    updateData();
                }
            }
        }
    }

    return { didChangePosition, didRefreshData };
}
