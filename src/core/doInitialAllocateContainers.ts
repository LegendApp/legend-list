import { POSITION_OUT_OF_VIEW } from "@/constants";
import { IsNewArchitecture } from "@/constants-platform";
import { calculateItemsInView } from "@/core/calculateItemsInView";
import { getDataItem, getDataLength } from "@/core/IndexedData";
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
            const num = Math.min(20, dataLength);
            for (let i = 0; i < num; i++) {
                const item = getDataItem(state, i);
                totalSize +=
                    (item !== undefined ? getFixedItemLayoutSize(ctx, i, item) : undefined) ??
                    estimatedItemSize! + ctx.scrollAxisGap;
            }
            averageItemSize = totalSize / num;
        } else {
            averageItemSize = estimatedItemSize! + ctx.scrollAxisGap;
        }
        const countForDistance = (distance: number) =>
            Math.max(1, Math.ceil(((scrollLength + distance * 2) / averageItemSize) * numColumns));
        const numContainers = countForDistance(getEffectiveDrawDistance(ctx));
        let windowTarget = 0;
        if (drawDistance > INITIAL_DRAW_DISTANCE) {
            // Top prewarming includes the entire row starting at the buffered endpoint.
            const end = scrollLength + drawDistance * 2 + (estimatedItemSize ?? 0);
            const prewarmCount = (Math.floor(end / averageItemSize) + 1) * numColumns;
            windowTarget = Math.max(
                prewarmCount,
                Math.ceil(countForDistance(drawDistance) * WINDOW_RESERVE_MULTIPLIER),
            );
        }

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
                    dataChanged: state.didDataChange || state.didColumnsChange,
                    initialLayout: true,
                });
            }
        }

        return true;
    }
}
