import { USER_MOMENTUM_STALL_TIMEOUT_MS } from "@/constants";
import { cancelScroll } from "@/core/cancelScroll";
import { clampScrollOffset, isAtTargetPixel } from "@/core/clampScrollOffset";
import { getNativeScrollPoint, schedulePreparedScroll } from "@/core/doScrollParams";
import { finishScrollTo } from "@/core/finishScrollTo";
import {
    getCurrentTargetOffset,
    getIssuedOffset,
    isEndAlignedLastItemTarget,
    isIndexScrollTarget,
} from "@/core/getCurrentTargetOffset";
import { getDataLength } from "@/core/IndexedData";
import { getObservedScrollOffset } from "@/core/observedScroll";
import { WorkKey } from "@/core/ScheduledWork";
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
        if (schedulePreparedScroll(ctx) || target?.sourceViewport?.awaitingCommit) return;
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
            state.scheduledWork.frame(() => retry(false), WorkKey.platformScrollCompletion);
            return;
        }
        const scroller = state.refScroller.current;
        if (!scroller) return;
        target.endRetry = { offset: targetOffset, size };
        scroller.scrollTo({ animated: false, ...getNativeScrollPoint(ctx, targetOffset) });
    };
    state.scheduledWork.cancel(WorkKey.platformScrollCompletion);
    retry(true);
}

export function isRoundedInitialEnd(
    state: StateContext["state"],
    target: InternalScrollTarget | undefined,
    scroll: number,
    offset: number,
) {
    // Above 2^24 points Fabric's float layout can round a content height to a
    // two-point step. Only accept the extra point at the actual native end.
    const geometry = state.nativeScrollGeometry;
    return (
        Platform.OS === "ios" &&
        target?.isInitialScroll &&
        target.kind === "end" &&
        offset >= 2 ** 24 &&
        Math.abs(scroll - offset) < 2 &&
        geometry !== undefined &&
        Math.abs(scroll + geometry.length - geometry.content) < 1
    );
}

// The resolved index already includes measurement changes. Applying the adjustment
// again would accept a second, incorrect landing.
function getLanding(ctx: StateContext, target: InternalScrollTarget) {
    const { state } = ctx;
    const webInitial = Platform.isWeb && target.isInitialScroll;
    const scroll = webInitial ? getObservedScrollOffset(ctx, state.scrollPending) : state.scrollPending;
    const offset = getCurrentTargetOffset(ctx, target);
    const indexed = isIndexScrollTarget(ctx, target) && state.layout?.hasIndex(target.index);
    const issued = getIssuedOffset(target);
    const adjusted = offset + state.scrollAdjustHandler.getAdjust();
    const allowAdjust = !webInitial && !indexed && (!target.animated || Platform.OS === "ios");
    // An optimistic end can be ahead of the native scroll event.
    const waitingForEnd =
        !Platform.isWeb &&
        target.isScrollToEnd &&
        !state.maintainingScrollAtEnd &&
        !target.isInitialScroll &&
        !target.animated &&
        state.lastNativeScroll !== undefined &&
        isNativeOffsetBehind(state.lastNativeScroll, Math.min(offset, adjusted));
    return {
        aligned:
            !waitingForEnd &&
            (Math.abs(scroll - offset) < 1 ||
                isRoundedInitialEnd(state, target, scroll, offset) ||
                (allowAdjust && Math.abs(scroll - adjusted) < 1)) &&
            Math.abs(scroll - clampScrollOffset(ctx, scroll, target)) < 1,
        indexed,
        issued,
        moved: Math.abs(offset - issued) > 1,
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
        Platform.isWeb &&
        target.animated &&
        !target.isInitialScroll &&
        Math.abs(ctx.state.scrollPending - getIssuedOffset(target)) >= 2
    )
        return;
    // Two bootstrap passes agreed on the visible rows. Recheck after the scroll handler, while
    // letting a replacement request cancel this check just like the normal frame.
    if (target.measuredInitialEnd && Platform.OS === "ios" && ctx.state.hasScrolled) {
        scheduledWork.microtask(() => {
            const state = ctx.state;
            const geometry = state.nativeScrollGeometry;
            if (
                state.didContainersLayout &&
                !state.initialScroll?.bootstrap &&
                !scheduledWork.has(WorkKey.initialScrollLayout) &&
                geometry &&
                Math.abs(state.scrollPending + geometry.length - geometry.content) < 1 &&
                state.lastNativeScroll === state.scrollPending &&
                !state.pendingEndMeasurements?.size &&
                !state.initialMountAdjusts?.length &&
                !state.pendingNativeMVCPAdjust &&
                Math.abs(getCurrentTargetOffset(ctx, target) - getIssuedOffset(target)) <= 1
            ) {
                checkFinishedScrollFrame(ctx);
            } else {
                scheduledWork.frame(() => checkFinishedScrollFrame(ctx), WorkKey.checkFinishedScrollFrame);
            }
        }, WorkKey.checkFinishedScrollFrame);
        return;
    }
    // Measurements and adjustments in this frame can still move the destination.
    scheduledWork.frame(() => checkFinishedScrollFrame(ctx), WorkKey.checkFinishedScrollFrame);
}

