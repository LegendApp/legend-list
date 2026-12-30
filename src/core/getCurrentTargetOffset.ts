import { calculateOffsetWithOffsetPosition } from "@/core/calculateOffsetWithOffsetPosition";
import { clampScrollOffset, getEndTargetOffset, getScrollRangeEnd } from "@/core/clampScrollOffset";
import { getDataLength } from "@/core/IndexedData";
import { getLayoutOffset } from "@/core/layoutAccessors";
import { Platform } from "@/platform/Platform";
import type { StateContext } from "@/state/state";
import type { InternalScrollTarget as ActiveScrollTarget, ScrollTarget } from "@/types.internal";
import { clampScrollIndex } from "@/utils/clampScrollIndex";

// Compare progress with the command we issued, even if measurements have moved the row since.
export function getIssuedOffset(target: ActiveScrollTarget) {
    return target.targetOffset ?? target.offset;
}

export function alignScrollTarget(
    ctx: StateContext,
    target: Partial<ScrollTarget>,
    position: number,
    index = target.index,
) {
    return clampScrollOffset(ctx, calculateOffsetWithOffsetPosition(ctx, position, target, index), target);
}

export function isEndAlignedLastItemTarget(ctx: StateContext, scrollingTo: ActiveScrollTarget) {
    return (
        (scrollingTo.isScrollToEnd || scrollingTo.index === getDataLength(ctx.state) - 1) &&
        scrollingTo.viewPosition === 1
    );
}

export function isIndexScrollTarget(ctx: StateContext, scrollingTo: ActiveScrollTarget) {
    return (
        !scrollingTo.isInitialScroll ||
        (ctx.state.initialScroll !== undefined && ctx.state.initialScroll.kind !== "offset")
    );
}

export function getCommittedWebEndOffset(ctx: StateContext) {
    // The adjustment spacer extends browser range for one frame; it is not committed content.
    ctx.clearTemporaryScrollAdjust?.();
    return ctx.state.refScroller.current?.getMaxScrollOffset?.();
}

// Dispatch may already have aligned the request (initial placement and browser retries).
// Subsequent checks follow indexed geometry, while an absolute target keeps its issued offset.
export function getCurrentTargetOffset(ctx: StateContext, target: ActiveScrollTarget, requested?: number) {
    const { index, viewOffset = 0, isInitialScroll, isScrollToEnd } = target;
    if (requested !== undefined && target.precomputedWithViewOffset && !isInitialScroll) return requested;
    if (
        Platform.isWeb &&
        ctx.state.maintainingScrollAtEnd &&
        !isInitialScroll &&
        target.clampToContentContainerMinSize &&
        isEndAlignedLastItemTarget(ctx, target)
    ) {
        // React may have committed a larger extent than the model knows about yet.
        const end = getCommittedWebEndOffset(ctx);
        if (end !== undefined) return requested !== undefined && !isScrollToEnd ? end : Math.max(0, end - viewOffset);
    }
    if (isScrollToEnd) return getEndTargetOffset(ctx, viewOffset);
    if (requested !== undefined) return clampScrollOffset(ctx, requested, target);
    if (target.kind === "end") return getScrollRangeEnd(ctx);

    const follows = isIndexScrollTarget(ctx, target);
    if (index !== undefined && (follows || isEndAlignedLastItemTarget(ctx, target))) {
        const current = clampScrollIndex(index, getDataLength(ctx.state));
        const position = getLayoutOffset(ctx, current);
        if (position !== undefined) return alignScrollTarget(ctx, target, position, current);
    }
    if (Platform.isWeb && follows) return alignScrollTarget(ctx, target, target.offset);
    return clampScrollOffset(ctx, target.targetOffset ?? target.offset - viewOffset, target);
}
