import { WorkKey } from "@/core/ScheduledWork";
import { Platform } from "@/platform/Platform";
import { type StateContext, set$ } from "@/state/state";

type InternalState = StateContext["state"];

// Each issued target owns its completion callbacks. A replacement may still
// be waiting for layout, so the request promise has a separate lifetime.
export function replaceScrollTarget(state: InternalState, next?: InternalState["scrollingTo"]) {
    const { scheduledWork, scrollingTo } = state;
    scheduledWork.cancel(WorkKey.checkFinishedScrollFrame);
    scheduledWork.cancel(WorkKey.checkFinishedScrollRetryFrame);
    scheduledWork.cancel(WorkKey.checkFinishedScrollFallback);
    scheduledWork.cancel(WorkKey.platformScrollCompletion);
    if (!Platform.isWeb) {
        scheduledWork.cancel(WorkKey.preparedScroll);
        scrollingTo?.sourceViewport?.jump?.restore();
    }
    if (next) {
        if (!Platform.isWeb) next.sourceViewport = scrollingTo?.sourceViewport;
    } else state.scrollTargetPinnedRange = undefined;
    state.scrollingTo = next;
    if (!!scrollingTo !== !!next) state.onScrollTargetChanged?.();
}

export function syncScrollActive(ctx: StateContext) {
    const { state } = ctx;
    set$(
        ctx,
        "isScrollActive",
        !!state.isDragging || !!state.isMomentumScrolling || !!state.scrollingTo || !!state.scrollRequest,
    );
}

export function detachScrollRequest(state: InternalState, request: InternalState["scrollRequest"]) {
    if (!request || state.scrollRequest !== request) return;
    if (request.waiting) state.scheduledWork.cancel(WorkKey.imperativeScrollReady);
    state.scrollRequest = undefined;
    return request.resolve;
}

export function cancelImperativeScroll(state: InternalState) {
    replaceScrollTarget(state);
    state.pendingStartEdgeSeek = undefined;
    // Teardown settles the promise without a layout pass or a native write.
    detachScrollRequest(state, state.scrollRequest)?.();
}
