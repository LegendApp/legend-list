import type { StateContext } from "@/state/state";
import { checkThresholds } from "@/utils/checkThresholds";
import { takeStartEdgeSeekAllowance } from "@/utils/edgeReachedGate";

export function recalculateSettledScroll(ctx: StateContext) {
    const state = ctx.state;
    if (state.props?.data || state.props?.dataSource) {
        state.triggerCalculateItemsInView?.({ forceFullItemPositions: true });
    }

    checkThresholds(ctx, takeStartEdgeSeekAllowance(ctx));
}
