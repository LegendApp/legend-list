import { EDGE_POSITION_EPSILON } from "@/constants";
import { getContentInsetTop } from "@/core/clampScrollOffset";
import { getContentSize } from "@/state/getContentSize";
import type { StateContext } from "@/state/state";
import { isOutsideThresholdHysteresis } from "@/utils/checkThreshold";

export type ReachedEdge = "end" | "start";

export function getDistanceFromStart(ctx: StateContext, offset = ctx.state.scroll) {
    return offset + getContentInsetTop(ctx);
}

// The seek promise may settle before its first native sample arrives.
export function takeStartEdgeSeekAllowance(ctx: StateContext): ReachedEdge | undefined {
    const { state } = ctx;
    const offset = state.pendingStartEdgeSeek?.observedOffset;
    if (state.scrollingTo) return;
    if (offset === undefined || !(Math.abs(getDistanceFromStart(ctx, offset)) <= EDGE_POSITION_EPSILON)) return;

    state.pendingStartEdgeSeek = undefined;
    if (!state.pendingNativeMVCPAdjust && Math.abs(getDistanceFromStart(ctx)) <= EDGE_POSITION_EPSILON) {
        return "start";
    }
}

export function resetSharedEdgeGateIfOutsideHysteresis(ctx: StateContext, contentSize?: number) {
    const state = ctx.state;
    // Layout changes alone do not mean the reader left a delivered edge.
    if (!state.edgeReachedGate || state.edgeReachedGateScroll === state.scroll) {
        return;
    }
    state.edgeReachedGateScroll = state.scroll;

    contentSize ??= getContentSize(ctx);
    const endDistance = contentSize - state.scroll - state.scrollLength;
    const isContentLess = contentSize < state.scrollLength;
    const startThreshold = state.props.onStartReachedThreshold! * state.scrollLength;
    const endThreshold = state.props.onEndReachedThreshold! * state.scrollLength;
    const isOutsideStart = isOutsideThresholdHysteresis(getDistanceFromStart(ctx), false, startThreshold);
    const isOutsideEnd = isOutsideThresholdHysteresis(endDistance, isContentLess, endThreshold);

    if (isOutsideStart && isOutsideEnd) {
        state.edgeReachedGate = undefined;
    }
}

export function prepareReachedEdgeForNextUserScroll(ctx: StateContext) {
    if (ctx.state.edgeReachedGate) {
        ctx.state.edgeReachedGate = "prepared";
    }
}

export function beginReachedEdgeUserScroll(ctx: StateContext, scrollDelta: number): ReachedEdge | undefined {
    const state = ctx.state;
    const allowedEdge = scrollDelta < 0 ? "start" : "end";
    if (
        state.edgeReachedGate !== "prepared" &&
        state.edgeReachedGate !== (allowedEdge === "start" ? "consumed-end" : "consumed-start")
    ) {
        return undefined;
    }

    const snapshotKey = allowedEdge === "start" ? "startReachedSnapshot" : "endReachedSnapshot";
    const snapshot = state[snapshotKey];
    if (
        snapshot?.didRearmForData &&
        snapshot.data === (state.indexedData.array ?? state.props.dataSource) &&
        snapshot.dataRevision === state.props.dataSource?.getRevision()
    ) {
        // New content was already delivered without waiting for this gesture.
        // Consume that delivery once, then let a later gesture retry unchanged data.
        snapshot.didRearmForData = false;
        state.edgeReachedGate = state.edgeReachedGate === "prepared" ? `consumed-${allowedEdge}` : "closed";
        return undefined;
    }
    state[allowedEdge === "start" ? "isStartReached" : "isEndReached"] = false;
    state[snapshotKey] = undefined;
    // Keep the gesture eligible if its first event is still outside the target window.
    return allowedEdge;
}
