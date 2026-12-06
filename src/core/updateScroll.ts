import { EDGE_POSITION_EPSILON } from "@/constants";
import { updateAdaptiveRender } from "@/core/adaptiveRender";
import { interruptMaintainScrollAtEnd } from "@/core/finishMaintainScrollAtEnd";
import { getItemSpaceOffset } from "@/core/getStartOffsetAdjustment";
import { getDataKey } from "@/core/IndexedData";
import { getLayoutOffset, getLayoutOffsetForStore } from "@/core/layoutAccessors";
import { resolvePendingNativeMVCPAdjust } from "@/core/mvcp";
import { getRenderScrollOffset } from "@/core/renderScrollRange";
import { flushSync } from "@/platform/flushSync";
import { Platform } from "@/platform/Platform";
import { getContentSize } from "@/state/getContentSize";
import { peek$, type StateContext, set$ } from "@/state/state";
import { checkThresholds } from "@/utils/checkThresholds";
import { beginReachedEdgeUserScroll, getDistanceFromStart, takeStartEdgeSeekAllowance } from "@/utils/edgeReachedGate";
import type { DrawDistanceMode } from "@/utils/getEffectiveDrawDistance";
import { scheduleFullDrawDistancePrewarm } from "@/utils/getEffectiveDrawDistance";
import { getScrollVelocity } from "@/utils/getScrollVelocity";
import { hasActiveInitialScroll } from "@/utils/hasActiveInitialScroll";
import { isInMVCPActiveMode } from "@/utils/isInMVCPActiveMode";
import { isHorizontalRTL } from "@/utils/rtl";

function needsStickyRecalculation(ctx: StateContext) {
    const { state } = ctx;
    const { stickyHeaderIndicesArr, stickyHeaderIndicesSet } = state.props;
    if (stickyHeaderIndicesArr.length === 0 && !state.stickyScrollRange) return false;

    const layout = state.layoutStoreRuntime?.store;
    if (!layout || state.initialScroll?.bootstrap || (!state.queuedInitialLayout && hasActiveInitialScroll(state))) {
        return false;
    }

    const activeIndex = peek$(ctx, "activeStickyIndex");
    if (stickyHeaderIndicesArr.length === 0) return activeIndex >= 0;

    const range = state.stickyScrollRange;
    if (
        range?.indices !== stickyHeaderIndicesSet ||
        range.layoutLength !== layout.length ||
        range.currentIndex !== activeIndex
    ) {
        return true;
    }
    const current = getLayoutOffsetForStore(layout, range.currentIndex);
    const next = getLayoutOffsetForStore(layout, range.nextIndex);
    if (current === undefined && next === undefined) return false;

    const totalSize = getContentSize(ctx, Platform.OS === "web" || !isHorizontalRTL(state));
    const scroll = getRenderScrollOffset(state, getItemSpaceOffset(ctx, state.scroll), totalSize);
    return (current !== undefined && scroll < current) || (next !== undefined && scroll >= next);
}

// Settling alone does not own browser motion. List writes update state.scroll;
// an external jump reverses below that offset, the previous observation, and
// any active end target. Clamps and movement toward our own target stay owned.
export function isWebScrollAwayFromEnd(
    ctx: StateContext,
    newScroll: number,
    previousComparableScroll: number,
    previousNativeScroll: number | undefined,
) {
    const { state } = ctx;
    const { scrollingTo } = state;
    return (
        Platform.OS === "web" &&
        newScroll < previousComparableScroll - 1 &&
        !state.pendingNativeMVCPAdjust &&
        (!scrollingTo ||
            ((scrollingTo.isInitialScroll || scrollingTo.isScrollToEnd) &&
                newScroll < (scrollingTo.targetOffset ?? scrollingTo.offset) - 1)) &&
        ((!hasActiveInitialScroll(state) && !scrollingTo) || newScroll < (previousNativeScroll ?? newScroll) - 1)
    );
}

