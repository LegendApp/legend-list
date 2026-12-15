import { USER_MOMENTUM_STALL_TIMEOUT_MS } from "@/constants";
import { IsNative } from "@/constants-platform";
import { cancelScroll } from "@/core/cancelScroll";
import { clampScrollOffset, isAtTargetPixel } from "@/core/clampScrollOffset";
import { getNativeScrollPoint, scheduleAndroidScroll } from "@/core/doScrollParams";
import { finishScrollTo } from "@/core/finishScrollTo";
import { getCurrentTargetOffset, isEndAlignedLastItemTarget, isIndexScrollTarget } from "@/core/getCurrentTargetOffset";
import { getDataLength } from "@/core/IndexedData";
import { getObservedScrollOffset } from "@/core/observedScroll";
import { Platform } from "@/platform/Platform";
import { getContentSize } from "@/state/getContentSize";
import type { StateContext } from "@/state/state";
import type { InternalScrollTarget } from "@/types.internal";

export { getCurrentTargetOffset };

const NATIVE_SCROLL_SETTLE_MS = 64;
const SILENT_INITIAL_SCROLL_RETRY_DELAY_MS = 16;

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

// The resolved index already includes measurement changes. Applying the adjustment
// again would accept a second, incorrect landing.
function getLanding(ctx: StateContext, target: InternalScrollTarget) {
    const { state } = ctx;
    const webInitial = Platform.OS === "web" && target.isInitialScroll;
    const scroll = webInitial ? getObservedScrollOffset(ctx, state.scrollPending) : state.scrollPending;
    const offset = getCurrentTargetOffset(ctx, target);
    const indexed = isIndexScrollTarget(ctx, target) && state.layoutStoreRuntime?.store.hasIndex(target.index);
    const adjusted = offset + state.scrollAdjustHandler.getAdjust();
    const allowAdjust = !webInitial && !indexed && (!target.animated || Platform.OS === "ios");
    // An optimistic end can be ahead of the native scroll event.
    const waitingForEnd =
        IsNative &&
        Platform.OS !== "web" &&
        target.isScrollToEnd &&
        !state.maintainingScrollAtEnd &&
        !target.isInitialScroll &&
        !target.animated &&
        state.lastNativeScroll !== undefined &&
        isNativeOffsetBehind(state.lastNativeScroll, Math.min(offset, adjusted));
    return {
        aligned:
            !waitingForEnd &&
            (Math.abs(scroll - offset) < 1 || (allowAdjust && Math.abs(scroll - adjusted) < 1)) &&
            Math.abs(scroll - clampScrollOffset(ctx, scroll, target)) < 1,
        indexed,
        moved: Math.abs(offset - (target.targetOffset ?? target.offset)) > 1,
        offset,
    };
}

export function checkFinishedScroll(ctx: StateContext, options?: { onlyIfAligned?: boolean }) {
    const { scrollingTo: target, scheduledWork } = ctx.state;
    if (!target) return;
    if (options?.onlyIfAligned && (!target.isInitialScroll || target.animated || !getLanding(ctx, target).aligned))
        return;
    // A web animation must be within one point of the resolved offset, which
    // itself must be within one point of the issued command. The DOM handles retargeting.
    if (
        Platform.OS === "web" &&
        target.animated &&
        !target.isInitialScroll &&
        Math.abs(ctx.state.scrollPending - (target.targetOffset ?? target.offset)) >= 2
    )
        return;
    // Measurements and adjustments in this frame can still move the destination.
    scheduledWork.frame(() => checkFinishedScrollFrame(ctx), "checkFinishedScrollFrame");
}

