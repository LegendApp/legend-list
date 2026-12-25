import { getStartOffsetAdjustment } from "@/core/getStartOffsetAdjustment";
import type { StateContext } from "@/state/state";
import type { InternalState } from "@/types.internal";

export function getRenderScrollOffset(
    ctx: StateContext,
    itemOffset: number,
    totalSize: number,
    startOffset = getStartOffsetAdjustment(ctx),
) {
    const { state } = ctx;
    if (state.props.hasExternalScroll) return itemOffset;
    // Clamp the native end before translating it into item coordinates.
    const end = totalSize - state.scrollLength;
    return itemOffset + startOffset > end ? Math.max(0, end) - startOffset : itemOffset;
}

export function getRenderBufferMultiplier(state: InternalState, scroll: number, drawDistance: number) {
    return (state.props.hasExternalScroll && scroll < 0) ||
        state.scrollBufferDirection === 1 ||
        (state.scrollBufferDirection === undefined && scroll < Math.max(50, drawDistance))
        ? 1.5
        : 0.5;
}

export function getRenderViewportEnd(state: InternalState, scroll: number, scrollStart: number, nativeScroll: number) {
    // Only native bounce preserves a full viewport before the content.
    const overscroll = state.props.hasExternalScroll ? 0 : Math.max(0, -nativeScroll);
    return Math.max(scrollStart, scroll + state.scrollLength + overscroll);
}

export function getBufferedRenderEnd(
    state: InternalState,
    viewportEnd: number,
    scrollStart: number,
    bufferTop: number,
    bufferBottom: number,
    projection = 0,
) {
    const end = viewportEnd + bufferBottom + projection;
    return scrollStart >= 0 && scrollStart - bufferTop + projection < 0 && state.didFullDrawDistancePrewarm
        ? Math.max(end, state.scrollLength + bufferTop + bufferBottom + (state.props.estimatedItemSize ?? 0))
        : end;
}
