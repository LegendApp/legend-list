import type { InternalState } from "@/types.internal";

export function getRenderScrollOffset(state: InternalState, itemOffset: number, totalSize: number) {
    return !state.props.hasExternalScroll && itemOffset + state.scrollLength > totalSize
        ? Math.max(0, totalSize - state.scrollLength)
        : itemOffset;
}

export function getRenderBufferMultiplier(state: InternalState, scroll: number, drawDistance: number) {
    return state.scrollBufferDirection === 1 ||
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
    bufferedStart: number,
    bufferTop: number,
    bufferBottom: number,
    projection = 0,
) {
    const end = viewportEnd + bufferBottom + projection;
    return bufferedStart < 0 && state.didFullDrawDistancePrewarm
        ? Math.max(end, state.scrollLength + bufferTop + bufferBottom + (state.props.estimatedItemSize ?? 0))
        : end;
}
