import { getCommittedWebEndOffset, getCurrentTargetOffset } from "@/core/getCurrentTargetOffset";
import { Platform } from "@/platform/Platform";
import { getContentSize } from "@/state/getContentSize";
import type { StateContext } from "@/state/state";
import { toNativeHorizontalOffset } from "@/utils/rtl";

export interface DoScrollToParams {
    animated?: boolean;
    horizontal?: boolean;
    /**
     * Internal adjustment re-assert (old-arch Android workaround). It belongs
     * to the in-flight gesture cycle and must not claim momentum ownership.
     */
    isAdjustment?: boolean;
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
export function scheduleAndroidScroll(ctx: StateContext) {
    const { scheduledWork } = ctx.state;
    if (!scheduledWork.has("androidScroll")) return false;
    scheduledWork.frame(() => {
        const target = ctx.state.scrollingTo;
        if (target && !needsAndroidExtent(ctx, getCurrentTargetOffset(ctx, target))) {
            scheduledWork.flush("androidScroll");
        }
    }, "platformScrollCompletion");
    return true;
}

export function getNativeScrollPoint(ctx: StateContext, offset: number, horizontal = ctx.state.props.horizontal) {
    const { state } = ctx;
    const committedMax =
        horizontal && Platform.OS === "web" && state.maintainingScrollAtEnd ? getCommittedWebEndOffset(ctx) : undefined;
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
