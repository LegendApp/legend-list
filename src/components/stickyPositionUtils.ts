import { getLayoutOffset, getLayoutSize } from "@/core/layoutAccessors";
import { getStickyHeaderPosition } from "@/core/stickyHeaders";
import type { StateContext } from "@/state/state";

export function getStickyPushLimit(ctx: StateContext, index: number, itemKey: string | undefined) {
    const state = ctx.state;
    if (!itemKey) {
        return undefined;
    }

    const currentSize = getLayoutSize(ctx, index);
    if (!(currentSize && currentSize > 0)) {
        return undefined;
    }

    const stickyIndexInArray = getStickyHeaderPosition(state, index);
    if (stickyIndexInArray === -1) {
        return undefined;
    }

    const nextStickyIndex = state.props.stickyHeaderIndicesArr[stickyIndexInArray + 1];
    if (nextStickyIndex === undefined) {
        return undefined;
    }

    const nextStickyPosition = getLayoutOffset(ctx, nextStickyIndex);
    if (nextStickyPosition === undefined) {
        return undefined;
    }

    return nextStickyPosition - currentSize;
}
