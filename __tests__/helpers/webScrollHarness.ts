// The sticky layer holds the window while the inner layer offsets the rows.
export function mockListContent(children: unknown[] = []) {
    const node = (firstElementChild: unknown) => ({ firstElementChild, style: {} });
    return node(node(node({ children })));
}

/** Deterministic timers and frames: each 16ms tick runs frames first, then due timers. */
export function installFakeClock() {
    const originals = {
        cancelAnimationFrame: globalThis.cancelAnimationFrame,
        clearTimeout: globalThis.clearTimeout,
        requestAnimationFrame: globalThis.requestAnimationFrame,
        setTimeout: globalThis.setTimeout,
    };
    let now = 0;
    let nextId = 1;
    const timers = new Map<number, { at: number; callback: () => void }>();
    const frames = new Map<number, FrameRequestCallback>();

    globalThis.setTimeout = ((callback: () => void, delay = 0) => {
        const id = nextId++;
        timers.set(id, { at: now + delay, callback });
        return id;
    }) as unknown as typeof setTimeout;
    globalThis.clearTimeout = ((id: number) => {
        timers.delete(id);
    }) as typeof clearTimeout;
    globalThis.requestAnimationFrame = (callback) => {
        const id = nextId++;
        frames.set(id, callback);
        return id;
    };
    globalThis.cancelAnimationFrame = (id) => {
        frames.delete(id);
    };

    const runDueTimers = () => {
        for (;;) {
            let dueId: number | undefined;
            let dueAt = Number.POSITIVE_INFINITY;
            for (const [id, candidate] of timers) {
                if (candidate.at <= now && candidate.at < dueAt) {
                    dueId = id;
                    dueAt = candidate.at;
                }
            }
            if (dueId === undefined) {
                return;
            }
            const timer = timers.get(dueId)!;
            timers.delete(dueId);
            timer.callback();
        }
    };

    const tick = (ms = 16) => {
        now += ms;
        const pendingFrames = [...frames.values()];
        frames.clear();
        for (const frame of pendingFrames) {
            frame(now);
        }
        runDueTimers();
    };

    return {
        advance(ms: number) {
            let remaining = ms;
            while (remaining > 0) {
                const step = Math.min(16, remaining);
                tick(step);
                remaining -= step;
            }
        },
        get now() {
            return now;
        },
        pendingTimerCount: () => timers.size,
        restore() {
            Object.assign(globalThis, originals);
        },
        tick,
    };
}

export function trackScroll<T>(promise: Promise<T>) {
    const tracked: { resolved: boolean; value: T | undefined; rejected: boolean } = {
        rejected: false,
        resolved: false,
        value: undefined,
    };
    promise.then(
        (value) => {
            tracked.resolved = true;
            tracked.value = value;
        },
        () => {
            tracked.rejected = true;
        },
    );
    return tracked;
}

export async function flushMicrotasks() {
    for (let i = 0; i < 5; i++) {
        await Promise.resolve();
    }
}
