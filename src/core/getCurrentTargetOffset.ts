import { calculateOffsetWithOffsetPosition } from "@/core/calculateOffsetWithOffsetPosition";
import { clampScrollOffset, getEndTargetOffset, getScrollRangeEnd } from "@/core/clampScrollOffset";
import { getDataLength } from "@/core/IndexedData";
import { getLayoutOffset } from "@/core/layoutAccessors";
import { Platform } from "@/platform/Platform";
import type { StateContext } from "@/state/state";
import { clampScrollIndex } from "@/utils/clampScrollIndex";

type ActiveScrollTarget = NonNullable<StateContext["state"]["scrollingTo"]>;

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
        Platform.OS === "web" &&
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
    if (requested === undefined) {
        if (target.kind === "end") return getScrollRangeEnd(ctx);
        const follows = isIndexScrollTarget(ctx, target);
        const current = index === undefined ? undefined : clampScrollIndex(index, getDataLength(ctx.state));
        const position = current === undefined ? undefined : getLayoutOffset(ctx, current);
        if (position !== undefined && (follows || isEndAlignedLastItemTarget(ctx, target))) {
            requested = calculateOffsetWithOffsetPosition(ctx, position, target, current);
        } else if (Platform.OS === "web" && follows) {
            requested = calculateOffsetWithOffsetPosition(ctx, target.offset, target);
        } else {
            requested = target.targetOffset ?? target.offset - viewOffset;
        }
    }
    return clampScrollOffset(ctx, requested, target);
}
