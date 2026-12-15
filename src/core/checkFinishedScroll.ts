import { USER_MOMENTUM_STALL_TIMEOUT_MS } from "@/constants";
import { IsNative } from "@/constants-platform";
import { cancelScroll } from "@/core/cancelScroll";
import { clampScrollOffset, isAtTargetPixel } from "@/core/clampScrollOffset";
import { getNativeScrollPoint, scheduleAndroidScroll } from "@/core/doScrollParams";
import { finishScrollTo } from "@/core/finishScrollTo";
import { getCurrentTargetOffset, isEndAlignedLastItemTarget, isIndexScrollTarget } from "@/core/getCurrentTargetOffset";
import { getDataLength } from "@/core/IndexedData";
import { getLayoutOffset } from "@/core/layoutAccessors";
import { getObservedScrollOffset } from "@/core/observedScroll";
import { Platform } from "@/platform/Platform";
import { getContentSize } from "@/state/getContentSize";
import type { StateContext } from "@/state/state";

export { getCurrentTargetOffset };

type ActiveScrollTarget = NonNullable<StateContext["state"]["scrollingTo"]>;
const INITIAL_SCROLL_MAX_FALLBACK_CHECKS = 20;
const INITIAL_SCROLL_COMPLETION_TARGET_EPSILON = 1;
const INITIAL_SCROLL_ZERO_TARGET_EPSILON = 1;
const NATIVE_SCROLL_SETTLE_MS = 64;
const SILENT_INITIAL_SCROLL_RETRY_DELAY_MS = 16;
const SILENT_INITIAL_SCROLL_TARGET_EPSILON = 1;

function isNativeOffsetBehind(observedOffset: number, targetOffset: number) {
    return observedOffset < targetOffset - 1;
}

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
    const retry = (waitForScroll: boolean) => {
        if (state.scrollingTo !== target || state.scrollRequest?.waiting) return;
        const targetOffset = getCurrentTargetOffset(ctx, target);
        // Before the first event, state.scroll can already be the optimistic end.
        // After an event, let native handle backward clamps on shrinking content.
        const needsRetry =
            state.lastNativeScroll === undefined
                ? targetOffset > 1 || Math.abs(targetOffset - state.scroll) > 1
                : isNativeOffsetBehind(state.lastNativeScroll, targetOffset);
        if (!needsRetry || (target.endRetry?.offset === targetOffset && target.endRetry.size === size)) return;
        // An optimistic end may still be awaiting the same commit's native scroll event.
        if (waitForScroll && state.scroll === targetOffset) {
            state.scheduledWork.frame(() => retry(false), "platformScrollCompletion");
            return;
        }
        const scroller = state.refScroller.current;
        if (!scroller) return;
        target.endRetry = { offset: targetOffset, size };
        scroller.scrollTo({ animated: false, ...getNativeScrollPoint(ctx, targetOffset) });
    };
    state.scheduledWork.cancel("platformScrollCompletion");
    retry(true);
}

export function checkFinishedScroll(ctx: StateContext, options?: { onlyIfAligned?: boolean }) {
    const scrollingTo = ctx.state.scrollingTo;
    if (options?.onlyIfAligned) {
        if (!scrollingTo?.isInitialScroll || scrollingTo.animated) {
            return;
        }

        if (!getResolvedScrollCompletionState(ctx, scrollingTo).isAtResolvedTarget) {
            return;
        }
    }

    // Wait a frame because there may be some requestAdjust after this which
    // change things so it would need to wait longer
    ctx.state.scheduledWork.frame(() => checkFinishedScrollFrame(ctx), "checkFinishedScrollFrame");
}

function isSilentInitialDispatch(state: StateContext["state"], scrollingTo: ActiveScrollTarget | undefined) {
    return !!scrollingTo?.isInitialScroll && !!state.initialScroll?.completion?.nativeDispatch && !state.hasScrolled;
}

function isNativeInitialNonZeroTarget(state: StateContext["state"]) {
    return !state.didFinishInitialScroll && (state.initialScroll?.completion?.pendingOffset ?? 0) > 1;
}

