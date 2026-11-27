import { POSITION_OUT_OF_VIEW } from "@/constants";
import { IsNewArchitecture } from "@/constants-platform";
import { calculateItemsInView } from "@/core/calculateItemsInView";
import { getDataItem, getDataLength } from "@/core/IndexedData";
import { getActiveLayoutStore, syncLayoutStoreState } from "@/core/layoutStoreLifecycle";
import { peek$, type StateContext, set$ } from "@/state/state";
import { getInitialContainerPoolSize } from "@/utils/containerPool";
import { getEffectiveDrawDistance, isSparePoolPending } from "@/utils/getEffectiveDrawDistance";
import { getFixedItemLayoutSize } from "@/utils/getItemSize";

export function doInitialAllocateContainers(ctx: StateContext): boolean | undefined {
    if (!allocateInitialContainerPool(ctx)) return;
    const state = ctx.state;
    if (!IsNewArchitecture || state.lastLayout || state.hasEstimatedInitialLayout) {
        if (state.initialScroll && !state.hasEstimatedInitialLayout) {
            requestAnimationFrame(() => {
                // immediate render causes issues with initial index position
                calculateItemsInView(ctx, { dataChanged: true, doMVCP: true });
            });
        } else {
            // Reuse positions from the first render unless data or columns changed while waiting for layout.
            const reuseInitialPositions =
                !state.didLoad && state.positionsAreCurrent && !state.didDataChange && !state.didColumnsChange;
            calculateItemsInView(ctx, { dataChanged: !reuseInitialPositions, doMVCP: true });
        }
    }
    return true;
}

export function allocateInitialContainerPool(ctx: StateContext) {
    const state = ctx.state;
    const {
        scrollLength,
        props: { getFixedItemSize, numColumns, estimatedItemSize },
    } = state;
    const dataLength = getDataLength(state);
    const drawDistance = getEffectiveDrawDistance(ctx);

    const hasContainers = peek$(ctx, "numContainers");

    if (scrollLength > 0 && dataLength > 0 && !hasContainers) {
        let averageItemSize: number;
        if (getFixedItemSize) {
            let totalSize = 0;
            let areAllFixed = true;
            const num = Math.min(20, dataLength);
            for (let i = 0; i < num; i++) {
                const item = getDataItem(state, i);
                const fixedSize = item !== undefined ? getFixedItemLayoutSize(ctx, i, item) : undefined;
                areAllFixed &&= fixedSize !== undefined;
                totalSize += fixedSize ?? estimatedItemSize! + ctx.scrollAxisGap;
            }
            averageItemSize = totalSize / num;
            const store = !state.props.dataSource ? getActiveLayoutStore(ctx) : undefined;
            // Reuse the allocation sample for array estimates without scanning distant rows.
            if (areAllFixed && store?.getMeasuredCount() === 0 && averageItemSize > 0) {
                store.setEstimatedSize(averageItemSize);
                syncLayoutStoreState(ctx);
            }
        } else {
            averageItemSize = estimatedItemSize! + ctx.scrollAxisGap;
        }
        // An all-zero fixed-size sample must not turn allocation into an infinite loop.
        // Continue with a finite estimate until the visible range is measured.
        if (!(averageItemSize > 0)) {
            averageItemSize = (estimatedItemSize! > 0 ? estimatedItemSize! : 100) + ctx.scrollAxisGap;
        }
        const numContainers = Math.max(
            1,
            Math.ceil(((scrollLength + drawDistance * 2) / averageItemSize!) * numColumns),
        );

        for (let i = 0; i < numContainers; i++) {
            set$(ctx, `containerPosition${i}`, POSITION_OUT_OF_VIEW);
            set$(ctx, `containerColumn${i}`, -1);
            set$(ctx, `containerSpan${i}`, 1);
        }

        set$(ctx, "numContainers", numContainers);
        set$(
            ctx,
            "numContainersPooled",
            isSparePoolPending(state) ? numContainers : getInitialContainerPoolSize(dataLength, numContainers),
        );

        if (!IsNewArchitecture || state.lastLayout || state.hasEstimatedInitialLayout) {
            if (state.initialScroll && !state.hasEstimatedInitialLayout) {
                requestAnimationFrame(() => {
                    // immediate render causes issues with initial index position
                    calculateItemsInView(ctx, { initialLayout: true });
                });
            } else {
                calculateItemsInView(ctx, {
                    ...((state.didDataChange || state.didColumnsChange) && { dataChanged: true }),
                    initialLayout: true,
                });
            }
        }

        return true;
    }
}
