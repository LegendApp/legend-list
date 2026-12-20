import { EDGE_POSITION_EPSILON } from "@/constants";
import { updateAdaptiveRender } from "@/core/adaptiveRender";
import { interruptMaintainScrollAtEnd } from "@/core/finishMaintainScrollAtEnd";
import { getIssuedOffset } from "@/core/getCurrentTargetOffset";
import { getDataKey } from "@/core/IndexedData";
import { getLayoutOffset } from "@/core/layoutAccessors";
import { resolvePendingNativeMVCPAdjust } from "@/core/mvcp";
import { WorkKey } from "@/core/ScheduledWork";
import { flushSync } from "@/platform/flushSync";
import { Platform } from "@/platform/Platform";
import { getContentSize } from "@/state/getContentSize";
import { peek$, type StateContext, set$ } from "@/state/state";
import { checkThresholds } from "@/utils/checkThresholds";
import { beginReachedEdgeUserScroll, getDistanceFromStart, takeStartEdgeSeekAllowance } from "@/utils/edgeReachedGate";
import type { DrawDistanceMode } from "@/utils/getEffectiveDrawDistance";
import { resumeJumpBuffer, scheduleFullDrawDistancePrewarm } from "@/utils/getEffectiveDrawDistance";
import { getScrollVelocity } from "@/utils/getScrollVelocity";
import { hasActiveInitialScroll } from "@/utils/hasActiveInitialScroll";
import { isInMVCPActiveMode } from "@/utils/isInMVCPActiveMode";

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
        Platform.isWeb &&
        newScroll < previousComparableScroll - 1 &&
        !state.pendingNativeMVCPAdjust &&
        (!scrollingTo ||
            ((scrollingTo.isInitialScroll || scrollingTo.isScrollToEnd) &&
                newScroll < getIssuedOffset(scrollingTo) - 1)) &&
        ((!hasActiveInitialScroll(state) && !scrollingTo) || newScroll < (previousNativeScroll ?? newScroll) - 1)
    );
}

// A measurement or programmatic write can observe browser movement before its scroll event.
export function interruptIfScrolledAway(ctx: StateContext, observed: number, maximum: number | undefined) {
    const { scroll, lastNativeScroll } = ctx.state;
    const comparable = Math.min(scroll, lastNativeScroll ?? observed, maximum ?? scroll);
    if (!isWebScrollAwayFromEnd(ctx, observed, comparable, lastNativeScroll)) return false;
    ctx.interruptUserScroll!();
    return true;
}

