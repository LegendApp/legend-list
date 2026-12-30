import { EDGE_POSITION_EPSILON } from "@/constants";
import { rearmEndFollowIfSettled } from "@/core/finishMaintainScrollAtEnd";
import { getDataLength } from "@/core/IndexedData";
import { getContentSize } from "@/state/getContentSize";
import { peek$, type StateContext } from "@/state/state";
import { checkAtBottom } from "@/utils/checkAtBottom";
import { checkAtTop } from "@/utils/checkAtTop";
import { getDistanceFromStart, type ReachedEdge } from "@/utils/edgeReachedGate";

// Away from both edges with nothing reached, armed or following, the full check would change nothing.
// An interrupted end follow only rearms within the end threshold, so it does not need the full check here.
function isSettledAwayFromEdges(ctx: StateContext, contentSize: number) {
    const { state } = ctx;
    const { props, scrollLength } = state;
    if (
        !state.queuedInitialLayout ||
        getDataLength(state) === 0 ||
        state.edgeReachedGate ||
        state.isEndReached ||
        state.isStartReached ||
        state.endReachedSnapshot ||
        state.startReachedSnapshot ||
        state.maintainingScrollAtEnd ||
        state.pendingMaintainScrollAtEnd ||
        peek$(ctx, "isFollowingEnd") ||
        peek$(ctx, "isAtEnd") ||
        peek$(ctx, "isNearEnd") ||
        peek$(ctx, "isWithinMaintainScrollAtEndThreshold") ||
        peek$(ctx, "isAtStart") ||
        peek$(ctx, "isNearStart")
    ) {
        return false;
    }
    const endThreshold = Math.max(props.onEndReachedThreshold!, props.maintainScrollAtEndThreshold ?? 0);
    return (
        contentSize >= scrollLength &&
        getDistanceFromStart(ctx) > Math.max(EDGE_POSITION_EPSILON, props.onStartReachedThreshold! * scrollLength) &&
        contentSize - state.scroll - scrollLength > Math.max(EDGE_POSITION_EPSILON, endThreshold * scrollLength)
    );
}

export function checkThresholds(ctx: StateContext, allowedEdge?: ReachedEdge) {
    const contentSize = getContentSize(ctx);
    if (isSettledAwayFromEdges(ctx, contentSize)) return;
    // If both edges were eligible, the first callback must not block the second.
    const allowance = ctx.state.edgeReachedGate ? allowedEdge : "both";
    checkAtBottom(ctx, allowance, contentSize);
    checkAtTop(ctx, allowance);
    rearmEndFollowIfSettled(ctx);
}
