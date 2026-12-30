import { getContentInsetTop } from "@/core/clampScrollOffset";
import { getDataLength } from "@/core/IndexedData";
import { WorkKey } from "@/core/ScheduledWork";
import { getContentInsetEnd } from "@/state/getContentInsetEnd";
import { Signal } from "@/state/Signal";
import { peek$, type StateContext, set$ } from "@/state/state";

function getRawContentLength(ctx: StateContext) {
    const { state, values } = ctx;
    return (
        (values.get("headerSize") || 0) +
        (values.get("footerSize") || 0) +
        (state.totalSize ?? values.get("totalSize") ?? 0) +
        (state.props.stylePaddingTop || 0) +
        (state.props.stylePaddingBottom || 0)
    );
}

export function getAlignItemsAtEndPadding(ctx: StateContext) {
    const { state } = ctx;
    const shouldPad =
        !!state.props.alignItemsAtEndPaddingEnabled &&
        !state.props.horizontal &&
        getDataLength(state) > 0 &&
        state.scrollLength > 0;

    return shouldPad
        ? Math.max(0, state.scrollLength - getRawContentLength(ctx) - getContentInsetTop(ctx) - getContentInsetEnd(ctx))
        : 0;
}

export function updateContentMetricsState(ctx: StateContext) {
    const { state } = ctx;
    const previousPadding = peek$(ctx, Signal.alignItemsAtEndPadding) || 0;
    const nextPadding = getAlignItemsAtEndPadding(ctx);

    if (previousPadding !== nextPadding) {
        const isAnimatedMaintainActive =
            state.maintainingScrollAtEnd === "pending-animated" || state.maintainingScrollAtEnd === "animated";
        const isMaintainExpected =
            state.didContainersLayout &&
            state.props.maintainScrollAtEnd?.animated &&
            (isAnimatedMaintainActive ||
                (previousPadding > nextPadding && peek$(ctx, "isWithinMaintainScrollAtEndThreshold")));

        if (isMaintainExpected && !isAnimatedMaintainActive && !state.pendingMaintainScrollAtEnd) {
            // Keep the current padding only when a synchronous maintain pass claims it as animation runway.
            state.scheduledWork.microtask(() => {
                if (!state.maintainingScrollAtEnd && !state.pendingMaintainScrollAtEnd) {
                    set$(ctx, Signal.alignItemsAtEndPadding, getAlignItemsAtEndPadding(ctx));
                }
            }, WorkKey.alignItemsAtEndPaddingFallback);
        } else if (!isMaintainExpected) {
            set$(ctx, Signal.alignItemsAtEndPadding, nextPadding);
        }
    }
}
