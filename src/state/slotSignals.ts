import { Signal } from "./Signal";

// Only the slot number is shared across lists. Bound the cache even when
// a list deliberately keeps thousands of rows mounted.
/* @__NO_SIDE_EFFECTS__ */
function slotSignalName<T extends string>(prefix: T) {
    const names: `${T}${number}`[] = [];
    return (slot: number): `${T}${number}` => {
        if (slot >= 512) return `${prefix}${slot}`;
        names[slot] ??= `${prefix}${slot}`;
        return names[slot];
    };
}

export const key = slotSignalName("containerItemKey");
export const data = slotSignalName(Signal.slotData);
export const index = slotSignalName(Signal.slotIndex);
export const position = slotSignalName("containerPosition");
export const column = slotSignalName(Signal.slotColumn);
export const span = slotSignalName(Signal.slotSpan);
export const layoutReady = slotSignalName("containerLayoutReady");
export const dataVersion = slotSignalName(Signal.slotDataVersion);
