import { getDataLength } from "@/core/IndexedData";
import { WorkKey } from "@/core/ScheduledWork";
import { getContentSize } from "@/state/getContentSize";
import type { StateContext } from "@/state/state";
import type { ThresholdSnapshot } from "@/types.internal";
import type { ReachedEdge } from "@/utils/edgeReachedGate";

const HYSTERESIS_MULTIPLIER = 1.3;

export function isOutsideThresholdHysteresis(distance: number, atThreshold: boolean, threshold: number) {
    const absDistance = Math.abs(distance);
    return (
        (!atThreshold && threshold > 0 && absDistance >= threshold * HYSTERESIS_MULTIPLIER) ||
        (!atThreshold && threshold <= 0 && absDistance > 0)
    );
}

// Mark string keys so esbuild renames dynamic and direct snapshot accesses together.
export function thresholdSnapshotKey(edge: ReachedEdge) {
    return edge === "start" ? /* @__KEY__ */ "startReachedSnapshot" : /* @__KEY__ */ "endReachedSnapshot";
}

export function checkThreshold(
    ctx: StateContext,
    edge: ReachedEdge,
    distance: number,
    threshold: number,
    allowedEdge?: ReachedEdge | "both",
    endContentSize?: number,
    allowEmptyDataChange = false,
) {
    const { state } = ctx;
    const { props, scroll } = state;
    const start = edge === "start";
    const snapshotKey = thresholdSnapshotKey(edge);
    const reachedKey = start ? "isStartReached" : "isEndReached";
    const snapshot = state[snapshotKey];
    const short = endContentSize !== undefined && endContentSize < state.scrollLength;
    const within = short || (threshold > 0 && Math.abs(distance) <= threshold);
    const dataLength = snapshot || within ? getDataLength(state) : 0;
    const didScroll = snapshot && snapshot.scroll !== scroll;
    if (didScroll) snapshot.scroll = scroll;
    if (!within || (!dataLength && !allowEmptyDataChange)) {
        if (snapshot && (!dataLength || (didScroll && isOutsideThresholdHysteresis(distance, short, threshold)))) {
            state[snapshotKey] = undefined;
        }
        state[reachedKey] = false;
        return;
    }

    const reached = state[reachedKey];
    if (reached == null) state[reachedKey] = false;
    if (
        start
            ? !props.onStartReached || state.pendingStartEdgeSeek || state.scrollRequest?.waiting
            : !props.onEndReached
    ) {
        return;
    }

    // A replaced array or revision only counts when the rendered extent changes.
    const { dataSource } = props;
    const data = state.indexedData.array ?? dataSource;
    const blocked = reached || (state.edgeReachedGate && allowedEdge !== "both" && allowedEdge !== edge);
    let changed = false;
    let contentSize = endContentSize;
    let dataRevision: number | undefined;
    if (snapshot && !snapshot.isRequestPending) {
        changed = snapshot.dataLength !== dataLength;
        if (!changed && (dataSource || snapshot.data !== data)) {
            contentSize ??= getContentSize(ctx);
            if (contentSize !== snapshot.contentSize) {
                dataRevision = dataSource?.getRevision();
                changed = snapshot.data !== data || snapshot.dataRevision !== dataRevision;
            }
        }
    }
    if (blocked && !changed) return;

    // Publish before user code. A callback can synchronously leave this edge or deliver new rows.
    const next: ThresholdSnapshot = {
        contentSize: contentSize ?? getContentSize(ctx),
        data,
        dataLength,
        dataRevision: dataRevision ?? dataSource?.getRevision(),
        didRearmForData: changed,
        scroll,
    };
    state.edgeReachedGate = "closed";
    state.edgeReachedGateScroll = scroll;
    state[reachedKey] = true;
    state[snapshotKey] = next;
    dispatchReachedEdge(ctx, edge, distance, next);
}

function dispatchReachedEdge(ctx: StateContext, edge: ReachedEdge, distance: number, snapshot: ThresholdSnapshot) {
    snapshot.isRequestPending = true;
    let result: PromiseLike<unknown> | void;
    try {
        const { props } = ctx.state;
        result = (
            edge === "start"
                ? props.onStartReached!({ distanceFromStart: distance })
                : props.onEndReached!({ distanceFromEnd: distance })
        ) as PromiseLike<unknown> | void;
    } catch (error) {
        snapshot.isRequestPending = false;
        throw error;
    }
    if (typeof result?.then === "function") {
        const settle = () => {
            snapshot.isRequestPending = false;
            // Recheck once the request's rows commit, so a page that stays inside the threshold keeps paging.
            if (!ctx.state.isUnmounted) {
                ctx.state.scheduledWork.frame(() => ctx.state.reprocessCurrentScroll?.(), WorkKey.reachedEdgeSettle);
            }
        };
        result.then(settle, settle);
    } else {
        snapshot.isRequestPending = false;
    }
}