export function updateScroll(
    ctx: StateContext,
    newScroll: number,
    forceUpdate?: boolean,
    options?: {
        fromLayoutClamp?: boolean;
        fromNativeScrollEvent?: boolean;
        markHasScrolled?: boolean;
        preparingIndex?: boolean;
        nativeGeometryChanged?: boolean;
        nativeGeometryKeepsVelocity?: boolean;
        canRebaseVelocity?: boolean;
        nativeTimestamp?: number;
        previousNativeScroll?: number;
    },
) {
    const state = ctx.state;
    const { ignoreScrollFromMVCP, lastScrollAdjustForHistory, scrollAdjustHandler, scrollHistory, scrollingTo } = state;
    const prevScroll = state.scroll;

    if (options?.markHasScrolled !== false) {
        state.hasScrolled = true;
    }
    const currentTime = Date.now();

    const adjust = scrollAdjustHandler.getAdjust();
    const adjustChanged =
        lastScrollAdjustForHistory !== undefined && Math.abs(adjust - lastScrollAdjustForHistory) > 0.1;

    let resetVelocity = adjustChanged || (options?.nativeGeometryChanged && !options.nativeGeometryKeepsVelocity);
    let adjustmentEcho = false;
    const measured = state.itemSizeAdjustForHistory;
    if (!Platform.isWeb && measured !== undefined) {
        state.itemSizeAdjustForHistory = undefined;
        if (
            adjustChanged &&
            options?.canRebaseVelocity &&
            options.previousNativeScroll !== undefined &&
            !scrollingTo &&
            !state.pendingNativeMVCPAdjust &&
            !ignoreScrollFromMVCP &&
            (state.isDragging || state.isMomentumScrolling) &&
            Math.abs(adjust - lastScrollAdjustForHistory - measured) < 0.1
        ) {
            const delta = newScroll - options.previousNativeScroll;
            const motion = delta - measured;
            // A correction alone translates the history without advancing its clock. A combined
            // event is usable only if subtracting the correction cannot reverse its direction.
            adjustmentEcho = Math.abs(motion) <= 1 && delta !== 0;
            if (adjustmentEcho || delta * motion > 0) {
                for (const sample of scrollHistory) sample.scroll += adjustmentEcho ? delta : measured;
                resetVelocity = false;
            }
        }
    }
    if (resetVelocity) {
        scrollHistory.length = 0;
    }
    if (options?.nativeGeometryChanged) {
        state.scrollForNextCalculateItemsInView = undefined;
    }

    state.lastScrollAdjustForHistory = adjust;

    if (
        !resetVelocity &&
        !adjustmentEcho &&
        scrollingTo === undefined &&
        !(scrollHistory.length === 0 && newScroll === state.scroll)
    ) {
        // Events queued behind a JS stall can arrive in the same millisecond. Map their native
        // timestamps to the clock used for velocity expiry, recalibrating after a clock reset.
        const emitted = options?.nativeTimestamp;
        let time = currentTime;
        if (emitted !== undefined && Number.isFinite(emitted)) {
            const offset = state.nativeEventClockOffset;
            if (offset === undefined || Math.abs(currentTime - (emitted + offset)) > 1000) {
                state.nativeEventClockOffset = currentTime - emitted;
            } else {
                time = emitted + offset;
                // Fabric can report layout and motion a fraction of a millisecond apart.
                // Use the last position in that frame instead of dividing by the tiny interval.
                const previous = scrollHistory[scrollHistory.length - 1];
                if (previous && time >= previous.time && time - previous.time < 4) scrollHistory.pop();
            }
        }
        scrollHistory.push({ scroll: newScroll, time });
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
        Platform.isWeb && options?.fromNativeScrollEvent && newScroll < prevScroll
            ? Math.min(prevScroll, state.refScroller.current?.getMaxScrollOffset?.() ?? prevScroll)
            : prevScroll;
    const scrollDelta = Math.abs(newScroll - prevScroll);
    if (scrollDelta > 1) resumeJumpBuffer(state);
    const isUserScrollEvent =
        !!options?.fromNativeScrollEvent &&
        scrollDelta > 0.1 &&
        (!Platform.isWeb || (!hasActiveInitialScroll(state) && Math.abs(newScroll - previousComparableScroll) > 0.1)) &&
        !adjustChanged &&
        scrollingTo === undefined &&
        !state.pendingNativeMVCPAdjust;
    if (isUserScrollEvent && !options?.nativeGeometryChanged) {
        // Geometry corrections do not indicate a new user direction.
        // The first sample after a pause has zero velocity, but a fresh direction.
        const direction = newScroll > prevScroll ? 1 : -1;
        if (!Platform.isWeb && direction !== state.scrollBufferDirection) state.lastFastFlingAt = undefined;
        state.scrollBufferDirection = direction;
    }
    const didCancelMaintainScrollAtEnd =
        !!(state.maintainingScrollAtEnd || state.pendingMaintainScrollAtEnd || peek$(ctx, "isFollowingEnd")) &&
        (Platform.isWeb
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
        if (Platform.isWeb) {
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
    const didResolvePendingNativeMVCPAdjust = !Platform.isWeb && resolvePendingNativeMVCPAdjust(ctx, newScroll);
    const scrollLength = state.scrollLength;
    // A fast native fling can travel more than a viewport between JS events.
    const isLargeUserScrollJump =
        scrollLength > 0 &&
        scrollingTo === undefined &&
        scrollDelta > scrollLength * (Platform.isWeb ? 1 : 2) &&
        !state.pendingNativeMVCPAdjust;
    // A distant scrollbar jump must not project its velocity into the next viewport.
    if (!Platform.isWeb && state.synchronousScrollActive && isLargeUserScrollJump) scrollHistory.length = 0;
    // A single pixel can change the rendered rows, sticky header or visible fraction.
    // The range cache owns the boundary checks, including sticky geometry on a repeated offset.
    const shouldUpdate =
        isInMVCPActiveMode(state) ||
        state.scroll !== state.scrollLastCalculate ||
        !!state.stickyScrollRange ||
        state.props.stickyHeaderIndicesArr.length > 0 ||
        didResolvePendingNativeMVCPAdjust ||
        didCancelMaintainScrollAtEnd ||
        allowedEdge !== undefined ||
        options?.nativeGeometryChanged ||
        forceUpdate;
    // Velocity feeds only the range recalculation and adaptive render; skip it on events that use neither.
    const scrollVelocity = shouldUpdate || state.props.adaptiveRender ? getScrollVelocity(state) : 0;
    if (
        !Platform.isWeb &&
        Math.abs(scrollVelocity) > 8 &&
        Platform.OS === "ios" &&
        !state.synchronousScrollActive &&
        isUserScrollEvent &&
        !options?.nativeGeometryChanged &&
        !isLargeUserScrollJump &&
        (state.isDragging || state.isMomentumScrolling) &&
        state.didFullDrawDistancePrewarm &&
        state.didFinishInitialScroll
    ) {
        state.lastFastFlingAt = currentTime;
    }
    updateAdaptiveRender(ctx, scrollVelocity, { forceLight: isLargeUserScrollJump });

    if (shouldUpdate) {
        state.scrollLastCalculate = state.scroll;
        state.ignoreScrollFromMVCPIgnored = false;
        // Use velocity to predict scroll position
        const runCalculateItems = () => {
            const calculateItemsParams: {
                doMVCP: boolean;
                preparingIndex?: boolean;
                estimateByType?: boolean;
                drawDistanceMode?: DrawDistanceMode;
                observeOnly?: boolean;
                nativeStartEdgeJump?: boolean;
                scrollVelocity: number;
            } = {
                doMVCP: scrollingTo !== undefined,
                scrollVelocity,
            };
            if (isUserScrollEvent && !isLargeUserScrollJump && state.props.getItemType) {
                calculateItemsParams.estimateByType = true;
            }
            if (
                state.observeNativeWindow &&
                options?.fromNativeScrollEvent &&
                !options.nativeGeometryChanged &&
                !isLargeUserScrollJump &&
                !scrollingTo &&
                !state.pendingNativeMVCPAdjust &&
                !state.scrollPreparation &&
                !forceUpdate
            )
                calculateItemsParams.observeOnly = true;
            if (options?.preparingIndex) calculateItemsParams.preparingIndex = true;
            if (isLargeUserScrollJump) {
                calculateItemsParams.drawDistanceMode = "visible-first";
                const previousNativeScroll = options?.previousNativeScroll;
                if (
                    isUserScrollEvent &&
                    !Platform.isWeb &&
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
            if (!Platform.isWeb) state.lastFastFlingAt = undefined;
            state.mvcpAnchorLock = undefined;
            state.pendingNativeMVCPAdjust = undefined;
            state.userScrollAnchorReset = { keys: new Set() };
            state.scheduledWork.cancel(WorkKey.mvcpRecalculate);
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
    } else {
        // The content extent can change at the same offset.
        checkThresholds(ctx, allowedEdge);
    }
}
