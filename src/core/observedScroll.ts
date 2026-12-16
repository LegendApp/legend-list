import type { ScrollAdjustHandler } from "@/core/ScrollAdjustHandler";
import { Platform } from "@/platform/Platform";
import type { StateContext } from "@/state/state";
import type { LegendListScrollerRef } from "@/types.internal";
import { peekLogicalHorizontalOffset } from "@/utils/rtl";

// The DOM reports raw RTL offsets. Keep an absent reading distinct from the last scroll event.
export function readScrollOffset(state: StateContext["state"], scroller: LegendListScrollerRef, horizontal: boolean) {
    const observed = scroller.getCurrentScrollOffset?.() ?? Number.NaN;
    if (!Number.isFinite(observed) || (!Platform.isWeb && observed === state.scrollingTo?.rejectedNativeOffset))
        return Number.NaN;
    return horizontal ? peekLogicalHorizontalOffset(state, observed, scroller.getMaxScrollOffset?.()) : observed;
}

export function getObservedScrollOffset(ctx: StateContext, fallbackOffset = ctx.state.scroll) {
    const { state } = ctx;
    const scroller = state.refScroller.current;
    if (scroller) {
        const observed = readScrollOffset(state, scroller, !!state.props.horizontal);
        if (Number.isFinite(observed)) return observed;
    }
    return state.lastNativeScroll ?? fallbackOffset;
}

export function getWebAdjustRemainder(handler: ScrollAdjustHandler, observed: number) {
    return handler.webAdjustment?.observed === observed ? handler.webAdjustment.expected - observed : 0;
}

export function recordWebAdjust(handler: ScrollAdjustHandler, expected: number, observed: number) {
    // A browser clamp consumes rejected distance; only subpixel rounding
    // remains credit for the next relative correction.
    handler.webAdjustment = { expected: Math.abs(expected - observed) < 1 ? expected : observed, observed };
}
