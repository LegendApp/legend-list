import { getDataLength } from "@/core/IndexedData";
import { syncLayoutStoreState } from "@/core/layoutStoreLifecycle";
import { setTotalSize } from "@/core/setTotalSize";
import type { StateContext } from "@/state/state";

export function updateTotalSize(ctx: StateContext) {
    if (!ctx.state.props.dataSource && !ctx.state.props.data) {
        throw new TypeError("LegendList data is unavailable");
    }
    if (getDataLength(ctx.state) === 0) {
        setTotalSize(ctx, 0);
    } else {
        syncLayoutStoreState(ctx);
    }
}
