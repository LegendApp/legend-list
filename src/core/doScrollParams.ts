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
        if (target && !needsAndroidExtent(ctx, getCurrentTargetOffset(ctx, target))) {
            scheduledWork.flush(WorkKey.preparedScroll);
        }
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