function shouldFinishInitialScrollWithoutNativeProgress(state: StateContext["state"], scrollingTo: ActiveScrollTarget) {
    if (!scrollingTo.isInitialScroll || scrollingTo.animated || !state.didContainersLayout) {
        return false;
    }

    if (!!state.initialScroll && state.initialScroll.kind !== "offset") {
        return false;
    }

    const targetOffset = scrollingTo.targetOffset ?? scrollingTo.offset;
    if (
        targetOffset <= 1 ||
        isSilentInitialDispatch(state, scrollingTo) ||
        Math.abs(state.scroll - targetOffset) > 1 ||
        Math.abs(state.scrollPending - targetOffset) > 1
    ) {
        return false;
    }

    return !!scrollingTo.waitForInitialScrollCompletionFrame || isNativeInitialNonZeroTarget(state);
}

function shouldFinishInitialZeroTargetScroll(ctx: StateContext) {
    const { state } = ctx;
    return (
        !!state.scrollingTo?.isInitialScroll &&
        getDataLength(state) > 0 &&
        getContentSize(ctx) <= state.scrollLength &&
        state.scrollPending <= INITIAL_SCROLL_ZERO_TARGET_EPSILON
    );
}

/** The target follows its item's measured position; see getCurrentTargetOffset. */
function isMeasuredIndexTarget(ctx: StateContext, scrollingTo: ActiveScrollTarget) {
    return (
        isIndexScrollTarget(ctx, scrollingTo) &&
        scrollingTo.index !== undefined &&
        getLayoutOffset(ctx, scrollingTo.index) !== undefined
    );
}

function getResolvedScrollCompletionState(ctx: StateContext, scrollingTo: ActiveScrollTarget) {
    const { state } = ctx;
    const isWebInitialScroll = Platform.OS === "web" && scrollingTo.isInitialScroll;
    const scroll = isWebInitialScroll ? getObservedScrollOffset(ctx, state.scrollPending) : state.scrollPending;
    const adjust = state.scrollAdjustHandler.getAdjust();
    const clampedTargetOffset = getCurrentTargetOffset(ctx, scrollingTo);
    const maxOffset = clampScrollOffset(ctx, scroll, scrollingTo);
    const diff1 = Math.abs(scroll - clampedTargetOffset);
    const adjustedTargetOffset = clampedTargetOffset + adjust;
    const diff2 = Math.abs(scroll - adjustedTargetOffset);
    const hasMeasuredIndexTarget = isMeasuredIndexTarget(ctx, scrollingTo);
    // The current index offset already includes measurement changes; adding the
    // applied MVCP adjustment again would accept a second, incorrect landing.
    const canUseAdjustedCompletion =
        !isWebInitialScroll && !hasMeasuredIndexTarget && (!scrollingTo.animated || Platform.OS === "ios");
    // Layout can predict the end before an explicit native command lands. Keep its
    // owner until native catches up, so later measurements can correct the target.
    const isWaitingForNativeEnd =
        Platform.OS !== "web" &&
        scrollingTo.isScrollToEnd &&
        !state.maintainingScrollAtEnd &&
        !scrollingTo.isInitialScroll &&
        !scrollingTo.animated &&
        state.lastNativeScroll !== undefined &&
        isNativeOffsetBehind(state.lastNativeScroll, Math.min(clampedTargetOffset, adjustedTargetOffset));

    return {
        clampedTargetOffset,
        // A measurement moved the target away from the offset already issued.
        didTargetOffsetChange: Math.abs(clampedTargetOffset - (scrollingTo.targetOffset ?? scrollingTo.offset)) > 1,
        hasMeasuredIndexTarget,
        isAtResolvedTarget:
            !isWaitingForNativeEnd &&
            Math.abs(scroll - maxOffset) < 1 &&
            (diff1 < 1 || (canUseAdjustedCompletion && diff2 < 1)),
    };
}

