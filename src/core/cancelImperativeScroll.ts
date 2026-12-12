import { IsNative } from "@/constants-platform";
import { isAtTargetPixel } from "@/core/clampScrollOffset";
import { type StateContext, set$ } from "@/state/state";

type InternalState = StateContext["state"];

export function cancelScrollCompletionChecks(state: InternalState) {
    const { scheduledWork, scrollingTo } = state;
    scheduledWork.cancel("checkFinishedScrollFrame");
    scheduledWork.cancel("checkFinishedScrollRetryFrame");
    scheduledWork.cancel("checkFinishedScrollFallback");
    scheduledWork.cancel("platformScrollCompletion");
    if (IsNative) {
        scheduledWork.cancel("androidScroll");
        scrollingTo?.sourceViewport?.jump?.restore();
        if (scrollingTo?.androidMotion) {
            const { event, issued } = scrollingTo.androidMotion;
            scrollingTo.androidMotion = undefined;
            // Finish releasing the request before a handler can scroll again.
            if (event && (state.props.onMomentumScrollEnd || state.props.onProgrammaticMomentumInternal)) {
                // A worklet can interrupt after the view moved but before JS got the scroll event.
                const pending =
                    issued !== undefined && !isAtTargetPixel(state.lastNativeScroll ?? state.scroll, issued);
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
}

export function syncScrollActive(ctx: StateContext) {
    const { state } = ctx;
    set$(
        ctx,
        "isScrollActive",
        !!state.isDragging || !!state.isMomentumScrolling || !!state.scrollingTo || !!state.pendingScrollResolve,
    );
}

export function settlePendingImperativeScroll(state: InternalState) {
    const resolvePendingScroll = state.pendingScrollResolve;
    state.pendingScrollResolve = undefined;
    state.pendingScrollToEnd = undefined;
    resolvePendingScroll?.();
}

export function cancelImperativeScroll(state: InternalState) {
    cancelScrollCompletionChecks(state);
    state.scheduledWork.cancel("imperativeScrollReady");

    // Match request supersession by resolving cancellation. Calling finishScrollTo here would
    // recalculate layout and commit adjustments against a list that is already unmounting.
    state.pendingStartEdgeSeek = undefined;
    state.scrollingTo = undefined;
    state.scrollTargetPinnedRange = undefined;
    settlePendingImperativeScroll(state);
}
