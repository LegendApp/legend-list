import { IsNative } from "@/constants-platform";
import { clampScrollOffset, getEndTargetOffset, isAtTargetPixel } from "@/core/clampScrollOffset";
import { getNativeScrollPoint, scheduleAndroidScroll } from "@/core/doScrollParams";
import { isEndOfContentTarget } from "@/core/endOfContentTarget";
import { finishMaintainScrollAtEnd } from "@/core/finishMaintainScrollAtEnd";
import { getCurrentTargetOffset } from "@/core/getCurrentTargetOffset";
import { getDataLength } from "@/core/IndexedData";
import { hasNativeScrollToStart } from "@/core/nativeScrollToStart";
import { getObservedScrollOffset } from "@/core/observedScroll";
import { getScrollRequestTracker } from "@/core/scrollRequestTracker";
import { isWebScrollAwayFromEnd, updateScroll } from "@/core/updateScroll";
import { Platform } from "@/platform/Platform";
import { getContentSize } from "@/state/getContentSize";
import { peek$, type StateContext, set$ } from "@/state/state";
import { areKnownOrFixedItemSizesAvailable } from "@/utils/getItemSize";

// Native clamps an instant scroll to the content it has mounted, and a clamped scroll that cannot
// move emits no event. Reissue the current measured end when the mounted content size changes.
export function reissueClampedNativeEndScroll(ctx: StateContext, size?: number) {
    const state = ctx.state;
    const target = state.scrollingTo;
    if (Platform.OS === "android" && size !== undefined) {
        state.androidContentSize = size;
        if (scheduleAndroidScroll(ctx) || target?.sourceViewport?.awaitingCommit) return;
    }
    if (!target?.isScrollToEnd || target.animated) return;
    const retry = (waitForScroll = false) => {
        if (state.scrollingTo !== target || ctx.scrollRequestTracker?.isWaitingToRun()) return;
        const targetOffset = getCurrentTargetOffset(ctx, target);
        // Before the first event, state.scroll can already be the optimistic end.
        // After an event, let native handle backward clamps on shrinking content.
        const needsRetry =
            state.lastNativeScroll === undefined
                ? targetOffset > 1 || Math.abs(targetOffset - state.scroll) > 1
                : targetOffset > state.lastNativeScroll + 1;
        if (!needsRetry) return;
        // An optimistic end may still be awaiting the same commit's native scroll event.
        if (waitForScroll && state.scroll === targetOffset) {
            state.scheduledWork.frame(retry, "platformScrollCompletion");
            return;
        }
        state.refScroller.current?.scrollTo({ animated: false, ...getNativeScrollPoint(ctx, targetOffset) });
    };
    retry(true);
}

