import { addTotalSize } from "@/core/addTotalSize";
import type { StateContext } from "@/state/state";

export function setSize(ctx: StateContext, itemKey: string, size: number, notifyTotalSize = true) {
    const state = ctx.state;
    const { sizes } = state;
    const previousSize = sizes.get(itemKey);
    const diff = previousSize !== undefined ? size - previousSize : size;

    // Save to rendered sizes before notifying listeners, which may re-enter setSize for this key
    sizes.set(itemKey, size);

    if (diff !== 0) {
        state.positionsAreCurrent = false;
        addTotalSize(ctx, itemKey, diff, notifyTotalSize);
    }
}
