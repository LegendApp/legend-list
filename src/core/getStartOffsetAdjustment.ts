import { Signal } from "@/state/Signal";
import { peek$, type StateContext } from "@/state/state";
import { isHorizontalRTL } from "@/utils/rtl";

export function getStartOffsetAdjustment(ctx: StateContext) {
    const { state } = ctx;
    const stylePaddingStart = state.props.horizontal
        ? (isHorizontalRTL(state) ? state.props.stylePaddingRight : state.props.stylePaddingLeft) || 0
        : peek$(ctx, Signal.stylePaddingTop) || 0;

    return stylePaddingStart + (peek$(ctx, Signal.alignItemsAtEndPadding) || 0) + (peek$(ctx, "headerSize") || 0);
}

export function getItemSpaceOffset(
    ctx: StateContext,
    scrollOffset: number,
    pending = peek$(ctx, Signal.scrollAdjustPending) ?? 0,
    startOffset = getStartOffsetAdjustment(ctx),
) {
    return Math.round(scrollOffset + (pending - startOffset));
}
