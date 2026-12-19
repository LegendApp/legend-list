import type { InternalState } from "@/types.internal";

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
    return sample;
}
