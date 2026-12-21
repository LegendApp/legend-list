import type { InternalState } from "@/types.internal";

export const MAX_SCROLL_VELOCITY_WINDOW_MS = 1000;
const SCROLL_VELOCITY_HALF_LIFE_MS = 200;

export type ScrollSamples = Pick<InternalState, "scrollHistory" | "nativeEventClockOffset">;

export function recordNativeScroll(state: ScrollSamples, scroll: number, currentTime: number, emitted?: number) {
    const { scrollHistory } = state;
    // Events queued behind a JS stall can arrive in the same millisecond. Map their native
    // timestamps to the clock used for velocity expiry, recalibrating after a clock reset.
    let time = currentTime;
    if (emitted !== undefined && Number.isFinite(emitted)) {
        const offset = state.nativeEventClockOffset;
        if (offset === undefined || Math.abs(currentTime - (emitted + offset)) > MAX_SCROLL_VELOCITY_WINDOW_MS) {
            state.nativeEventClockOffset = currentTime - emitted;
        } else {
            time = emitted + offset;
            // Fabric can report layout and motion a fraction of a millisecond apart.
            // Use the last position in that frame instead of dividing by the tiny interval.
            const previous = scrollHistory[scrollHistory.length - 1];
            if (previous && time >= previous.time && time - previous.time < 4) scrollHistory.pop();
        }
    }
    return recordScroll(state, scroll, time);
}

export function recordScroll({ scrollHistory }: ScrollSamples, scroll: number, time: number) {
    scrollHistory.push({ scroll, time });
    if (scrollHistory.length > 5) scrollHistory.shift();
    return time;
}

export const getScrollVelocity = (state: ScrollSamples, now = Date.now()) => {
    const { scrollHistory } = state;
    const newestIndex = scrollHistory.length - 1;
    const newest = scrollHistory[newestIndex];
    if (!newest || now - newest.time > MAX_SCROLL_VELOCITY_WINDOW_MS) return 0;

    let direction = 0;
    let weightedVelocity = 0;
    let totalWeight = 0;

    // Walk backwards over recent same-direction segments. Newer segments carry
    // more weight, but older samples still contribute when JS scroll events are delayed.
    for (let i = newestIndex; i > 0; i--) {
        const current = scrollHistory[i];
        const previous = scrollHistory[i - 1];
        const scrollDiff = current.scroll - previous.scroll;
        const timeDiff = current.time - previous.time;
        if (newest.time - previous.time > MAX_SCROLL_VELOCITY_WINDOW_MS || direction * scrollDiff < 0) break;
        if (scrollDiff === 0) continue;
        direction = scrollDiff;
        if (timeDiff <= 0) continue;

        const age = newest.time - current.time;
        const weight = Math.exp(-age / SCROLL_VELOCITY_HALF_LIFE_MS);
        weightedVelocity += (scrollDiff / timeDiff) * weight;
        totalWeight += weight;
    }

    return totalWeight > 0 ? weightedVelocity / totalWeight : 0;
};