function checkFinishedScrollFrame(ctx: StateContext, settled = false) {
    const scrollingTo = ctx.state.scrollingTo;
    if (!scrollingTo || (IsNative && scrollingTo.sourceViewport)) {
        return;
    }

    const { state } = ctx;
    const completionState = getResolvedScrollCompletionState(ctx, scrollingTo);
    // The final event itself may measure another row. Correct only after
    // the last paced command arrives, without starting a second fling.
    if (
        IsNative &&
        scrollingTo.androidMotion &&
        completionState.didTargetOffsetChange &&
        Math.abs(state.scrollPending - scrollingTo.targetOffset!) < 1 &&
        !state.scheduledWork.has("platformScrollCompletion")
    ) {
        scrollingTo.targetOffset = completionState.clampedTargetOffset;
        scrollToFallbackOffset(ctx, scrollingTo.targetOffset);
        return;
    }
    const targetMoved = scrollingTo.animated && !scrollingTo.isInitialScroll && completionState.didTargetOffsetChange;
    if (
        IsNative &&
        targetMoved &&
        scrollingTo.isScrollToEnd &&
        (scrollingTo.viewOffset ?? 0) > 0 &&
        completionState.clampedTargetOffset < (scrollingTo.targetOffset ?? scrollingTo.offset)
    ) {
        // Redirect a shrinking end before native stops at the old offset. A
        // near-zero first event can still be moving away from the new target.
        if (!scrollingTo.androidMotion && !completionState.isAtResolvedTarget) {
            scrollingTo.targetOffset = completionState.clampedTargetOffset;
            state.scheduledWork.cancel("checkFinishedScrollFallback");
            checkFinishedScrollFallback(ctx);
            scrollToFallbackOffset(ctx, scrollingTo.targetOffset, true);
        }
        return;
    }
    // Passing a newly measured target does not stop the platform's animation toward the issued offset.
    const isPassingTarget =
        targetMoved &&
        (Platform.OS === "web" ||
            (completionState.hasMeasuredIndexTarget && !isEndAlignedLastItemTarget(ctx, scrollingTo)));
    if (
        !isPassingTarget &&
        completionState.isAtResolvedTarget &&
        (!scrollingTo.isInitialScroll ||
            state.hasScrolled ||
            completionState.clampedTargetOffset <= INITIAL_SCROLL_COMPLETION_TARGET_EPSILON)
    ) {
        // The last native pixel can take several display frames. A new scroll
        // replaces this quiet-period check, including an exact landing.
        if (
            IsNative &&
            scrollingTo.animated &&
            !scrollingTo.isInitialScroll &&
            !settled &&
            !isAtTargetPixel(state.scrollPending, completionState.clampedTargetOffset)
        ) {
            const quiet = state.isMomentumScrolling ? USER_MOMENTUM_STALL_TIMEOUT_MS : NATIVE_SCROLL_SETTLE_MS;
            const remaining = quiet - (Date.now() - (state.lastNativeScrollTime ?? 0));
            if (remaining > 0) {
                state.scheduledWork.timeout(
                    () => checkFinishedScrollFrame(ctx, true),
                    remaining,
                    "checkFinishedScrollFrame",
                );
                return;
            }
        }
        finishScrollTo(ctx);
    }
}

function scrollToFallbackOffset(ctx: StateContext, offset: number, animated = false) {
    if (Platform.OS !== "web") {
        // Like doScrollTo, the offset already includes every queued adjustment.
        ctx.state.initialMountAdjusts = undefined;
        const motion = ctx.state.scrollingTo?.androidMotion;
        if (motion) motion.issued = offset;
    }
    ctx.state.refScroller.current?.scrollTo({ animated, ...getNativeScrollPoint(ctx, offset) });
}

/** Initial-scroll retries target the index's current offset, or the offset the session was asked for. */
function getRetryTargetOffset(ctx: StateContext, scrollingTo: ActiveScrollTarget) {
    const state = ctx.state;
    const completion = state.initialScroll?.completion;
    const targetOffset =
        Platform.OS === "web" || isMeasuredIndexTarget(ctx, scrollingTo)
            ? getCurrentTargetOffset(ctx, scrollingTo)
            : (completion?.pendingOffset ?? scrollingTo.targetOffset ?? state.scrollPending);
    if (completion?.pendingOffset !== undefined) completion.pendingOffset = targetOffset;
    return targetOffset;
}

