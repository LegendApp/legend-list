import { IsNative } from "@/constants-platform";
import { detachScrollRequest, syncScrollActive } from "@/core/cancelImperativeScroll";
import { cancelScroll, stopScrollAnimation } from "@/core/cancelScroll";
import { interruptMaintainScrollAtEnd, rearmEndFollowIfSettled } from "@/core/finishMaintainScrollAtEnd";
import { type StateContext, set$ } from "@/state/state";
import type { ScrollRequest } from "@/types.internal";

export type ScrollRequestRun = () => boolean | "unreachable";

export interface ScrollRequestTracker {
    runNow(request: ScrollRequest, run: ScrollRequestRun): void;
    runNowIfIdle(run: ScrollRequestRun): Promise<void>;
    start(resolve: () => void): ScrollRequest;
}

function supersedeInstantScroll(ctx: StateContext, request: ScrollRequest) {
    const { state } = ctx;
    // Rewind only the unsent projection. Its source may be an issued write awaiting an echo.
    const source = state.scrollingTo?.sourceViewport;
    const prior = state.scrollRequest?.supersededOffsets;
    if (source?.awaitingCommit) {
        cancelScroll(ctx, false, false, 0, source.offset);
        request.supersededOffsets = prior;
    } else if (source) {
        // Keep the bounds of issued writes through the completion frame. An
        // older echo can match the latest target before the other echoes arrive.
        const { scroll } = state;
        request.supersededOffsets = {
            max: prior ? Math.max(prior.max, scroll) : scroll,
            min: prior ? Math.min(prior.min, scroll) : scroll,
            origin: prior?.origin ?? source.offset,
        };
    }
}

export function getScrollRequestTracker(ctx: StateContext): ScrollRequestTracker {
    if (!ctx.scrollRequestTracker) {
        const start = (resolve: () => void, isInternal = false) => {
            const { state } = ctx;
            const previous = state.scrollRequest;
            const request: ScrollRequest = { resolve, waiting: true };
            // A newer explicit target supersedes automatic end-follow intent.
            if (!isInternal) {
                state.pendingStartEdgeSeek = undefined;
                // Release the superseded motion now, but stop it and apply its deferred adjustments
                // only if the replacement dispatches nothing: on Android either one cancels the
                // next animation, so a dispatching replacement commits them when it finishes.
                if (state.scrollingTo?.animated) {
                    request.stopAnimation = true;
                    const sent = IsNative ? state.scrollingTo?.androidMotion?.issued : undefined;
                    cancelScroll(ctx, false, false);
                    if (sent !== undefined) {
                        // Continue animations from the last write, even if Android coalesced its event.
                        if (!state.refScroller.current?.getCurrentScrollOffset) request.motionOrigin = sent;
                        // Delayed steps must not consume an instant replacement's landing.
                        const origin = state.scroll;
                        if (Math.abs(sent - origin) > 1) {
                            request.supersededOffsets = {
                                max: Math.max(origin, sent),
                                min: Math.min(origin, sent),
                                origin,
                            };
                        }
                    }
                } else {
                    // A waiting replacement inherits the last issued Android position and owed stop.
                    if (previous?.stopAnimation) {
                        request.stopAnimation = true;
                        request.motionOrigin = previous.motionOrigin;
                        request.supersededOffsets = previous.supersededOffsets;
                    }
                    if (IsNative) supersedeInstantScroll(ctx, request);
                }
                state.scheduledWork.cancel("appScrollRearm");
                state.pendingEndMeasurements = undefined;
                state.visibleContentAnchor = undefined;
                state.userScrollAnchorReset = undefined;
                interruptMaintainScrollAtEnd(ctx);
            }
            if (state.scrollRequest && state.scrollRequest !== previous) {
                resolve();
                return request;
            }
            const settle = detachScrollRequest(state, previous);
            state.scrollRequest = request;
            set$(ctx, "isScrollActive", true);
            settle?.();
            return request;
        };

        const runNow = (request: ScrollRequest, run: ScrollRequestRun) => {
            const { state } = ctx;
            if (request !== state.scrollRequest || !request.waiting) return;
            request.waiting = false;
            const started = run();
            // Callbacks can finish this request or replace it before dispatch returns.
            if (request !== state.scrollRequest) return;
            if (request.stopAnimation) {
                request.motionOrigin = undefined;
                request.stopAnimation = false;
                if (started !== true) {
                    stopScrollAnimation(ctx);
                    state.scrollAdjustHandler.commitPendingAdjust();
                    if (request !== state.scrollRequest) return;
                }
            }
            if (started === "unreachable" || (!started && state.scrollingTo)) {
                cancelScroll(ctx);
            } else if (!started || !state.scrollingTo) {
                detachScrollRequest(state, request)?.();
                syncScrollActive(ctx);
                rearmEndFollowIfSettled(ctx);
            }
        };

        const tracker: ScrollRequestTracker = {
            runNow,
            runNowIfIdle: (run) => {
                const state = ctx.state;
                // Automatic end maintenance must not supersede an explicit or otherwise active scroll target.
                if (state.scrollRequest || state.scrollingTo) {
                    return Promise.resolve();
                }
                return new Promise<void>((resolve) => {
                    runNow(start(resolve, true), run);
                });
            },
            start,
        };
        ctx.scrollRequestTracker = tracker;
    }

    return ctx.scrollRequestTracker;
}
