import { EDGE_POSITION_EPSILON } from "@/constants";
import { cancelScroll } from "@/core/cancelScroll";
import { checkFinishedScrollFallback, getCurrentTargetOffset } from "@/core/checkFinishedScroll";
import { type DoScrollToParams, getNativeScrollPoint } from "@/core/doScrollParams";
import { finishScrollTo } from "@/core/finishScrollTo";
import { getIssuedOffset } from "@/core/getCurrentTargetOffset";
import { getDataLength } from "@/core/IndexedData";
import { readScrollOffset } from "@/core/observedScroll";
import { WorkKey } from "@/core/ScheduledWork";
import { interruptIfScrolledAway } from "@/core/updateScroll";
import type { StateContext } from "@/state/state";
import type { InternalScrollTarget, LegendListScrollerRef } from "@/types.internal";
import { clampScrollIndex } from "@/utils/clampScrollIndex";
import { getItemSizeAtIndex } from "@/utils/getItemSize";

const SCROLL_END_IDLE_MS = 80;
const SCROLL_END_MAX_MS = 1500;
const SMOOTH_SCROLL_DURATION_MS = 320;
// Reissues allowed when an animated scroll settles short of its target; the last one is instant.
const SCROLL_LANDING_MAX_RETRIES = 3;
// Remaining distances at or below this land with an instant scroll instead of another animation.
const SCROLL_LANDING_SNAP_DISTANCE = 50;

export const getScrollStart: typeof import("./doScrollTo.native").getScrollStart = () => undefined;
export const prepareScroll: typeof import("./doScrollTo.native").prepareScroll = (_ctx, _target, dispatch) =>
    dispatch(false);

export function doScrollTo(ctx: StateContext, params: DoScrollToParams) {
    const { state } = ctx;
    const { scrollingTo: target, scheduledWork } = state;
    const { offset, horizontal = false } = params;
    const animated = !!params.animated;
    scheduledWork.cancel(WorkKey.platformScrollCompletion);
    const scroller = state.refScroller.current;
    if (!scroller?.getScrollableNode()) return;

    scroller.scrollTo({ animated, ...getNativeScrollPoint(ctx, offset, horizontal) });
    if (state.scrollingTo !== target) return;
    if (!animated) state.scroll = offset;
    if (!target) return;

    const readOffset = () => readScrollOffset(state, scroller, horizontal);
    const reachable = (value: number) => Math.max(0, Math.min(value, scroller.getMaxScrollOffset?.() ?? Infinity));
    // An already aligned animation emits no events. Verify it like an instant write.
    const issued = animated ? reachable(offset) : offset;
    const afterWrite = readOffset();
    // A replacement can dispatch before React commits the new scroll extent.
    // The browser clamping our own write is not a user scrolling away.
    if (
        !animated &&
        target.isScrollToEnd &&
        afterWrite < offset - EDGE_POSITION_EPSILON &&
        Math.abs(afterWrite - reachable(offset)) <= EDGE_POSITION_EPSILON
    ) {
        state.lastNativeScroll = afterWrite;
    }
    const smooth = animated && !(Math.abs(afterWrite - issued) <= EDGE_POSITION_EPSILON);

    const verify = (scrollEnd = false) => {
        if (state.scrollingTo !== target) return;
        const current = readOffset();
        if (!smooth && interruptIfScrolledAway(ctx, current, scroller.getMaxScrollOffset?.())) return;
        const resolved = getCurrentTargetOffset(ctx, target);
        if (target.isInitialScroll) {
            if (!smooth && Math.abs(current - resolved) > EDGE_POSITION_EPSILON)
                return checkFinishedScrollFallback(ctx);
        } else {
            // Indexed geometry already includes adjustments deferred until the animation ends.
            const adjust = target.index === undefined ? 0 : state.scrollAdjustHandler.getUnsupersededPendingAdjust();
            const landing = reachable(resolved - adjust);
            const distance = Math.abs(current - landing);
            // An early scrollend can arrive before either the issued or the measured target.
            if (scrollEnd && distance > EDGE_POSITION_EPSILON && Math.abs(current - issued) > EDGE_POSITION_EPSILON)
                return;
            // An instant write without an offset reader is the only confirmation available.
            const landed = smooth
                ? distance <= EDGE_POSITION_EPSILON && Math.abs(issued - landing) <= EDGE_POSITION_EPSILON
                : !(distance > EDGE_POSITION_EPSILON);
            if (!landed) return retryLanding(ctx, target, current, landing, animated ? undefined : afterWrite);
        }
        if (state.pendingStartEdgeSeek && Number.isFinite(current)) state.pendingStartEdgeSeek.observedOffset = current;
        finishScrollTo(ctx);
    };

    if (smooth) listenForScrollEnd(ctx, scroller, verify);
    else scheduledWork.frame(verify, WorkKey.platformScrollCompletion);
}

