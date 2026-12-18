import { isAtTargetPixel } from "@/core/clampScrollOffset";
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
        if (scrollingTo?.androidMotion) {
            const { event, issued } = scrollingTo.androidMotion;
            scrollingTo.androidMotion = undefined;
            // Finish releasing the request before a handler can scroll again.
            if (event && (state.props.onMomentumScrollEnd || state.props.onProgrammaticMomentumInternal)) {
                // A worklet can interrupt after the view moved but before JS got the scroll event.
                const pending =
                    issued !== undefined && !isAtTargetPixel(state, state.lastNativeScroll ?? state.scroll, issued);
                queueMicrotask(() => {
                    if (state.isUnmounted) return;
                    const { onMomentumScrollEnd, onProgrammaticMomentumInternal } = state.props;
                    const nativeEvent = onProgrammaticMomentumInternal?.(
                        "onMomentumScrollEnd",
                        event.nativeEvent,
                        pending && !!onMomentumScrollEnd,
                    );
                    onMomentumScrollEnd?.(
                        nativeEvent
                            ? Object.assign(Object.create(Object.getPrototypeOf(event)), event, { nativeEvent })
                            : event,
                    );
                });
            }
        }
    }
    if (next) {
        if (!Platform.isWeb) next.sourceViewport = scrollingTo?.sourceViewport;
    } else state.scrollTargetPinnedRange = undefined;
    state.scrollingTo = next;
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