function checkFinishedScrollFrame(ctx: StateContext, settled = false) {
    const { state } = ctx;
    const { scrollingTo: target, scheduledWork, scrollPending } = state;
    if (!target || (IsNative && target.sourceViewport)) return;
    const { aligned, indexed, moved, offset } = getLanding(ctx, target);
    const animated = target.animated && !target.isInitialScroll;
    if (
        IsNative &&
        moved &&
        target.androidMotion &&
        Math.abs(scrollPending - target.targetOffset!) < 1 &&
        !scheduledWork.has("platformScrollCompletion")
    ) {
        // The final paced step itself can measure another row. Correct without a new fling.
        retryScroll(ctx, target, offset);
        return;
    }
    if (animated && moved) {
        if (
            IsNative &&
            target.isScrollToEnd &&
            (target.viewOffset ?? 0) > 0 &&
            offset < (target.targetOffset ?? target.offset)
        ) {
            // Redirect a shrinking end before native stops at the old offset.
            if (!target.androidMotion && !aligned) {
                scheduledWork.cancel("checkFinishedScrollFallback");
                checkFinishedScrollFallback(ctx);
                retryScroll(ctx, target, offset, true);
            }
            return;
        }
        // The animation may just be passing the new destination.
        if (Platform.OS === "web" || (indexed && !isEndAlignedLastItemTarget(ctx, target))) return;
    }
    if (!aligned || (target.isInitialScroll && !state.hasScrolled && offset > 1)) return;
    // Let the last native pixel settle. Another scroll event replaces this check.
    if (IsNative && animated && !settled && !isAtTargetPixel(scrollPending, offset)) {
        const quiet = state.isMomentumScrolling ? USER_MOMENTUM_STALL_TIMEOUT_MS : NATIVE_SCROLL_SETTLE_MS;
        const remaining = quiet - (Date.now() - (state.lastNativeScrollTime ?? 0));
        if (remaining > 0) {
            scheduledWork.timeout(() => checkFinishedScrollFrame(ctx, true), remaining, "checkFinishedScrollFrame");
            return;
        }
    }
    finishScrollTo(ctx);
}

function retryScroll(ctx: StateContext, target: InternalScrollTarget, offset: number, animated = false) {
    if (Platform.OS !== "web") {
        // The resolved offset already includes every queued adjustment.
        ctx.state.initialMountAdjusts = undefined;
        if (target.androidMotion) target.androidMotion.issued = offset;
    }
    if (!target.isInitialScroll) target.targetOffset = offset;
    ctx.state.refScroller.current?.scrollTo({ animated, ...getNativeScrollPoint(ctx, offset) });
}

function hasPendingInitialOffset(state: StateContext["state"]) {
    return !state.didFinishInitialScroll && (state.initialScroll?.completion?.pendingOffset ?? 0) > 1;
}

function canFinishInitial(ctx: StateContext, target: InternalScrollTarget) {
    if (!target.isInitialScroll) return false;
    const { state } = ctx;
    if (state.scrollPending <= 1 && getDataLength(state) > 0 && getContentSize(ctx) <= state.scrollLength) return true;
    const initial = state.initialScroll;
    const offset = target.targetOffset ?? target.offset;
    return (
        !target.animated &&
        state.didContainersLayout &&
        (!initial || initial.kind === "offset") &&
        (state.hasScrolled || !initial?.completion?.nativeDispatch) &&
        offset > 1 &&
        Math.abs(state.scroll - offset) <= 1 &&
        Math.abs(state.scrollPending - offset) <= 1 &&
        (target.waitForInitialScrollCompletionFrame || hasPendingInitialOffset(state))
    );
}

// A measured index follows layout. An initial offset keeps the session's pending position.
function initialRetryOffset(ctx: StateContext, target: InternalScrollTarget, landing = getLanding(ctx, target)) {
    const { state } = ctx;
    const completion = state.initialScroll?.completion;
    const offset =
        Platform.OS === "web" || landing.indexed
            ? landing.offset
            : (completion?.pendingOffset ?? target.targetOffset ?? state.scrollPending);
    if (completion?.pendingOffset !== undefined) completion.pendingOffset = offset;
    return offset;
}

