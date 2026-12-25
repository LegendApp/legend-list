import type { InternalState, NativeRenderWindow } from "@/types.internal";
import { hasActiveInitialScroll } from "@/utils/hasActiveInitialScroll";

export function readNativeOffset(state: InternalState) {
    const read = state.readOffsetRef?.current;
    if (!read || state.scrollingTo || state.pendingNativeMVCPAdjust || hasActiveInitialScroll(state)) return;
    const offset = read(state.dataChangeEpoch, state.scrollLength);
    if (offset != null && Number.isFinite(offset)) return offset;
}

// A delayed refill must keep the viewport that is actually on screen. A render
// request can shrink as we approach it, without publishing a synthetic scroll.
export function currentNativeWindow(state: InternalState, window: NativeRenderWindow | undefined, distance: number) {
    const offset = readNativeOffset(state);
    if (offset === undefined || Math.abs(offset - (window?.offset ?? state.scroll)) <= 1) return window;
    if (!window) return { after: distance, before: distance, offset, speed: 0 };
    const delta = offset - window.offset;
    return {
        after: Math.max(0, window.after - Math.max(0, delta)),
        before: Math.max(0, window.before + Math.min(0, delta)),
        offset,
        speed: window.speed,
    };
}

// The native position is valid until an observed scroll or a change of coordinate space.
export function getNativeMeasurement(state: InternalState) {
    const sample = state.nativeMeasurement;
    if (
        sample &&
        (sample.generation !== state.dataChangeEpoch ||
            Math.abs(sample.viewport - state.scrollLength) >= 1 ||
            state.scrollingTo ||
            state.pendingNativeMVCPAdjust)
    ) {
        state.nativeMeasurement = undefined;
        return;
    }
    if (sample) sample.offset = readNativeOffset(state) ?? sample.offset;
    return sample;
}
