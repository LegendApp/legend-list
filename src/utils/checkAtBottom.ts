import { EDGE_POSITION_EPSILON } from "@/constants";
import { getDataLength } from "@/core/IndexedData";
import { getContentSize } from "@/state/getContentSize";
import { Signal } from "@/state/Signal";
import { peek$, type StateContext, set$ } from "@/state/state";
import { checkThreshold } from "@/utils/checkThreshold";
import { type ReachedEdge, resetSharedEdgeGateIfOutsideHysteresis } from "@/utils/edgeReachedGate";
import { hasActiveInitialScroll } from "@/utils/hasActiveInitialScroll";

export function checkAtBottom(ctx: StateContext, allowedEdge?: ReachedEdge | "both", contentSize?: number) {
    const state = ctx.state;
    if (!state) {
        return;
    }
    const {
        queuedInitialLayout,
        scrollLength,
        scroll,
        maintainingScrollAtEnd,
        props: { maintainScrollAtEndThreshold, onEndReachedThreshold },
    } = state;

    const dataLength = getDataLength(state);
    contentSize ??= getContentSize(ctx);
    const distanceFromEnd = contentSize - scroll - scrollLength;
    // Empty results can leave padding or other content at the end; estimates and alignment runway do not count.
    const allowEmptyDataChange =
        dataLength === 0 &&
        !!state.endReachedSnapshot?.dataLength &&
        contentSize - (peek$(ctx, Signal.alignItemsAtEndPadding) || 0) > state.totalSize;
    resetSharedEdgeGateIfOutsideHysteresis(ctx, contentSize);
    if (dataLength === 0 && scrollLength > 0 && contentSize <= scrollLength && !allowEmptyDataChange) {
        set$(ctx, "isAtEnd", true);
        set$(ctx, "isNearEnd", true);
        set$(ctx, "isWithinMaintainScrollAtEndThreshold", true);
        return;
    }
    if (contentSize > 0 && queuedInitialLayout) {
        const isContentLess = contentSize < scrollLength;
        const isAtEnd = isContentLess || distanceFromEnd <= EDGE_POSITION_EPSILON;
        // Committed measurements can grow the extent before the queued follow scroll runs.
        const deferEndExit =
            !isAtEnd &&
            state.measuringContainersInLayout &&
            (maintainingScrollAtEnd === "pending-instant" || maintainingScrollAtEnd === "pending-animated") &&
            !state.endFollowInterrupted &&
            peek$(ctx, "isAtEnd");
        if (!deferEndExit) set$(ctx, "isAtEnd", isAtEnd);
        set$(ctx, "isNearEnd", isContentLess || distanceFromEnd <= onEndReachedThreshold! * scrollLength);
        set$(
            ctx,
            "isWithinMaintainScrollAtEndThreshold",
            isContentLess ||
                // A zero threshold still includes fractional offsets considered
                // at the end; otherwise following can stop after rounding/layout.
                distanceFromEnd <= Math.max(EDGE_POSITION_EPSILON, maintainScrollAtEndThreshold! * scrollLength) ||
                state.pendingMaintainScrollAtEnd ||
                !!maintainingScrollAtEnd ||
                !!peek$(ctx, "isFollowingEnd"),
        );

        if (!hasActiveInitialScroll(state) && !maintainingScrollAtEnd) {
            checkThreshold(
                ctx,
                "end",
                distanceFromEnd,
                onEndReachedThreshold! * scrollLength,
                allowedEdge,
                contentSize,
                allowEmptyDataChange,
            );
        }
    }
}
