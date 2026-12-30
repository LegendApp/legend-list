import { getCommittedWebEndOffset, getCurrentTargetOffset } from "@/core/getCurrentTargetOffset";
import { WorkKey } from "@/core/ScheduledWork";
import { Platform } from "@/platform/Platform";
import { getContentSize } from "@/state/getContentSize";
import type { StateContext } from "@/state/state";
import { toNativeHorizontalOffset } from "@/utils/rtl";

export interface DoScrollToParams {
    animated?: boolean;
    horizontal?: boolean;
    isInitialScroll?: boolean;
    offset: number;
}

// Only the starting viewport is mounted for the jump. The remaining
// distance gives the native animation room to move in the requested direction.
const APPROACH_VIEWPORTS = 3;

export function getScrollStart(ctx: StateContext, offset: number) {
    const { scrollLength, scroll } = ctx.state;
    const delta = offset - scroll;
    if (scrollLength <= 0 || Math.abs(delta) <= (APPROACH_VIEWPORTS + 1) * scrollLength) return;
    if (Platform.OS !== "ios" && Platform.OS !== "android") return;
    return offset - Math.sign(delta) * APPROACH_VIEWPORTS * scrollLength;
}

export function needsAndroidExtent(ctx: StateContext, offset: number) {
    const { androidContentSize, scrollLength, scrollingTo } = ctx.state;
    return (
        androidContentSize !== undefined &&
        !!scrollingTo?.isScrollToEnd &&
        Math.min(offset + scrollLength, getContentSize(ctx)) > androidContentSize + 1
    );
}

// Fabric can report layout before mounting it, and Android executes view commands
// before mount items. Check the current target after that frame's UI work.
export function schedulePreparedScroll(ctx: StateContext) {
    const { scheduledWork } = ctx.state;
    if (!scheduledWork.has(WorkKey.preparedScroll)) return false;
    scheduledWork.frame(() => {
        const target = ctx.state.scrollingTo;
        // A measured row can expose another row at the edge of the jump viewport.
        if (target?.approachOffset !== undefined && ctx.pendingContainerIds !== undefined) return;
        if (!target) return;
        const offset = getCurrentTargetOffset(ctx, target);
        if (needsAndroidExtent(ctx, offset)) return;
        // A late footer or measurement can move the approach outside the mounted window.
        // Keep the existing timeout while the new starting viewport commits.
        if (target.animated && (target.index !== undefined || target.isScrollToEnd)) {
            const start = getScrollStart(ctx, offset);
            if (start !== target.approachOffset) {
                target.approachOffset = start;
                ctx.state.scrollForNextCalculateItemsInView = undefined;
                ctx.state.triggerCalculateItemsInView?.();
                if (ctx.state.scrollingTo === target && ctx.pendingContainerIds === undefined)
                    schedulePreparedScroll(ctx);
                return;
            }
        }
        scheduledWork.flush(WorkKey.preparedScroll);
    }, WorkKey.platformScrollCompletion);
    return true;
}

export function getNativeScrollPoint(ctx: StateContext, offset: number, horizontal = ctx.state.props.horizontal) {
    const { state } = ctx;
    const committedMax =
        horizontal && Platform.isWeb && state.maintainingScrollAtEnd ? getCommittedWebEndOffset(ctx) : undefined;
    return horizontal
        ? {
              x: toNativeHorizontalOffset(
                  state,
                  offset,
                  committedMax !== undefined
                      ? committedMax + state.scrollLength
                      : Math.max(getContentSize(ctx), state.props.contentContainerMinSize ?? 0),
              ),
              y: 0,
          }
        : { x: 0, y: offset };
}