function checkFinishedScrollFrame(ctx: StateContext, settled = false) {
    const { state } = ctx;
    const { scrollingTo: target, scheduledWork, scrollPending } = state;
    if (!target || (!Platform.isWeb && target.sourceViewport)) return;
    const { aligned, indexed, issued, moved, offset } = getLanding(ctx, target);
    const animated = target.animated && !target.isInitialScroll;
    if (animated && moved) {
        if (!Platform.isWeb && target.isScrollToEnd && (target.viewOffset ?? 0) > 0 && offset < issued) {
            // Redirect a shrinking end before native stops at the old offset.
            if (!aligned) {
                scheduledWork.cancel(WorkKey.checkFinishedScrollFallback);
                checkFinishedScrollFallback(ctx);
                retryScroll(ctx, target, offset, true);
            }
            return;
        }
        // The animation may just be passing the new destination.
        if (Platform.isWeb || (indexed && !isEndAlignedLastItemTarget(ctx, target))) return;
    }
    if (!aligned || (target.isInitialScroll && !state.hasScrolled && offset > 1)) return;
    // Let the last native pixel settle. Another scroll event replaces this check.
    if (!Platform.isWeb && animated && !settled && !isAtTargetPixel(state, scrollPending, offset)) {
        const quiet = state.isMomentumScrolling ? USER_MOMENTUM_STALL_TIMEOUT_MS : NATIVE_SCROLL_SETTLE_MS;
        const remaining = quiet - (Date.now() - (state.lastNativeScrollTime ?? 0));
        if (remaining > 0) {
            scheduledWork.timeout(
                () => checkFinishedScrollFrame(ctx, true),
                remaining,
                WorkKey.checkFinishedScrollFrame,
            );
            return;
        }
    }
    finishScrollTo(ctx);
}

function retryScroll(ctx: StateContext, target: InternalScrollTarget, offset: number, animated = false) {
    if (!Platform.isWeb) {
        // The resolved offset already includes every queued adjustment.
        ctx.state.initialMountAdjusts = undefined;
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
    const offset = getIssuedOffset(target);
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
        Platform.isWeb || landing.indexed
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
        scheduledWork.has(WorkKey.checkFinishedScrollFallback) ||
        (!Platform.isWeb && scheduledWork.has(WorkKey.preparedScroll))
    ) {
        return;
    }

    const silent = target.isInitialScroll && state.initialScroll?.completion?.nativeDispatch && !state.hasScrolled;
    const waitForNative =
        !Platform.isWeb &&
        (target.sourceViewport?.jump?.dispatch ||
            (state.maintainingScrollAtEnd === "instant" &&
                geometry &&
                state.lastNativeScroll !== undefined &&
                state.lastNativeScroll + geometry.length >= geometry.content - 1) ||
            target.animated);
    const nativeRequest = !Platform.isWeb && !target.isInitialScroll;
    let checks = 0;
    let previousScroll = state.scrollPending;
    const schedule = (delay: number) => {
        if (state.scrollingTo === target) scheduledWork.timeout(check, delay, WorkKey.checkFinishedScrollFallback);
    };
    const check = () => {
        if (state.scrollingTo !== target) return;
        // A missing read is not evidence that the viewport moved.
        if (!Platform.isWeb && target.sourceViewport?.jump?.dispatch) return target.sourceViewport.jump.dispatch();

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
        if ((progress || moving) && (!aligned || moved || scheduledWork.has(WorkKey.checkFinishedScrollFrame))) {
            // A stale momentum-end event can arrive during an animation.
            checks = 0;
            return schedule(100);
        }

        const pending = !state.hasScrolled && hasPendingInitialOffset(state);
        const exhausted = ++checks > (pending && !silent ? 20 : 5);
        const silentLanding = Platform.OS === "android" && silent && aligned;
        const completion = state.initialScroll?.completion;
        if (silentLanding && completion && completion.nativeDispatch !== "retried") {
            const end = initialRetryOffset(ctx, target, landing);
            completion.nativeDispatch = "retried";
            retryScroll(ctx, target, end >= 1 ? end - 1 : end + 1);
            // Return to the latest destination only if the nudge didn't interrupt this request.
            if (state.scrollingTo !== target) return;
            scheduledWork.frame(
                () => retryScroll(ctx, target, initialRetryOffset(ctx, target)),
                WorkKey.checkFinishedScrollRetryFrame,
            );
            return schedule(SILENT_INITIAL_SCROLL_RETRY_DELAY_MS);
        }
        const retry =
            !Platform.isWeb &&
            !exhausted &&
            nativeRequest &&
            !aligned &&
            (isEndAlignedLastItemTarget(ctx, target) ||
                (indexed && (moved || (Platform.OS === "ios" && !target.animated))));
        // Fabric can drop an instant jump during the destination commit. The first
        // native receipt releases the source viewport, even if the offset was clamped.
        const retryJump =
            Platform.OS === "ios" &&
            checks === 1 &&
            !target.isScrollToEnd &&
            target.sourceViewport?.jump &&
            !state.scrollRequest?.waiting;
        if (retry || retryJump) {
            const animated = !!target.animated;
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
