import { getDataItem } from "@/core/IndexedData";
import type { LayoutStore } from "@/core/LayoutStore";
import { getLayoutOffsetForStore } from "@/core/layoutAccessors";
import type { InternalState } from "@/types.internal";

export function haveStickyHeadersChanged(state: InternalState) {
    const headers = state.props.stickyHeaderIndicesSet;
    return state.stickyScrollRange?.indices !== (headers?.size ? headers : undefined);
}

export function notifyStickyHeaderChange(state: InternalState, index: number) {
    const { onStickyHeaderChange } = state.props;
    if (index >= 0 && onStickyHeaderChange) {
        const item = getDataItem(state, index, state.containerItemKeys.get(state.idCache[index]));
        if (item !== undefined) onStickyHeaderChange({ index, item });
    }
}

function lastAtOrBefore(indices: number[], value: number, layout?: LayoutStore) {
    let low = 0;
    let high = indices.length;
    while (low < high) {
        const mid = (low + high) >>> 1;
        const index = indices[mid];
        const position = layout ? getLayoutOffsetForStore(layout, index) : index;
        if (position !== undefined && position <= value) low = mid + 1;
        else high = mid;
    }
    return low - 1;
}

export function getStickyHeaderPosition(state: InternalState, index: number) {
    const indices = state.props.stickyHeaderIndicesArr;
    if (!state.stickyScrollRange?.sorted || state.stickyScrollRange.indices !== state.props.stickyHeaderIndicesSet) {
        return indices.indexOf(index);
    }
    const position = lastAtOrBefore(indices, index);
    return indices[position] === index ? position : -1;
}

export function findCurrentStickyIndex(
    layout: LayoutStore | undefined,
    indices: number[],
    scroll: number,
    sorted: boolean,
    previous?: number,
) {
    if (!layout) return -1;
    if (sorted) {
        // Recheck live offsets. Measuring a row above the header can move either boundary.
        if (
            previous !== undefined &&
            (previous === -1 || (getLayoutOffsetForStore(layout, indices[previous]) ?? Infinity) <= scroll) &&
            (getLayoutOffsetForStore(layout, indices[previous + 1]) ?? Infinity) > scroll
        )
            return previous;
        return lastAtOrBefore(indices, scroll, layout);
    }

    // Unsorted headers retain the caller's priority order.
    for (let i = indices.length - 1; i >= 0; i--) {
        const index = indices[i];
        const top = getLayoutOffsetForStore(layout, index);
        if (top !== undefined && scroll >= top) return i;
    }
    return -1;
}
