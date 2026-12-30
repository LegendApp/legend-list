import { createContext } from "react";
import type { ViewStyle } from "react-native";

export const GridCellStyle = /* @__PURE__ */ createContext<ViewStyle | undefined>(undefined);

// Virtualized gaps and partial starting rows need independent positions.
// Keep the original slot ids as React keys, even when the rows move.
export function getGridOrder(indices: number[], columns: number) {
    let first = Infinity;
    let last = -1;
    let count = 0;
    for (const index of indices) {
        if (index === undefined) continue;
        first = Math.min(first, index);
        last = Math.max(last, index);
        count++;
    }
    if (first % columns !== 0 || last - first + 1 !== count) return;
    const order = new Array<number>(indices.length);
    for (let id = 0; id < indices.length; id++) {
        const index = indices[id];
        const slot = index === undefined ? count++ : index - first;
        if (order[slot] !== undefined) return;
        order[slot] = id;
    }
    return order;
}
