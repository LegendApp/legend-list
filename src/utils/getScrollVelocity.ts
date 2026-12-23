import type { InternalState } from "@/types.internal";

const MAX_SCROLL_VELOCITY_WINDOW_MS = 1000;
const SCROLL_VELOCITY_HALF_LIFE_MS = 200;

export type ScrollSamples = Pick<InternalState, "scrollHistory" | "nativeEventClockOffset">;

type History = ScrollSamples["scrollHistory"];

// Project native timestamps into the clock used for expiry. Keep the last position from each frame.
export function recordNative(history: History, scroll: number, now: number, emitted?: number, clock?: number) {
    let time = now;
    if (emitted !== undefined && Number.isFinite(emitted)) {
        if (clock === undefined || Math.abs(now - (emitted + clock)) > MAX_SCROLL_VELOCITY_WINDOW_MS)
            clock = now - emitted;
        else {
            time = emitted + clock;
            const prev = history.at(-1);
            if (prev && time >= prev.time && time - prev.time < 4) history.pop();
        }
    }
    append(history, scroll, time);
    return clock;
}
export function recordNativeScroll(state: ScrollSamples, scroll: number, currentTime: number, emitted?: number) {
    state.nativeEventClockOffset = recordNative(
        state.scrollHistory,
        scroll,
        currentTime,
        emitted,
        state.nativeEventClockOffset,
    );
}
export function append(history: History, scroll: number, time: number) {
    history.push({ scroll, time });
    if (history.length > 5) history.shift();
}

export function recordScroll({ scrollHistory }: ScrollSamples, scroll: number, time: number) {
    append(scrollHistory, scroll, time);
}

export function velocity(history: History, now: number) {
    const newest = history.at(-1);
    if (!newest || now - newest.time > MAX_SCROLL_VELOCITY_WINDOW_MS) return 0;
    let weighted = 0,
        total = 0,
        direction = 0;
    // Weight only the last run of motion in one direction.
    for (let i = history.length - 1; i > 0; i--) {
        const current = history[i];
        const previous = history[i - 1];
        const delta = current.scroll - previous.scroll;
        if (newest.time - previous.time > MAX_SCROLL_VELOCITY_WINDOW_MS || direction * delta < 0) break;
        if (!delta) continue;
        direction = delta;
        const duration = current.time - previous.time;
        if (duration > 0) {
            const weight = Math.exp((current.time - newest.time) / SCROLL_VELOCITY_HALF_LIFE_MS);
            weighted += (delta / duration) * weight;
            total += weight;
        }
    }
    return total ? weighted / total : 0;
}

export const getScrollVelocity = (state: ScrollSamples, now = Date.now()) => velocity(state.scrollHistory, now);
