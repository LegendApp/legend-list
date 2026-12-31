import { getContentInsetTop } from "@/core/clampScrollOffset";
import { getStartOffsetAdjustment } from "@/core/getStartOffsetAdjustment";
import { getDataLength } from "@/core/IndexedData";
import { getLayoutSize } from "@/core/layoutAccessors";
import { getContentInsetEnd } from "@/state/getContentInsetEnd";
import { getContentSize } from "@/state/getContentSize";
import type { StateContext } from "@/state/state";
import type { ScrollTarget } from "@/types.internal";

// Initial positioning, explicit commands and anchor corrections share item alignment.
export function getViewPositionOffset(
    availableSpace: number,
    viewPosition: number,
    viewPositionFallback?: "start" | "end",
) {
    if (availableSpace < 0 && viewPositionFallback) return viewPositionFallback === "start" ? 0 : -availableSpace;
    return -viewPosition * availableSpace;
}

export function calculateOffsetWithOffsetPosition(
    ctx: StateContext,
    offset: number,
    params: Partial<ScrollTarget>,
    index = params.index,
) {
    const { viewOffset = 0, viewPosition, viewPositionFallback } = params;
    offset -= viewOffset;
    // Absolute scroll and MVCP commands are already in native coordinates.
    if (index === undefined) return offset;
    const { state } = ctx;
    const leading = getContentInsetTop(ctx);
    offset += getStartOffsetAdjustment(ctx) - leading;
    if (viewPosition !== undefined) {
        const count = getDataLength(state);
        if (!count) return offset;
        const estimate = state.props.estimatedItemSize ?? 0;
        const layoutSize = index < 0 || index >= count ? undefined : getLayoutSize(ctx, index);
        const size = layoutSize !== undefined ? layoutSize - ctx.scrollAxisGap : estimate;
        const space = state.scrollLength - leading - getContentInsetEnd(ctx) - Math.max(0, size);
        offset += getViewPositionOffset(space, viewPosition, viewPositionFallback);
    }
    if (params.clampToContentContainerMinSize) offset += getContentSize(ctx) - getContentSize(ctx, false);
    return offset;
}
