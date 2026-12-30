// Named work shares a map with numeric timer handles. Keep its keys distinct.
export enum WorkKey {
    adaptiveRender = "a",
    preparedScroll = "b",
    alignItemsAtEndPaddingFallback = "c",
    appScrollRearm = "d",
    bootstrapMeasuredLayout = "e",
    checkFinishedScrollFallback = "f",
    checkFinishedScrollFrame = "g",
    checkFinishedScrollRetryFrame = "h",
    dataChangeLayout = "i",
    endFollowRearm = "j",
    fullDrawDistancePrewarm = "k",
    clearMVCPScrollIgnore = "l",
    imperativeScrollReady = "m",
    itemSizeFollow = "n",
    layoutStoreEstimateFlush = "o",
    initialScrollFrame = "p",
    initialScrollCompletion = "q",
    initialScrollLayout = "r",
    initialScrollAlignment = "s",
    maintainScrollAtEnd = "t",
    mvcpAutoscrollToStart = "u",
    mvcpRecalculate = "v",
    nativeScrollToStart = "w",
    platformScrollCompletion = "x",
    scrollTargetRetarget = "y",
    stickySettle = "z",
    preservedInitialScroll = "A",
    reachedEdgeSettle = "B",
    renderRangeProjection = "C",
    scrollPreparation = "D",
    fillBuffer = "E",
}

export type ScheduledWorkKey = WorkKey | `viewability:${string}` | `containerMeasurementRetry${number}`;

interface Work {
    callback?: () => void;
    cancel: () => void;
}

export class ScheduledWork {
    private work = new Map<ScheduledWorkKey | ReturnType<typeof setTimeout>, Work>();

    microtask(callback: () => void, key: ScheduledWorkKey) {
        const pendingWork = this.work.get(key);
        if (pendingWork?.callback) {
            pendingWork.callback = callback;
        } else {
            this.cancel(key);
            const work: Work = { callback, cancel: () => {} };
            this.work.set(key, work);
            queueMicrotask(() => {
                if (this.work.get(key) === work) {
                    this.work.delete(key);
                    work.callback?.();
                }
            });
        }
    }

    timeout(callback: () => void, delay: number, key?: ScheduledWorkKey) {
        if (key) {
            this.cancel(key);
        }
        const work: Work = { callback, cancel: () => clearTimeout(handle) };
        const handle = setTimeout(() => {
            const workKey = key ?? handle;
            if (this.work.get(workKey) === work) {
                this.work.delete(workKey);
                callback();
            }
        }, delay);
        this.work.set(key ?? handle, work);
    }

    frame(callback: () => void, key: ScheduledWorkKey) {
        this.cancel(key);
        const work: Work = { callback, cancel: () => cancelAnimationFrame(handle) };
        this.work.set(key, work);
        const handle = requestAnimationFrame(() => {
            if (this.work.get(key) === work) {
                this.work.delete(key);
                callback();
            }
        });
    }

    register(key: ScheduledWorkKey, cancel: () => void) {
        this.cancel(key);
        this.work.set(key, { cancel });
    }

    cancel(key: ScheduledWorkKey) {
        const work = this.work.get(key);
        if (work) {
            this.work.delete(key);
            work.cancel();
        }
    }

    /** Runs pending work now instead of when it was scheduled. */
    flush(key: ScheduledWorkKey) {
        const callback = this.work.get(key)?.callback;
        this.cancel(key);
        callback?.();
    }

    has(key: ScheduledWorkKey) {
        return this.work.has(key);
    }

    dispose() {
        for (const work of this.work.values()) {
            work.cancel();
        }
        this.work.clear();
    }
}
