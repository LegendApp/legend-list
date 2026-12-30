import { EDGE_POSITION_EPSILON } from "@/constants";
import { type StateContext, set$ } from "@/state/state";
import { checkThreshold, isOutsideThresholdHysteresis } from "@/utils/checkThreshold";
import {
    getDistanceFromStart,
    type ReachedEdge,
    resetSharedEdgeGateIfOutsideHysteresis,
} from "@/utils/edgeReachedGate";
import { hasActiveInitialScroll } from "@/utils/hasActiveInitialScroll";

export function checkAtTop(ctx: StateContext, allowedEdge?: ReachedEdge | "both") {
    const state = ctx?.state;
    if (!state) {
        return;
    }
    const {
        props: { onStartReachedThreshold },
        scrollLength,
    } = state;

    const threshold = onStartReachedThreshold! * scrollLength;
    const distanceFromStart = getDistanceFromStart(ctx);
    resetSharedEdgeGateIfOutsideHysteresis(ctx);

    set$(ctx, "isAtStart", distanceFromStart <= EDGE_POSITION_EPSILON);
    set$(ctx, "isNearStart", distanceFromStart <= threshold);

    // An in-flight seek can leave a delivered start. Only the landing may deliver another one.
    if (
        state.queuedInitialLayout &&
        !hasActiveInitialScroll(state) &&
        (!state.scrollingTo ||
            (state.startReachedSnapshot && isOutsideThresholdHysteresis(distanceFromStart, false, threshold)))
    ) {
        checkThreshold(ctx, "start", distanceFromStart, threshold, allowedEdge);
    }
}
