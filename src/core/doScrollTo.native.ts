import { USER_MOMENTUM_STALL_TIMEOUT_MS } from "@/constants";
import { checkFinishedScroll, checkFinishedScrollFallback } from "@/core/checkFinishedScroll";
import {
    type DoScrollToParams,
    getNativeScrollPoint,
    needsAndroidExtent,
    schedulePreparedScroll,
} from "@/core/doScrollParams";
import { getCurrentTargetOffset } from "@/core/getCurrentTargetOffset";
import { WorkKey } from "@/core/ScheduledWork";
import { notifyStickyHeaderChange } from "@/core/stickyHeaders";
import { Signal } from "@/state/Signal";
import { peek$, type StateContext, set$ } from "@/state/state";
import type { InternalScrollTarget } from "@/types.internal";

export { getScrollStart } from "@/core/doScrollParams";

function captureSource(
    ctx: StateContext,
    start: number,
    end: number,
): NonNullable<InternalScrollTarget["sourceViewport"]> {
    const { idCache, scroll } = ctx.state;
    const keys = new Set<string>();
    for (let i = start; i <= end; i++) keys.add(idCache[i]);
    const stickyIndex = peek$(ctx, "activeStickyIndex");
    if (stickyIndex >= 0) keys.add(idCache[stickyIndex]);
    return { keys, offset: scroll, stickyIndex };
}

export function prepareScroll(
    ctx: StateContext,
    target: InternalScrollTarget & { targetOffset: number },
    dispatch: (prepared: boolean) => void,
) {
    const state = ctx.state;
    const android = state.androidContentSize !== undefined;
    if (
        !android &&
        target.approachOffset === undefined &&
        (target.animated || Math.abs(target.targetOffset - state.scroll) < state.scrollLength)
    ) {
        return dispatch(false);
    }

    const { scroll, scrollLength } = state;
    const startOffset = target.targetOffset;
    const long = target.approachOffset !== undefined;

    // A native command can outrun the destination commit, or the source can
    // paint again before the command arrives. Keep both windows through dispatch.
    const send = (prepared = true) => {
        if (state.scrollingTo !== target || state.scrollRequest?.waiting) return;
        if (prepared) {
            // Sparse measurements can temporarily shrink the range during the jump.
            // Preserve the absolute destination already clamped when the request started.
            if (!target.animated || target.index !== undefined || target.isScrollToEnd)
                target.targetOffset = getCurrentTargetOffset(ctx, target);
            if (
                target.animated &&
                (target.targetOffset !== startOffset || scroll !== state.scroll || scrollLength !== state.scrollLength)
            ) {
                state.scrollForNextCalculateItemsInView = undefined;
                state.triggerCalculateItemsInView?.();
                if (state.scrollingTo !== target) return;
            }
        }
        const { startNoBuffer, endNoBuffer } = state;
        if (target.sourceViewport?.awaitingCommit) return dispatch(prepared);
        const distance = Math.abs(state.scroll - target.targetOffset);
        if (!target.animated && startNoBuffer !== null && endNoBuffer !== null && distance > 1) {
            // Native can echo a superseded write while a newer projection is pending.
            // Keep that observed viewport alongside the last write until Android moves.
            const prior = ctx.state.scrollRequest?.supersededOffsets;
            const source = captureSource(ctx, startNoBuffer, endNoBuffer);
            if (prior) source.origin = { offset: state.lastNativeScroll ?? prior.origin, stickyIndex: -1 };
            source.awaitingCommit = (!android || !!ctx.syncStickyOffset) && distance >= state.scrollLength;
            target.sourceViewport = source;
        }
        dispatch(prepared);
    };
    const waitForExtent = needsAndroidExtent(ctx, target.targetOffset);
    if (!waitForExtent && !long) return send(false);
    state.triggerCalculateItemsInView?.();
    if (state.scrollingTo !== target) return;
    // A custom scroller may omit the size event. Bound the wait like other native commands.
    state.scheduledWork.timeout(send, USER_MOMENTUM_STALL_TIMEOUT_MS, WorkKey.preparedScroll);
    if (!waitForExtent && ctx.pendingContainerIds === undefined) schedulePreparedScroll(ctx);
}

