import { getScrollRangeEnd } from "@/core/clampScrollOffset";
import { shouldMaintainScrollAtEndOnDataChange } from "@/core/shouldMaintainScrollAtEndOnDataChange";
import { Platform } from "@/platform/Platform";
import { peek$, type StateContext } from "@/state/state";
import type { InternalState, ScrollAdjustmentSource } from "@/types.internal";

export function canFollowEnd(state: InternalState) {
    return (
        state.didFinishInitialScroll &&
        !state.endFollowInterrupted &&
        !state.scrollRequest?.waiting &&
        (!state.scrollingTo || state.scrollingTo.isScrollToEnd)
    );
}

export function getScrollCorrectionMode(ctx: StateContext, dataChanged?: boolean, source?: ScrollAdjustmentSource) {
    const { state } = ctx;
    const follow = state.props.maintainScrollAtEnd;
    if (
        (state.maintainingScrollAtEnd === "pending-animated" || state.maintainingScrollAtEnd === "animated") &&
        peek$(ctx, "isWithinMaintainScrollAtEndThreshold")
    )
        return "defer";

    if (!follow || !canFollowEnd(state) || !peek$(ctx, "isFollowingEnd")) return "anchor";
    // A web animation still owns streaming growth between frames, even outside the threshold.
    if (follow.animated) {
        if (!Platform.isWeb) return "anchor";
        if (state.pendingMaintainScrollAtEnd) return "defer";
    } else if (
        state.isDragging ||
        state.userScrollContentSize !== undefined ||
        state.visibleContentAnchor ||
        state.scrollingTo
    ) {
        return "anchor";
    }
    const followsChange = dataChanged
        ? shouldMaintainScrollAtEndOnDataChange(state)
        : source === "item-size"
          ? follow.onItemLayout
          : source === "layout" && !follow.animated && follow.onLayout;
    if (!followsChange) return "anchor";
    return follow.animated || (!Platform.isWeb && state.scrollPreparation?.holdEnd) ? "defer" : "end";
}

// Native and DOM layout already clamp a shrinking end. Only growth needs a write.
export function getEndCorrection(ctx: StateContext) {
    const { state } = ctx;
    const end = getScrollRangeEnd(ctx);
    if (state.scroll > end) state.scroll = state.scrollPending = end;
    return end - state.scroll;
}
