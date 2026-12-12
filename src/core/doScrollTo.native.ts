import { MAX_ANIMATED_SCROLL_VIEWPORTS, USER_MOMENTUM_STALL_TIMEOUT_MS } from "@/constants";
import { IsNewArchitecture } from "@/constants-platform";
import { checkFinishedScroll, checkFinishedScrollFallback } from "@/core/checkFinishedScroll";
import {
    type DoScrollToParams,
    getNativeScrollPoint,
    needsAndroidExtent,
    scheduleAndroidScroll,
} from "@/core/doScrollParams";
import { getCurrentTargetOffset } from "@/core/getCurrentTargetOffset";
import { initialScrollCompletion } from "@/core/initialScrollSession";
import { notifyStickyHeaderChange } from "@/core/stickyHeaders";
import { peek$, type StateContext, set$ } from "@/state/state";
import type { InternalScrollTarget } from "@/types.internal";

// Keep the full path within the normal animation budget. Android can skip thousands
// of rows between events on longer trips, so only animate the last pinned viewport.
export function getScrollStart(ctx: StateContext, offset: number) {
    const { androidContentSize, scroll, scrollingTo, scrollLength } = ctx.state;
    if (androidContentSize !== undefined && scrollingTo?.animated && !scrollingTo.isInitialScroll && scrollLength > 0) {
        const distance = offset - scroll;
        if (Math.abs(distance) > MAX_ANIMATED_SCROLL_VIEWPORTS * scrollLength)
            return offset - Math.sign(distance) * scrollLength;
        if (Math.abs(distance) > scrollLength) return scroll;
    }
}

export function prepareScroll(
    ctx: StateContext,
    target: InternalScrollTarget & { targetOffset: number },
    dispatch: (prepared: boolean) => void,
) {
    const state = ctx.state;
    if (state.androidContentSize === undefined) return dispatch(false);

    // Fabric can paint the optimistic layout before Android moves. Capture the source
    // at dispatch, since a size change can deliver a scroll event while we wait.
    const send = (prepared = true) => {
        if (state.scrollingTo !== target || ctx.scrollRequestTracker?.isWaitingToRun()) return;
        if (prepared) target.targetOffset = getCurrentTargetOffset(ctx, target);
        const { startNoBuffer, endNoBuffer, idCache } = state;
        if (target.sourceViewport?.projectingSticky) return dispatch(prepared);
        const distance = Math.abs(state.scroll - target.targetOffset);
        if (!target.animated && startNoBuffer !== null && endNoBuffer !== null && distance > 1) {
            // Native can echo a superseded write while a newer projection is pending.
            // Keep that observed viewport alongside the last write until Android moves.
            const prior = ctx.scrollRequestTracker?.supersededOffsets;
            const keys = new Set<string>();
            for (let i = startNoBuffer; i <= endNoBuffer; i++) keys.add(idCache[i]);
            const sticky = peek$(ctx, "activeStickyIndex");
            if (sticky >= 0) keys.add(idCache[sticky]);
            target.sourceViewport = {
                keys,
                offset: state.scroll,
                origin: prior && { offset: state.lastNativeScroll ?? prior.origin, stickyIndex: -1 },
                projectingSticky: !!ctx.syncStickyOffset && distance >= state.scrollLength,
                stickyIndex: sticky,
            };
        }
        dispatch(prepared);
    };
    const waitForExtent = needsAndroidExtent(ctx, target.targetOffset);
    const start = getScrollStart(ctx, target.targetOffset);
    if (!waitForExtent && (start === undefined || start === state.scroll)) return send(false);
    state.triggerCalculateItemsInView?.();
    if (state.scrollingTo !== target) return;
    // A custom scroller may omit the size event. Bound the wait like other native commands.
    state.scheduledWork.timeout(send, USER_MOMENTUM_STALL_TIMEOUT_MS, "androidScroll");
    if (!waitForExtent && (ctx.pendingContainerIds === undefined || !IsNewArchitecture)) scheduleAndroidScroll(ctx);
}

export function doScrollTo(ctx: StateContext, params: DoScrollToParams) {
    const state = ctx.state;
    const { animated, horizontal = state.props.horizontal, isInitialScroll, offset } = params;
    const isAnimated = !!animated;
    const { refScroller } = state;
    const scroller = refScroller.current;

    if (!scroller) {
        return;
    }

    const point = getNativeScrollPoint(ctx, offset, horizontal);
    const source = !params.isAdjustment && !isAnimated ? state.scrollingTo?.sourceViewport : undefined;
    if (!params.isAdjustment) {
        // Explicit requests own their momentum; MVCP re-assertions keep the gesture's ownership.
        state.userScrollContentSize = undefined;
        // The offset comes from the current positions, which already include every queued adjustment.
        state.initialMountAdjusts = undefined;
        // Prime cold sticky mounts unless Android is still displaying the source viewport.
        if (!isAnimated && !source) ctx.syncStickyOffset?.(horizontal ? point.x : point.y);
    }

    if (isAnimated && !params.isAdjustment) {
        const start = getScrollStart(ctx, offset);
        if (start !== undefined && start !== state.scroll)
            scroller.scrollTo({ animated: false, ...getNativeScrollPoint(ctx, start, horizontal) });
    }
    const sticky = source?.projectingSticky ? (state.stickyScrollRange?.currentIndex ?? -1) : undefined;
    if (source && sticky !== undefined && (sticky >= 0 || source.stickyIndex >= 0)) {
        // Commit both row windows before Android can move even a shared live header.
        const refresh = () => set$(ctx, "stickySettle", (peek$(ctx, "stickySettle") ?? 0) + 1);
        const project = (index: number) => {
            source.jump = {
                dispatch() {
                    this.dispatch = undefined;
                    // The parent can install new headers in the same commit as this projection.
                    if (state.stickyScrollRange?.indices !== state.props.stickyHeaderIndicesSet) {
                        state.triggerCalculateItemsInView?.();
                        if (state.scrollingTo?.sourceViewport?.jump !== this) return;
                    }
                    // Geometry can change while the native read is in flight. Reuse the
                    // same promise and source while preparing the new landing.
                    const target = state.scrollingTo;
                    if (target?.isScrollToEnd && getCurrentTargetOffset(ctx, target) !== offset) {
                        ctx.scrollToEnd!({ animated: false, viewOffset: target.viewOffset });
                        return;
                    }
                    const current = state.stickyScrollRange?.currentIndex ?? -1;
                    if (current !== index && current >= 0) {
                        project(current);
                        return;
                    }
                    source.projectingSticky = false;
                    scroller.scrollTo({ animated: false, ...point });
                    checkFinishedScrollFallback(ctx);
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
    if (source) source.projectingSticky = false;
    scroller.scrollTo({ animated: isAnimated, ...point });
    if (isInitialScroll) {
        initialScrollCompletion.markInitialScrollNativeDispatch(state);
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