export function doScrollTo(ctx: StateContext, params: DoScrollToParams) {
    const state = ctx.state;
    const { animated, horizontal = state.props.horizontal, isInitialScroll, offset } = params;
    const isAnimated = !!animated;
    const { refScroller, scrollingTo: target } = state;
    const scroller = refScroller.current;

    if (!scroller) {
        // Fabric can measure the last row before attaching the parent scroll
        // ref. Retry once after that commit, while the same request owns it.
        if (isInitialScroll && target) {
            state.scheduledWork.frame(() => {
                if (state.scrollingTo === target && refScroller.current) doScrollTo(ctx, params);
            }, WorkKey.platformScrollCompletion);
        }
        return;
    }

    const point = getNativeScrollPoint(ctx, offset, horizontal);
    const source = !isAnimated ? target?.sourceViewport : undefined;
    state.userScrollContentSize = undefined;
    // The offset comes from the current positions, which already include every queued adjustment.
    state.initialMountAdjusts = undefined;
    // A projected jump still needs the outgoing header at its current offset.
    if (!isAnimated && !source) ctx.syncStickyOffset?.(horizontal ? point.x : point.y);

    if (isAnimated) {
        const start = target?.approachOffset;
        if (start !== undefined && start !== state.scroll) {
            scroller.scrollTo({ animated: false, ...getNativeScrollPoint(ctx, start, horizontal) });
            if (state.scrollingTo !== target) return;
        }
    }
    const sticky = source?.awaitingCommit ? (state.stickyScrollRange?.currentIndex ?? -1) : undefined;
    if (
        source &&
        sticky !== undefined &&
        (state.androidContentSize === undefined || sticky >= 0 || source.stickyIndex >= 0)
    ) {
        // Commit both windows before native movement, including a shared live header.
        const refresh = () => set$(ctx, Signal.stickySettle, (peek$(ctx, Signal.stickySettle) ?? 0) + 1);
        const project = (index: number) => {
            source.jump = {
                dispatch() {
                    this.dispatch = undefined;
                    // The parent can install new headers in the same commit as this projection.
                    if (
                        ctx.syncStickyOffset &&
                        state.stickyScrollRange?.indices !== state.props.stickyHeaderIndicesSet
                    ) {
                        state.triggerCalculateItemsInView?.();
                        if (state.scrollingTo?.sourceViewport?.jump !== this) return;
                    }
                    // Geometry can change while the native read is in flight. Reuse the
                    // same promise and source while preparing the new landing.
                    if (target?.isScrollToEnd && getCurrentTargetOffset(ctx, target) !== offset) {
                        ctx.scrollToEnd!({ animated: false, viewOffset: target.viewOffset });
                        return;
                    }
                    const current = state.stickyScrollRange?.currentIndex ?? -1;
                    if (current !== index && current >= 0) {
                        project(current);
                        return;
                    }
                    source.awaitingCommit = false;
                    scroller.scrollTo({ animated: false, ...point });
                    if (state.scrollingTo === target) checkFinishedScrollFallback(ctx);
                    if (state.scrollingTo?.sourceViewport === source && current !== source.stickyIndex) {
                        set$(ctx, "activeStickyIndex", current);
                        notifyStickyHeaderChange(state, current);
                    }
                },
                index,
                offset,
                restore: () => {
                    source.jump = undefined;
                    refresh();
                },
            };
            refresh();
        };
        project(sticky);
        return;
    }
    if (source) source.awaitingCommit = false;
    scroller.scrollTo({ animated: isAnimated, ...point });
    if (state.scrollingTo !== target) return;
    if (isInitialScroll && state.initialScroll) {
        state.initialScroll.completion ??= {};
        state.initialScroll.completion.nativeDispatch ??= "sent";
    }

    if (isAnimated && Math.abs(state.scroll - offset) <= 1) {
        checkFinishedScroll(ctx);
    }

    if (!isAnimated) {
        state.scroll = offset;
    }
    // Native can accept an animated request without emitting any completion events.
    checkFinishedScrollFallback(ctx);
}