// Native commands can be silently clamped or emit no event. Keep one retry budget
// for the issued target even if momentum-end also asks for a fallback.
export function checkFinishedScrollFallback(ctx: StateContext) {
    const { state } = ctx;
    const { scheduledWork, scrollingTo: target, nativeScrollGeometry: geometry } = state;
    if (
        !target ||
        scheduledWork.has("checkFinishedScrollFallback") ||
        (IsNative && scheduledWork.has("androidScroll"))
    ) {
        return;
    }

    const silent = target.isInitialScroll && state.initialScroll?.completion?.nativeDispatch && !state.hasScrolled;
    const waitForNative =
        IsNative &&
        (target.sourceViewport?.jump?.dispatch ||
            (state.maintainingScrollAtEnd === "instant" &&
                geometry &&
                state.lastNativeScroll !== undefined &&
                state.lastNativeScroll + geometry.length >= geometry.content - 1) ||
            (Platform.OS !== "web" && target.animated));
    const nativeRequest = IsNative && Platform.OS !== "web" && !target.isInitialScroll;
    let checks = 0;
    let previousScroll = state.scrollPending;
    const schedule = (delay: number) => {
        if (state.scrollingTo === target) scheduledWork.timeout(check, delay, "checkFinishedScrollFallback");
    };
    const check = () => {
        if (state.scrollingTo !== target) return;
        // A missing read is not evidence that the viewport moved.
        if (IsNative && target.sourceViewport?.jump?.dispatch) return target.sourceViewport.jump.dispatch();

        const landing = getLanding(ctx, target);
        const { aligned, indexed, moved, offset } = landing;
        const following = target.isScrollToEnd && state.maintainingScrollAtEnd;
        const progress =
            target.animated && following === "animated" && Math.abs(state.scrollPending - previousScroll) > 0.1;
        previousScroll = state.scrollPending;
        const moving =
            nativeRequest &&
            target.animated &&
            Date.now() - (state.lastNativeScrollTime ?? 0) < USER_MOMENTUM_STALL_TIMEOUT_MS;
        if ((progress || moving) && (!aligned || moved || scheduledWork.has("checkFinishedScrollFrame"))) {
            // A stale momentum-end event can arrive during an animation.
            checks = 0;
            return schedule(100);
        }

        const pending = !state.hasScrolled && hasPendingInitialOffset(state);
        const exhausted = ++checks > (pending && !silent ? 20 : 5);
        const silentLanding = IsNative && Platform.OS === "android" && silent && aligned;
        const completion = state.initialScroll?.completion;
        if (silentLanding && completion && completion.nativeDispatch !== "retried") {
            const end = initialRetryOffset(ctx, target, landing);
            completion.nativeDispatch = "retried";
            retryScroll(ctx, target, end >= 1 ? end - 1 : end + 1);
            // Return to the latest destination only if the nudge didn't interrupt this request.
            if (state.scrollingTo !== target) return;
            scheduledWork.frame(
                () => retryScroll(ctx, target, initialRetryOffset(ctx, target)),
                "checkFinishedScrollRetryFrame",
            );
            return schedule(SILENT_INITIAL_SCROLL_RETRY_DELAY_MS);
        }
        const retry =
            IsNative &&
            !exhausted &&
            (target.androidMotion
                ? scheduledWork.has("platformScrollCompletion") || moved
                : nativeRequest &&
                  !aligned &&
                  (isEndAlignedLastItemTarget(ctx, target) ||
                      (indexed && (moved || (Platform.OS === "ios" && !target.animated)))));
        // Fabric can drop an instant jump during the destination commit. The first
        // native receipt releases the source viewport, even if the offset was clamped.
        const retryJump =
            IsNative &&
            Platform.OS === "ios" &&
            checks === 1 &&
            !target.isScrollToEnd &&
            target.sourceViewport?.jump &&
            !state.scrollRequest?.waiting;
        if (retry || retryJump) {
            // A stalled paced scroll can land in its pinned window without another fling.
            if (target.androidMotion) scheduledWork.cancel("platformScrollCompletion");
            const animated = !!target.animated && !target.androidMotion;
            retryScroll(ctx, target, offset, animated);
            return schedule(animated ? USER_MOMENTUM_STALL_TIMEOUT_MS : 100);
        }
        if (
            exhausted ||
            silentLanding ||
            (state.hasScrolled && (!target.isInitialScroll || aligned)) ||
            canFinishInitial(ctx, target)
        ) {
            if (nativeRequest && !following && !state.scrollRequest?.waiting && !aligned) {
                cancelScroll(ctx, false);
            } else {
                finishScrollTo(ctx);
            }
            return;
        }
        if (pending || (target.isInitialScroll && !aligned)) {
            retryScroll(ctx, target, initialRetryOffset(ctx, target, landing));
        }
        schedule(silent ? SILENT_INITIAL_SCROLL_RETRY_DELAY_MS : 100);
    };
    if (canFinishInitial(ctx, target)) return schedule(0);
    if (silent) return schedule(SILENT_INITIAL_SCROLL_RETRY_DELAY_MS);
    const slow = waitForNative || target.isInitialScroll || !state.didContainersLayout;
    schedule(slow ? USER_MOMENTUM_STALL_TIMEOUT_MS : 100);
}
