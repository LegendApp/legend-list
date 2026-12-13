import { IsNative } from "@/constants-platform";
import { settlePendingImperativeScroll, syncScrollActive } from "@/core/cancelImperativeScroll";
import { cancelScroll, stopScrollAnimation } from "@/core/cancelScroll";
import { interruptMaintainScrollAtEnd, rearmEndFollowIfSettled } from "@/core/finishMaintainScrollAtEnd";
import { type StateContext, set$ } from "@/state/state";
import type { ScrollResolve } from "@/types.internal";

export type ScrollRequestRun = () => boolean | "unreachable";

export interface ScrollRequestTracker {
    /** Returns whether a superseded animation was still owed a native stop. */
    cancel(): boolean;
    motionOrigin?: number;
    supersededOffsets?: { min: number; max: number; origin: number };
    isCurrent(token: number): boolean;
    isWaitingToRun(): boolean;
    runNow(token: number, resolve: ScrollResolve, run: ScrollRequestRun): void;
    runNowIfIdle(run: ScrollRequestRun): Promise<void>;
    start(resolve: ScrollResolve): number;
}

function supersedeInstantScroll(ctx: StateContext, tracker: ScrollRequestTracker) {
    const { state } = ctx;
    // Rewind only the unsent projection. Its source may be an issued write awaiting an echo.
    const source = state.scrollingTo?.sourceViewport;
    const prior = tracker.supersededOffsets;
    if (source?.awaitingCommit) {
        cancelScroll(ctx, false, false, 0, source.offset);
        tracker.supersededOffsets = prior;
    } else if (source) {
        // Keep the bounds of issued writes through the completion frame. An
        // older echo can match the latest target before the other echoes arrive.
        const { scroll } = state;
        tracker.supersededOffsets = {
            max: prior ? Math.max(prior.max, scroll) : scroll,
            min: prior ? Math.min(prior.min, scroll) : scroll,
            origin: prior?.origin ?? source.offset,
        };
    }
}

export function getScrollRequestTracker(ctx: StateContext): ScrollRequestTracker {
    if (!ctx.scrollRequestTracker) {
        let currentToken = 0;
        let waitingToken: number | undefined;
        let stopToken: number | undefined;

        const start = (resolve: ScrollResolve, isInternal = false) => {
            const state = ctx.state;
            const supersedesAnimation = !isInternal && !!state.scrollingTo?.animated;
            if (IsNative && !state.scrollingTo) tracker.supersededOffsets = undefined;
            // A newer explicit target supersedes automatic end-follow intent.
            if (!isInternal) {
                state.pendingStartEdgeSeek = undefined;
                // Release the superseded motion now, but stop it and apply its deferred adjustments
                // only if the replacement dispatches nothing: on Android either one cancels the
                // next animation, so a dispatching replacement commits them when it finishes.
                if (supersedesAnimation) {
                    const sent = IsNative ? state.scrollingTo?.androidMotion?.issued : undefined;
                    cancelScroll(ctx, false, false);
                    if (sent !== undefined) {
                        // Continue animations from the last write, even if Android coalesced its event.
                        if (!state.refScroller.current?.getCurrentScrollOffset) tracker.motionOrigin = sent;
                        // Delayed steps must not consume an instant replacement's landing.
                        const origin = state.scroll;
                        if (Math.abs(sent - origin) > 1) {
                            tracker.supersededOffsets = {
                                max: Math.max(origin, sent),
                                min: Math.min(origin, sent),
                                origin,
                            };
                        }
                    }
                } else if (IsNative) supersedeInstantScroll(ctx, tracker);
                state.scheduledWork.cancel("appScrollRearm");
                state.pendingEndMeasurements = undefined;
                state.visibleContentAnchor = undefined;
                state.userScrollAnchorReset = undefined;
                interruptMaintainScrollAtEnd(ctx);
            }
            state.scheduledWork.cancel("imperativeScrollReady");
            const token = ++currentToken;
            // A replacement still waiting to run carries its pending stop to the next request.
            stopToken = supersedesAnimation || stopToken !== undefined ? token : undefined;

            settlePendingImperativeScroll(state);
            state.pendingScrollResolve = resolve;
            waitingToken = token;
            set$(ctx, "isScrollActive", true);

            return token;
        };

        const runNow = (token: number, resolve: ScrollResolve, run: ScrollRequestRun) => {
            const state = ctx.state;
            if (token !== currentToken) {
                return;
            }

            waitingToken = undefined;
            const didStartScroll = run();
            if (stopToken === token) {
                if (IsNative) tracker.motionOrigin = undefined;
                stopToken = undefined;
                if (didStartScroll !== true) {
                    stopScrollAnimation(ctx);
                    state.scrollAdjustHandler.commitPendingAdjust();
                }
            }
            if (didStartScroll === "unreachable" || (!didStartScroll && state.scrollingTo)) {
                // A visible-region request can finish without replacing the previous instant target.
                cancelScroll(ctx);
                return;
            }
            if (!didStartScroll || !state.scrollingTo) {
                if (state.pendingScrollResolve === resolve) {
                    state.pendingScrollResolve = undefined;
                }
                syncScrollActive(ctx);
                rearmEndFollowIfSettled(ctx);
                resolve();
            }
        };

        const tracker: ScrollRequestTracker = {
            cancel: () => {
                if (IsNative) {
                    tracker.motionOrigin = undefined;
                    tracker.supersededOffsets = undefined;
                }
                const owedStop = stopToken !== undefined;
                currentToken++;
                waitingToken = undefined;
                stopToken = undefined;
                return owedStop;
            },
            isCurrent: (token) => token === currentToken,
            isWaitingToRun: () => waitingToken === currentToken && !!ctx.state.pendingScrollResolve,
            runNow,
            runNowIfIdle: (run) => {
                const state = ctx.state;
                // Automatic end maintenance must not supersede an explicit or otherwise active scroll target.
                if (state.pendingScrollResolve || state.scrollingTo) {
                    return Promise.resolve();
                }
                return new Promise<void>((resolve) => {
                    const token = start(resolve, true);
                    runNow(token, resolve, run);
                });
            },
            start,
        };
        ctx.scrollRequestTracker = tracker;
    }

    return ctx.scrollRequestTracker;
}