// In case checkFinishedScroll does not work correctly, set a maximum timeout
// to make sure it does eventually get cleared, just waiting for scroll to end
export function checkFinishedScrollFallback(ctx: StateContext) {
    const state = ctx.state;
    // Android preparation owns its own timeout until it hands off to the native write.
    if (
        state.scheduledWork.has("checkFinishedScrollFallback") ||
        (IsNative && state.scheduledWork.has("androidScroll"))
    ) {
        return;
    }

    const scrollingTo = state.scrollingTo;
    const shouldFinishInitialZeroTarget = shouldFinishInitialZeroTargetScroll(ctx);
    const silentInitialDispatch = isSilentInitialDispatch(state, scrollingTo);
    const canFinishInitialWithoutNativeProgress =
        scrollingTo !== undefined ? shouldFinishInitialScrollWithoutNativeProgress(state, scrollingTo) : false;
    const geometry = state.nativeScrollGeometry;
    const slowTimeout =
        // Native can silently clamp a follow at the old end. Allow the size event
        // to retry it without repeatedly writing to scrollers that omit events.
        (IsNative &&
            state.maintainingScrollAtEnd === "instant" &&
            geometry &&
            state.lastNativeScroll !== undefined &&
            state.lastNativeScroll + geometry.length >= geometry.content - 1) ||
        (IsNative && !!scrollingTo?.sourceViewport?.jump?.dispatch) ||
        (scrollingTo?.isInitialScroll && !shouldFinishInitialZeroTarget && !canFinishInitialWithoutNativeProgress) ||
        !state.didContainersLayout ||
        // Allow native animations to deliver their first event after an idle period.
        (Platform.OS !== "web" && !!scrollingTo?.animated);
    const initialDelay =
        shouldFinishInitialZeroTarget || canFinishInitialWithoutNativeProgress
            ? 0
            : silentInitialDispatch
              ? SILENT_INITIAL_SCROLL_RETRY_DELAY_MS
              : slowTimeout
                ? 500
                : 100;

    let numChecks = 0;
    let previousScroll = state.scrollPending;
    const scheduleFallbackCheck = (delay: number) => {
        state.scheduledWork.timeout(checkHasScrolled, delay, "checkFinishedScrollFallback");
    };
    const checkHasScrolled = () => {
        const isStillScrollingTo = state.scrollingTo;
        if (isStillScrollingTo) {
            // If the driver omitted the read, issue the committed jump once. A
            // missing receipt is not evidence that the viewport has moved.
            if (IsNative && isStillScrollingTo.sourceViewport?.jump?.dispatch)
                return isStillScrollingTo.sourceViewport.jump.dispatch();
            numChecks++;
            const isNativeInitialPending = isNativeInitialNonZeroTarget(state) && !state.hasScrolled;
            const maxChecks = !silentInitialDispatch && isNativeInitialPending ? INITIAL_SCROLL_MAX_FALLBACK_CHECKS : 5;
            const shouldFinishZeroTarget = shouldFinishInitialZeroTargetScroll(ctx);
            const canFinishInitialScrollWithoutNativeProgress = shouldFinishInitialScrollWithoutNativeProgress(
                state,
                isStillScrollingTo,
            );
            const completionState = getResolvedScrollCompletionState(ctx, isStillScrollingTo);
            const canFinishAfterSilentNativeDispatch =
                Platform.OS === "android" && silentInitialDispatch && completionState.isAtResolvedTarget;
            const shouldRetrySilentInitialNativeScroll =
                canFinishAfterSilentNativeDispatch && state.initialScroll?.completion?.nativeDispatch !== "retried";
            const shouldFinishAfterObservedScroll =
                state.hasScrolled && (!isStillScrollingTo.isInitialScroll || completionState.isAtResolvedTarget);
            const shouldRetryUnalignedInitialScroll =
                isStillScrollingTo.isInitialScroll && !completionState.isAtResolvedTarget;
            // Fabric can drop an instant jump during the destination commit. The first
            // native receipt releases the source viewport, even if the offset was clamped.
            const retryJump =
                IsNative &&
                Platform.OS === "ios" &&
                numChecks === 1 &&
                !isStillScrollingTo.isScrollToEnd &&
                isStillScrollingTo.sourceViewport?.jump &&
                !state.scrollRequest?.waiting;
            const shouldRetryUnalignedIndexScroll =
                IsNative &&
                Platform.OS !== "web" &&
                !isStillScrollingTo.isInitialScroll &&
                (isEndAlignedLastItemTarget(ctx, isStillScrollingTo) ||
                    (isMeasuredIndexTarget(ctx, isStillScrollingTo) &&
                        (completionState.didTargetOffsetChange ||
                            (Platform.OS === "ios" && !isStillScrollingTo.animated)))) &&
                !completionState.isAtResolvedTarget &&
                numChecks <= maxChecks;
            const isAnimatedMaintain = !!(
                isStillScrollingTo.animated &&
                isStillScrollingTo.isScrollToEnd &&
                state.maintainingScrollAtEnd === "animated"
            );
            const didMaintainProgress = isAnimatedMaintain && Math.abs(state.scrollPending - previousScroll) > 0.1;
            previousScroll = state.scrollPending;
            const isMovingNativeRequest =
                Platform.OS !== "web" &&
                !isStillScrollingTo.isInitialScroll &&
                isStillScrollingTo.animated &&
                Date.now() - (state.lastNativeScrollTime ?? 0) < USER_MOMENTUM_STALL_TIMEOUT_MS;
            if (
                (didMaintainProgress || isMovingNativeRequest) &&
                (!completionState.isAtResolvedTarget ||
                    completionState.didTargetOffsetChange ||
                    state.scheduledWork.has("checkFinishedScrollFrame"))
            ) {
                // A stale momentum-end event can arrive during an animation, including a native
                // status-bar interruption whose sparse final frames precede onScrollToTop.
                numChecks = 0;
                scheduleFallbackCheck(100);
            } else if (shouldRetrySilentInitialNativeScroll) {
                const targetOffset = getRetryTargetOffset(ctx, isStillScrollingTo);
                const jiggleOffset =
                    targetOffset >= SILENT_INITIAL_SCROLL_TARGET_EPSILON
                        ? targetOffset - SILENT_INITIAL_SCROLL_TARGET_EPSILON
                        : targetOffset + SILENT_INITIAL_SCROLL_TARGET_EPSILON;
                if (state.initialScroll?.completion) state.initialScroll.completion.nativeDispatch = "retried";
                scrollToFallbackOffset(ctx, jiggleOffset);
                // Adjustments can move the target while the nudge is pending, so return to its current offset.
                state.scheduledWork.frame(
                    () => scrollToFallbackOffset(ctx, getRetryTargetOffset(ctx, isStillScrollingTo)),
                    "checkFinishedScrollRetryFrame",
                );
                scheduleFallbackCheck(SILENT_INITIAL_SCROLL_RETRY_DELAY_MS);
            } else if (
                IsNative && isStillScrollingTo.androidMotion
                    ? numChecks <= maxChecks &&
                      (state.scheduledWork.has("platformScrollCompletion") || completionState.didTargetOffsetChange)
                    : shouldRetryUnalignedIndexScroll || retryJump
            ) {
                // Without native progress a paced request is waiting on its render
                // window. Send the pinned landing once without starting a fling.
                if (isStillScrollingTo.androidMotion) state.scheduledWork.cancel("platformScrollCompletion");
                isStillScrollingTo.targetOffset = completionState.clampedTargetOffset;
                const animated = !!isStillScrollingTo.animated && !isStillScrollingTo.androidMotion;
                scrollToFallbackOffset(ctx, completionState.clampedTargetOffset, animated);
                // Give a corrected animation the same time to start as the first one.
                scheduleFallbackCheck(animated ? USER_MOMENTUM_STALL_TIMEOUT_MS : 100);
            } else if (
                shouldFinishZeroTarget ||
                shouldFinishAfterObservedScroll ||
                canFinishInitialScrollWithoutNativeProgress ||
                canFinishAfterSilentNativeDispatch ||
                numChecks > maxChecks
            ) {
                if (
                    Platform.OS !== "web" &&
                    !isStillScrollingTo.isInitialScroll &&
                    !(isStillScrollingTo.isScrollToEnd && state.maintainingScrollAtEnd) &&
                    !state.scrollRequest?.waiting &&
                    !completionState.isAtResolvedTarget
                ) {
                    cancelScroll(ctx, false);
                } else {
                    finishScrollTo(ctx);
                }
            } else {
                if (isNativeInitialPending || shouldRetryUnalignedInitialScroll) {
                    scrollToFallbackOffset(ctx, getRetryTargetOffset(ctx, isStillScrollingTo));
                }
                scheduleFallbackCheck(silentInitialDispatch ? SILENT_INITIAL_SCROLL_RETRY_DELAY_MS : 100);
            }
        }
    };
    scheduleFallbackCheck(initialDelay);
}
