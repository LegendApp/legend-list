import { updateContentMetricsState } from "@/core/updateContentMetricsState";
import { type StateContext, set$ } from "@/state/state";

export function setTotalSize(ctx: StateContext, totalSize: number, notifyTotalSize = true) {
    const state = ctx.state;
    const prevTotalSize = state.totalSize;
    // Publishing the layout total supersedes any temporary padding compensation.
    if (state.timeoutSetPaddingTop) {
        clearTimeout(state.timeoutSetPaddingTop);
        state.timeoutSetPaddingTop = undefined;
    }

    if (prevTotalSize !== totalSize) {
        state.totalSize = totalSize;
        if (notifyTotalSize) {
            set$(ctx, "totalSize", totalSize);
        }
        updateContentMetricsState(ctx);
    } else if (notifyTotalSize && ctx.values.get("totalSize") !== totalSize) {
        set$(ctx, "totalSize", totalSize);
    }
}
