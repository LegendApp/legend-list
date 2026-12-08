import { calculateItemsInView } from "@/core/calculateItemsInView";
import { doInitialAllocateContainers } from "@/core/doInitialAllocateContainers";
import { doMaintainScrollAtEnd } from "@/core/doMaintainScrollAtEnd";
import { scrollToIndex } from "@/core/scrollToIndex";
import { updateContentMetricsState } from "@/core/updateContentMetricsState";
import { getWindowSize } from "@/platform/getWindowSize";
import type { LayoutRectangle } from "@/platform/scrollview-types";
import { peek$, type StateContext, set$ } from "@/state/state";
import { checkThresholds } from "@/utils/checkThresholds";
import { IS_DEV } from "@/utils/devEnvironment";
import { warnDevOnce } from "@/utils/helpers";
import { invalidateHorizontalRTLScrollType } from "@/utils/rtl";

export function handleLayout(
    ctx: StateContext,
    layoutParam: LayoutRectangle,
    setCanRender: (canRender: boolean) => void,
) {
    const state = ctx.state;
    invalidateHorizontalRTLScrollType(state);
    const { maintainScrollAtEnd, useWindowScroll } = state.props;
    const scrollAxis = state.props.horizontal ? "width" : "height";
    const otherAxis = state.props.horizontal ? "height" : "width";

    let layout = layoutParam;

    if (useWindowScroll) {
        // In window-scroll mode, keep the scroll axis constrained to the viewport
        // so scrollLength matches what can actually be visible.
        const windowScrollAxisLength = getWindowSize()[scrollAxis];
        layout = windowScrollAxisLength > 0 ? { ...layoutParam, [scrollAxis]: windowScrollAxisLength } : layoutParam;
    }

    // Prefer a positive measured length, but avoid clobbering a previously known
    // non-zero scrollLength with a transient 0 measurement (common on web during
    // initial mount before flex sizing settles).
    const measuredLength = layout[scrollAxis];
    const hadEstimatedInitialLayout = state.hasEstimatedInitialLayout;
    if (hadEstimatedInitialLayout && !(measuredLength > 0)) {
        return;
    }
    const previousLength = state.scrollLength;
    const scrollLength = measuredLength > 0 ? measuredLength : previousLength;
    const otherAxisSize = layout[otherAxis];

    const needsCalculate =
        !state.lastLayout ||
        scrollLength > state.scrollLength ||
        state.lastLayout.x !== layout.x ||
        state.lastLayout.y !== layout.y;

    state.lastLayout = layout;
    if (hadEstimatedInitialLayout) state.hasEstimatedInitialLayout = false;

    const prevOtherAxisSize = state.otherAxisSize;
    const didChange = scrollLength !== state.scrollLength || otherAxisSize !== prevOtherAxisSize;

    if (didChange || hadEstimatedInitialLayout) {
        state.scrollLength = scrollLength;
        state.otherAxisSize = otherAxisSize;
        updateContentMetricsState(ctx);
        state.lastBatchingAction = Date.now();
        state.scrollForNextCalculateItemsInView = undefined;

        const didAllocate = scrollLength > 0 && doInitialAllocateContainers(ctx);

        // Allocation calculates the first range synchronously unless an initial
        // scroll target defers it to a frame.
        if (needsCalculate && (!didAllocate || state.initialScroll)) {
            calculateItemsInView(ctx, {
                didMeasureEstimatedLayout: hadEstimatedInitialLayout,
                doMVCP: true,
                mvcpAdjustmentSource: "layout",
            });
        }
        const scrollTarget = state.scrollingTo;
        if (
            scrollLength !== previousLength &&
            scrollTarget?.viewPositionFallback &&
            !scrollTarget.isInitialScroll &&
            scrollTarget.index !== undefined
        ) {
            scrollToIndex(ctx, { ...scrollTarget, forceScroll: true, index: scrollTarget.index });
        }
        if (didChange || otherAxisSize !== prevOtherAxisSize) {
            set$(ctx, "scrollSize", { height: layout.height, width: layout.width });
        }

        if (maintainScrollAtEnd?.onLayout) {
            doMaintainScrollAtEnd(ctx, { immediate: true });
        }
        checkThresholds(ctx);

        if (state) {
            // If the measured cross-axis space only contains padding, derive the other axis from item size.
            // 10 is just a magic number to account for border/outline or rounding errors.
            const crossAxisPadding = state.props.horizontal
                ? (state.props.stylePaddingTop || 0) + (state.props.stylePaddingBottom || 0)
                : (state.props.stylePaddingLeft || 0) + (state.props.stylePaddingRight || 0);
            state.needsOtherAxisSize = otherAxisSize - crossAxisPadding < 10;

            // The floor derived from item sizes only grows, so drop it once the list has its own,
            // narrower cross size. Otherwise rows keep the old width after the list shrinks.
            // The 1px tolerance keeps a list whose size comes from the floor itself (equal up to
            // float rounding) from clearing it.
            const otherAxisFloor = peek$(ctx, "otherAxisSize");
            if (!state.needsOtherAxisSize && otherAxisFloor && otherAxisSize < otherAxisFloor - 1) {
                set$(ctx, "otherAxisSize", 0);
            }
        }

        if (IS_DEV && measuredLength === 0) {
            warnDevOnce(
                "height0",
                `List ${
                    state.props.horizontal ? "width" : "height"
                } is 0. You may need to set a style or \`flex: \` for the list, because children are absolutely positioned.`,
            );
        }
    }
    setCanRender(true);
}
