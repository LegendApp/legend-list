import { addTotalSize } from "@/core/addTotalSize";
import { detachScrollRequest, replaceScrollTarget, syncScrollActive } from "@/core/cancelImperativeScroll";
import { doMaintainScrollAtEnd } from "@/core/doMaintainScrollAtEnd";
import { finishInitialScroll } from "@/core/finishInitialScroll";
import { getDataLength } from "@/core/IndexedData";
import { recalculateSettledScroll } from "@/core/recalculateSettledScroll";
import { Platform, PlatformAdjustBreaksScroll } from "@/platform/Platform";
import type { StateContext } from "@/state/state";

export function finishScrollTo(ctx: StateContext) {
    const state = ctx.state;
    const scrollingTo = state?.scrollingTo;
    if (scrollingTo) {
        // A retry can synchronously dispatch a replacement through the scroller.
        state.scheduledWork.flush("checkFinishedScrollRetryFrame");
        if (state.scrollingTo !== scrollingTo) return;
        const request = state.scrollRequest?.waiting ? undefined : state.scrollRequest;
        const finishesInitialScroll = scrollingTo.isInitialScroll || state.initialScroll !== undefined;
        const waitForCompletionFrame = finishesInitialScroll && !!scrollingTo.waitForInitialScrollCompletionFrame;
        // A deferred reveal must remain cancellable through its completion frame.
        const resolve = waitForCompletionFrame ? undefined : detachScrollRequest(state, request);
        state.scrollHistory.length = 0;
        replaceScrollTarget(state);
        syncScrollActive(ctx);

        if (state.pendingTotalSize !== undefined) {
            addTotalSize(ctx, null, state.pendingTotalSize);
        }

        if (PlatformAdjustBreaksScroll || Platform.OS === "macos") {
            state.scrollAdjustHandler.commitPendingAdjust(scrollingTo);
        }

        const complete = () => {
            if (waitForCompletionFrame) {
                if (request && state.scrollRequest !== request) return;
                detachScrollRequest(state, request)?.();
                syncScrollActive(ctx);
            } else {
                resolve?.();
            }
            if (state.pendingMaintainScrollAtEnd) {
                state.maintainingScrollAtEnd = undefined;
                doMaintainScrollAtEnd(ctx, {
                    immediate: !!scrollingTo.isInitialScroll,
                    viewOffset: scrollingTo.isScrollToEnd ? scrollingTo.viewOffset : undefined,
                });
            }
        };

        if (finishesInitialScroll) {
            const isOffsetSession = state.initialScroll?.kind === "offset";
            const shouldPreserveResizeTarget =
                !!scrollingTo.isInitialScroll && getDataLength(state) > 0 && state.initialScroll?.viewPosition === 1;
            finishInitialScroll(ctx, {
                onFinished: complete,
                preserveTarget: (isOffsetSession && getDataLength(state) === 0) || shouldPreserveResizeTarget,
                recalculateItems: true,
                syncObservedOffset: isOffsetSession,
                waitForCompletionFrame,
            });
            return;
        }

        recalculateSettledScroll(ctx);
        complete();
    }
}