export function doMaintainScrollAtEnd(
    ctx: StateContext,
    options?: { immediate?: boolean; prepareOnly?: boolean; viewOffset?: number },
) {
    const state = ctx.state;
    if (state.isUnmounted) return false;
    // Home already interrupted following. A measurement observing its next native
    // frame must not infer a second interruption and release that browser owner.
    if (Platform.OS === "web" && hasNativeScrollToStart(ctx)) return false;
    // A measurement may beat the browser's scroll event after scrollIntoView.
    if (Platform.OS === "web") {
        const observed = getObservedScrollOffset(ctx);
        const comparable = Math.min(
            state.scroll,
            state.lastNativeScroll ?? observed,
            state.refScroller.current?.getMaxScrollOffset?.() ?? state.scroll,
        );
        if (isWebScrollAwayFromEnd(ctx, observed, comparable, state.lastNativeScroll)) {
            ctx.interruptUserScroll!();
            return false;
        }
    }
    // Measurements can arrive after drag start canceled the previous follow.
    // Suspend following during a drag or while a shared owner is scrolled outside this list.
    if (
        state.isDragging ||
        state.userScrollContentSize !== undefined ||
        state.refScroller.current?.isScrollInRange?.() === false
    ) {
        finishMaintainScrollAtEnd(ctx);
        return false;
    }
    const {
        didContainersLayout,
        didFinishInitialScroll,
        pendingNativeMVCPAdjust,
        props: { maintainScrollAtEnd },
    } = state;
    const initialEndScrollOwnsViewport =
        state.scrollingTo?.isInitialScroll ||
        (Platform.OS === "web" &&
            !didFinishInitialScroll &&
            !state.scrollingTo &&
            didContainersLayout &&
            state.initialScroll &&
            state.initialScroll.kind !== "offset" &&
            !state.initialScroll.bootstrap &&
            state.initialScroll.completion);
    if (
        initialEndScrollOwnsViewport &&
        maintainScrollAtEnd &&
        !state.endFollowInterrupted &&
        !ctx.scrollRequestTracker?.isWaitingToRun() &&
        isEndOfContentTarget(state.initialScroll, getDataLength(state))
    ) {
        state.pendingMaintainScrollAtEnd = true;
        return false;
    }
    // ResizeObserver runs after DOM layout and before paint. Instant web
    // layout following can commit now; data changes still wait for RAF.
    const immediate = options?.immediate && Platform.OS === "web" && !maintainScrollAtEnd?.animated;
    const isWithinMaintainScrollAtEndThreshold = peek$(ctx, "isWithinMaintainScrollAtEndThreshold");
    const isReplayingPendingMaintain = !!state.pendingMaintainScrollAtEnd;
    // A waiting request owns the next target, even if scrollingTo still describes an older end scroll.
    // A waiting scrollToEnd will calculate the latest end when it runs; only active end targets need replay.
    const shouldMaintainScrollAtEnd = !!(
        !ctx.scrollRequestTracker?.isWaitingToRun() &&
        (!state.scrollingTo || state.scrollingTo.isScrollToEnd) &&
        !state.endFollowInterrupted &&
        (peek$(ctx, "isFollowingEnd") ||
            isWithinMaintainScrollAtEndThreshold ||
            isReplayingPendingMaintain ||
            state.scrollingTo?.isScrollToEnd) &&
        maintainScrollAtEnd &&
        didFinishInitialScroll
    );

    if (!shouldMaintainScrollAtEnd) {
        if (pendingNativeMVCPAdjust) state.pendingMaintainScrollAtEnd = false;
        else finishMaintainScrollAtEnd(ctx);
        return false;
    }
    set$(ctx, "isFollowingEnd", true);

    if (!state.scrollingTo || Platform.OS === "web") {
        const scroller = state.refScroller.current;
        const nativeMax = scroller?.getMaxScrollOffset?.();
        const observed = scroller?.getCurrentScrollOffset?.();
        // Removing a footer can clamp the DOM before its ResizeObserver fires.
        // Account for that layout movement now; its delayed scroll event must
        // not look like the reader scrolled upward and cancel the queued follow.
        if (
            nativeMax !== undefined &&
            observed !== undefined &&
            nativeMax < state.scroll - 1 &&
            Math.abs(observed - nativeMax) <= 1
        ) {
            state.pendingMaintainScrollAtEnd = true;
            state.scrollPending = observed;
            updateScroll(ctx, observed, true, { fromLayoutClamp: true, markHasScrolled: false });
        }
    }
    if (options?.prepareOnly) return true;

    const anchorIndex = state.props.anchoredEndSpace?.anchorIndex;
    const dataLength = getDataLength(state);
    if (
        !didContainersLayout ||
        // Wait for the anchored tail to be measured.
        (anchorIndex !== undefined &&
            anchorIndex >= 0 &&
            anchorIndex < dataLength &&
            !areKnownOrFixedItemSizesAvailable(ctx, anchorIndex, dataLength - 1)) ||
        // Native MVCP must finish its clamp before end following takes ownership.
        pendingNativeMVCPAdjust
    ) {
        state.pendingMaintainScrollAtEnd = true;
        return false;
    }
    if (state.scrollingTo || state.pendingScrollResolve) {
        // A content change during scrollToEnd belongs to the same end-follow intent.
        // Wait for the active request instead of letting runNowIfIdle discard it.
        // Native layout and item measurements retarget too: an instant end target that moved
        // would otherwise wait for its completion fallback before following.
        if (
            options?.immediate &&
            !maintainScrollAtEnd.animated &&
            state.scrollingTo?.isScrollToEnd &&
            !state.scrollingTo.animated
        ) {
            // Retarget the same end request without replacing its promise.
            state.pendingMaintainScrollAtEnd = false;
            ctx.scrollToEnd!({ animated: false, viewOffset: state.scrollingTo.viewOffset });
            return true;
        }
        state.pendingMaintainScrollAtEnd = true;
        return false;
    }

    state.pendingMaintainScrollAtEnd = false;
    // Set scroll to the bottom of the list so that checkAtTop/checkAtBottom is correct
    const contentSize = getContentSize(ctx);
    if (contentSize < state.scrollLength) {
        // Keep short content at its reachable end, including the negative iOS inset range.
        state.scroll = clampScrollOffset(ctx, 0);
    }

    if (
        !state.maintainingScrollAtEnd ||
        (immediate &&
            (state.maintainingScrollAtEnd === "pending-instant" || state.maintainingScrollAtEnd === "instant"))
    ) {
        const pendingState = maintainScrollAtEnd.animated ? "pending-animated" : "pending-instant";
        const activeState = maintainScrollAtEnd.animated ? "animated" : "instant";
        const scrollAtRequest = state.scroll;
        state.maintainingScrollAtEnd = pendingState;
        const run = () => {
            if (state.maintainingScrollAtEnd !== pendingState) return;
            if (
                state.isDragging ||
                state.userScrollContentSize !== undefined ||
                state.refScroller.current?.isScrollInRange?.() === false ||
                // Layout may move the end beyond the threshold. Only web offset changes
                // cancel here; native user input is canceled by its drag handler.
                (!isReplayingPendingMaintain &&
                    !peek$(ctx, "isWithinMaintainScrollAtEndThreshold") &&
                    Platform.OS === "web" &&
                    state.scroll !== scrollAtRequest)
            ) {
                finishMaintainScrollAtEnd(ctx);
            } else if (state.scrollingTo || state.pendingScrollResolve) {
                state.pendingMaintainScrollAtEnd = true;
                state.maintainingScrollAtEnd = undefined;
            } else if (
                // The preceding end animation can land on the resized target before its queued follow runs.
                IsNative &&
                options?.viewOffset !== undefined &&
                state.lastNativeScroll !== undefined &&
                isAtTargetPixel(state.lastNativeScroll, getEndTargetOffset(ctx, options.viewOffset))
            ) {
                finishMaintainScrollAtEnd(ctx);
            } else {
                state.maintainingScrollAtEnd = activeState;
                const scrollPromise = getScrollRequestTracker(ctx).runNowIfIdle(() =>
                    ctx.scrollToEnd!({ animated: maintainScrollAtEnd.animated, viewOffset: options?.viewOffset }),
                );

                void scrollPromise.then(() => {
                    if (
                        state.maintainingScrollAtEnd === activeState &&
                        !state.scrollingTo &&
                        !state.pendingScrollResolve
                    ) {
                        if (state.pendingMaintainScrollAtEnd) {
                            state.maintainingScrollAtEnd = undefined;
                            doMaintainScrollAtEnd(ctx);
                        } else {
                            finishMaintainScrollAtEnd(ctx);
                        }
                    }
                });
            }
        };
        if (immediate) {
            run();
        } else {
            state.scheduledWork.frame(run, "maintainScrollAtEnd");
        }
    } else if (
        state.maintainingScrollAtEnd === "animated" ||
        state.maintainingScrollAtEnd === "instant" ||
        // Only scrollers without size events lack the Android extent check before dispatch.
        (Platform.OS === "android" &&
            state.androidContentSize === undefined &&
            state.maintainingScrollAtEnd === "pending-instant")
    ) {
        // A queued frame already targets the latest end. Only work arriving
        // after its command starts needs a follow-up pass.
        state.pendingMaintainScrollAtEnd = true;
    }

    return true;
}
