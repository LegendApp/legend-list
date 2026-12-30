import { devChecks } from "@/components/useDevChecks";
import { calculateItemsInView } from "@/core/calculateItemsInView";
import { doInitialAllocateContainers } from "@/core/doInitialAllocateContainers";
import { doMaintainScrollAtEnd } from "@/core/doMaintainScrollAtEnd";
import { getObservedScrollOffset } from "@/core/observedScroll";
import { scrollToIndex } from "@/core/scrollToIndex";
import { updateContentMetricsState } from "@/core/updateContentMetricsState";
import { updateScroll } from "@/core/updateScroll";
import { getWindowSize } from "@/platform/getWindowSize";
import { Platform } from "@/platform/Platform";
import type { LayoutRectangle } from "@/platform/scrollview-types";
import { Signal } from "@/state/Signal";
import { peek$, type StateContext, set$ } from "@/state/state";
import { checkThresholds } from "@/utils/checkThresholds";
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
            set$(ctx, Signal.scrollSize, { height: layout.height, width: layout.width });
        }

        if (maintainScrollAtEnd?.onLayout) {
            doMaintainScrollAtEnd(ctx, { immediate: true });
        }
        checkThresholds(ctx);

        if (state) {
            // If the measured cross-axis space only contains padding, derive the other axis from item size.
            const crossAxisTolerance = 10; // Allow for borders and rounding on both measurement and recovery.
            const crossAxisPadding = state.props.horizontal
                ? (state.props.stylePaddingTop || 0) + (state.props.stylePaddingBottom || 0)
                : (state.props.stylePaddingLeft || 0) + (state.props.stylePaddingRight || 0);
            const availableSize = otherAxisSize - crossAxisPadding;
            state.needsOtherAxisSize = availableSize < crossAxisTolerance;
            const itemSize = peek$(ctx, "otherAxisSize");
            // Horizontal native rows also use this measurement as their height. Release it on growth,
            // but keep the list's own automatic size (including layouts with padding).
            const staleSize =
                itemSize > availableSize || (state.props.horizontal && availableSize - itemSize >= crossAxisTolerance);
            if (!state.needsOtherAxisSize && staleSize && otherAxisSize !== itemSize) {
                set$(ctx, "otherAxisSize", undefined);
            }
        }

        if (measuredLength === 0) {
            devChecks?.zeroLength(state.props.horizontal);
        }
    }
    // Suspense can disconnect the web scroll listener before it delivers an offset.
    // Reconcile on visible layout, even if the viewport dimensions did not change.
    if (
        Platform.OS === "web" &&
        measuredLength > 0 &&
        !state.props.hasExternalScroll &&
        state.scrollProcessingEnabled &&
        state.didFinishInitialScroll &&
        !state.scrollingTo &&
        !state.isDragging &&
        !state.maintainingScrollAtEnd &&
        !state.pendingMaintainScrollAtEnd &&
        !state.pendingNativeMVCPAdjust &&
        !state.ignoreScrollFromMVCP &&
        state.refScroller.current?.getCurrentScrollOffset
    ) {
        const observed = getObservedScrollOffset(ctx);
        const lastCalculated = state.scrollLastCalculate;
        if (
            Number.isFinite(observed) &&
            (Math.abs(observed - state.scroll) > 1 ||
                (lastCalculated !== undefined && Math.abs(observed - lastCalculated) > 2))
        ) {
            state.scrollPending = state.lastNativeScroll = observed;
            updateScroll(ctx, observed, true, { fromLayoutClamp: true, markHasScrolled: false });
        }
    }
    setCanRender(true);
}