export function updateScroll(
    ctx: StateContext,
    newScroll: number,
    forceUpdate?: boolean,
    options?: {
        fromLayoutClamp?: boolean;
        fromNativeScrollEvent?: boolean;
        markHasScrolled?: boolean;
        nativeGeometryChanged?: boolean;
        previousNativeScroll?: number;
        refreshScrollTargetPin?: () => StateContext["state"]["scrollTargetPinnedRange"];
    },
) {
    const state = ctx.state;
    const { ignoreScrollFromMVCP, lastScrollAdjustForHistory, scrollAdjustHandler, scrollHistory, scrollingTo } = state;
    const prevScroll = state.scroll;

    if (options?.markHasScrolled !== false) {
        state.hasScrolled = true;
    }
    const currentTime = Date.now();
    state.lastBatchingAction = currentTime;

    const adjust = scrollAdjustHandler.getAdjust();
    const adjustChanged =
        lastScrollAdjustForHistory !== undefined && Math.abs(adjust - lastScrollAdjustForHistory) > 0.1;

    if (adjustChanged || options?.nativeGeometryChanged) {
        scrollHistory.length = 0;
    }
    if (options?.nativeGeometryChanged) {
        state.scrollForNextCalculateItemsInView = undefined;
    }

    state.lastScrollAdjustForHistory = adjust;

    // Don't add to the history if it's initial scroll event otherwise invalid velocity will be calculated
    // Don't add to the history if we are scrolling to an offset
    if (scrollingTo === undefined && !(scrollHistory.length === 0 && newScroll === state.scroll)) {
        if (!adjustChanged && !options?.nativeGeometryChanged) {
            // Skip history samples while scrollAdjust is changing since those jumps are synthetic
            scrollHistory.push({ scroll: newScroll, time: currentTime });
        }
    }

    // Keep only last 5 entries
    if (scrollHistory.length > 5) {
        scrollHistory.shift();
    }

    // Ignore scroll events that are closer to the previous scroll position than the target position after MVCP
    // This prevents a race condition where MVCP adjusts the scroll position for the new items
    // and then a scroll event comes in that was relevant from before the MVCP adjustment.
    if (ignoreScrollFromMVCP && !scrollingTo) {
        const { lt, gt } = ignoreScrollFromMVCP;
        if ((lt && newScroll < lt) || (gt && newScroll > gt)) {
            state.ignoreScrollFromMVCPIgnored = true;

            return;
        }
    }

    // Update current scroll state
    state.scroll = newScroll;
    state.scrollTime = currentTime;

    // Only backward web scroll events need to distinguish a clamp from user scrolling.
    const previousComparableScroll =
        Platform.OS === "web" && options?.fromNativeScrollEvent && newScroll < prevScroll
            ? Math.min(prevScroll, state.refScroller.current?.getMaxScrollOffset?.() ?? prevScroll)
            : prevScroll;
    const scrollDelta = Math.abs(newScroll - prevScroll);
    const isUserScrollEvent =
        !!options?.fromNativeScrollEvent &&
        scrollDelta > 0.1 &&
        (Platform.OS !== "web" ||
            (!hasActiveInitialScroll(state) && Math.abs(newScroll - previousComparableScroll) > 0.1)) &&
        !adjustChanged &&
        scrollingTo === undefined &&
        !state.pendingNativeMVCPAdjust;
    if (isUserScrollEvent && !options?.nativeGeometryChanged) {
        // Geometry corrections do not indicate a new user direction.
        // The first sample after a pause has zero velocity, but a fresh direction.
        state.scrollBufferDirection = newScroll > prevScroll ? 1 : -1;
    }
    const didCancelMaintainScrollAtEnd =
        !!(state.maintainingScrollAtEnd || state.pendingMaintainScrollAtEnd || peek$(ctx, "isFollowingEnd")) &&
        (Platform.OS === "web"
            ? !!options?.fromNativeScrollEvent &&
              isWebScrollAwayFromEnd(ctx, newScroll, previousComparableScroll, options.previousNativeScroll)
            : isUserScrollEvent &&
              !options?.nativeGeometryChanged &&
              !state.maintainingScrollAtEnd &&
              !state.pendingMaintainScrollAtEnd &&
              !state.isDragging &&
              state.userScrollContentSize === undefined &&
              getContentSize(ctx) - newScroll - state.scrollLength >
                  Math.max(
                      EDGE_POSITION_EPSILON,
                      (state.props.maintainScrollAtEndThreshold ?? 0) * state.scrollLength,
                  ));
    if (didCancelMaintainScrollAtEnd) {
        if (Platform.OS === "web") {
            ctx.interruptUserScroll!();
        } else {
            // Native-ref and custom scroller commands have no list owner.
            interruptMaintainScrollAtEnd(ctx);
        }
    }
    if (isUserScrollEvent) {
        state.visibleContentAnchor = undefined;
        if (
            !state.isDragging &&
            !state.isMomentumScrolling &&
            state.userScrollContentSize === undefined &&
            newScroll > prevScroll &&
            getContentSize(ctx) - newScroll - state.scrollLength <= 1
        ) {
            state.endFollowInterrupted = false;
            if (state.props.maintainScrollAtEnd) set$(ctx, "isFollowingEnd", true);
        }
    }
    const pendingStartEdgeSeek = state.pendingStartEdgeSeek;
    let allowedEdge: ReturnType<typeof takeStartEdgeSeekAllowance>;
    if (options?.fromNativeScrollEvent && pendingStartEdgeSeek) {
        // After fallback these echoes still belong to the seek, including unchanged offsets from before landing.
        pendingStartEdgeSeek.observedOffset = newScroll;
        allowedEdge = takeStartEdgeSeekAllowance(ctx);
    } else if (isUserScrollEvent) {
        allowedEdge = beginReachedEdgeUserScroll(ctx, newScroll - prevScroll);
    }
    const didResolvePendingNativeMVCPAdjust = resolvePendingNativeMVCPAdjust(ctx, newScroll);
    const scrollLength = state.scrollLength;
    const isLargeUserScrollJump =
        scrollLength > 0 && scrollingTo === undefined && scrollDelta > scrollLength && !state.pendingNativeMVCPAdjust;
    const lastCalculated = state.scrollLastCalculate;
    // During MVCP stabilization we cannot rely on the normal scroll delta threshold.
    const useAggressiveItemRecalculation = isInMVCPActiveMode(state);

    const shouldUpdateRange =
        useAggressiveItemRecalculation ||
        didResolvePendingNativeMVCPAdjust ||
        didCancelMaintainScrollAtEnd ||
        allowedEdge !== undefined ||
        options?.nativeGeometryChanged ||
        forceUpdate ||
        lastCalculated === undefined ||
        Math.abs(state.scroll - lastCalculated) > 2;
    const shouldUpdate = shouldUpdateRange || needsStickyRecalculation(ctx);
    // Velocity feeds only the range recalculation and adaptive render; skip it on events that use neither.
    const scrollVelocity = shouldUpdate || state.props.adaptiveRender ? getScrollVelocity(state) : 0;
    updateAdaptiveRender(ctx, scrollVelocity, { forceLight: isLargeUserScrollJump });

    if (shouldUpdate) {
        state.scrollLastCalculate = state.scroll;
        state.ignoreScrollFromMVCPIgnored = false;
        state.lastScrollDelta = scrollDelta;

        // Use velocity to predict scroll position
        const runCalculateItems = () => {
            const calculateItemsParams: {
                doMVCP: boolean;
                drawDistanceMode?: DrawDistanceMode;
                nativeStartEdgeJump?: boolean;
                refreshScrollTargetPin?: () => StateContext["state"]["scrollTargetPinnedRange"];
                scrollVelocity: number;
            } = {
                doMVCP: scrollingTo !== undefined,
                scrollVelocity,
            };
            if (options?.refreshScrollTargetPin) {
                calculateItemsParams.refreshScrollTargetPin = options.refreshScrollTargetPin;
            }
            if (isLargeUserScrollJump) {
                calculateItemsParams.drawDistanceMode = "visible-first";
                const previousNativeScroll = options?.previousNativeScroll;
                if (
                    isUserScrollEvent &&
                    Platform.OS !== "web" &&
                    state.didFinishInitialScroll &&
                    !state.props.hasExternalScroll &&
                    !options?.nativeGeometryChanged &&
                    !ignoreScrollFromMVCP &&
                    !pendingStartEdgeSeek &&
                    (!state.didDataChange || state.layoutDataChangeEpoch === state.dataChangeEpoch) &&
                    previousNativeScroll !== undefined &&
                    previousNativeScroll - newScroll > scrollLength &&
                    Math.abs(getDistanceFromStart(ctx, newScroll)) <= EDGE_POSITION_EPSILON &&
                    getDistanceFromStart(ctx, previousNativeScroll) > EDGE_POSITION_EPSILON
                ) {
                    calculateItemsParams.nativeStartEdgeJump = true;
                    const firstPosition = getLayoutOffset(ctx, 0);
                    if (state.props.maintainVisibleContentPosition.size && firstPosition !== undefined) {
                        // Keep the start through measurements before falling back to the visible anchor on prepend.
                        state.visibleContentAnchor = {
                            key: getDataKey(state, 0),
                            offset: newScroll - firstPosition,
                            sizeOnly: true,
                        };
                    }
                }
            }
            state.triggerCalculateItemsInView?.(calculateItemsParams);
            checkThresholds(ctx, allowedEdge);
        };

        if (isLargeUserScrollJump) {
            state.mvcpAnchorLock = undefined;
            state.pendingNativeMVCPAdjust = undefined;
            state.userScrollAnchorReset = { keys: new Set() };
            state.scheduledWork.cancel("mvcpRecalculate");
            if (options?.fromLayoutClamp) runCalculateItems();
            else flushSync(runCalculateItems);
            if (peek$(ctx, "readyToRender")) scheduleFullDrawDistancePrewarm(ctx);
        } else {
            runCalculateItems();
        }

        const shouldMaintainScrollAtEndAfterPendingSettle =
            !!state.pendingMaintainScrollAtEnd || !!state.props.maintainScrollAtEnd?.onDataChange;

        // If end anchoring was deferred while native MVCP was still clamping, replay it immediately
        // after that pending native adjust resolves so the list still ends up pinned to the tail.
        if (didResolvePendingNativeMVCPAdjust && shouldMaintainScrollAtEndAfterPendingSettle) {
            state.pendingMaintainScrollAtEnd = false;
            ctx.doMaintainScrollAtEnd!();
        }

        state.dataChangeNeedsScrollUpdate = false;
        state.lastScrollDelta = 0;
    } else {
        // Small scroll deltas can cross the end tolerance without recalculating items.
        checkThresholds(ctx, allowedEdge);
    }
}