function retryLanding(
    ctx: StateContext,
    scrollingTo: InternalScrollTarget,
    currentOffset: number,
    landingOffset: number,
    afterInstantWrite: number | undefined,
) {
    const retries = (scrollingTo.landingRetries ?? 0) + 1;
    const madeProgress =
        scrollingTo.landingRetryFrom === undefined ||
        Math.abs(currentOffset - scrollingTo.landingRetryFrom) > EDGE_POSITION_EPSILON;
    // Mandatory snapping can reject even an instant correction to an unchanged offset.
    if (
        afterInstantWrite !== undefined &&
        !madeProgress &&
        Math.abs(afterInstantWrite - landingOffset) > EDGE_POSITION_EPSILON &&
        Math.abs(landingOffset - getIssuedOffset(scrollingTo)) <= EDGE_POSITION_EPSILON
    ) {
        if (ctx.state.scrollRequest?.waiting) finishScrollTo(ctx);
        else cancelScroll(ctx, false);
        return;
    }
    // Bound animated retries; instant corrections still verify the current target next frame.
    const isLastRetry = retries >= SCROLL_LANDING_MAX_RETRIES || !madeProgress;
    const index =
        scrollingTo.index === undefined ? undefined : clampScrollIndex(scrollingTo.index, getDataLength(ctx.state));

    ctx.scrollTo!({
        ...scrollingTo,
        animated:
            !!scrollingTo.animated &&
            !isLastRetry &&
            Math.abs(landingOffset - currentOffset) > SCROLL_LANDING_SNAP_DISTANCE,
        landingRetries: retries,
        landingRetryFrom: currentOffset,
        ...(index !== undefined
            ? {
                  index,
                  itemSize: getItemSizeAtIndex(ctx, index),
                  // The landing already accounts for the current extent, alignment and pending adjustment.
                  offset: landingOffset,
                  precomputedWithViewOffset: true,
              }
            : {}),
    });
}

function listenForScrollEnd(ctx: StateContext, scroller: LegendListScrollerRef, verify: (scrollEnd?: boolean) => void) {
    const node = scroller.getScrollEventTarget?.();
    if (!node) return finishScrollTo(ctx);
    const supportsScrollEnd = "onscrollend" in node;
    const maxTimeout = setTimeout(verify, SCROLL_END_MAX_MS);
    let idleTimeout = supportsScrollEnd ? undefined : setTimeout(verify, SMOOTH_SCROLL_DURATION_MS);
    const onScroll = () => {
        clearTimeout(idleTimeout);
        idleTimeout = setTimeout(verify, SCROLL_END_IDLE_MS);
    };
    const onScrollEnd = () => verify(true);
    node.addEventListener("scroll", onScroll);
    if (supportsScrollEnd) node.addEventListener("scrollend", onScrollEnd);

    ctx.state.scheduledWork.register(WorkKey.platformScrollCompletion, () => {
        node.removeEventListener("scroll", onScroll);
        if (supportsScrollEnd) node.removeEventListener("scrollend", onScrollEnd);
        clearTimeout(idleTimeout);
        clearTimeout(maxTimeout);
    });
}
