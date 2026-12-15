import { addTotalSize } from "@/core/addTotalSize";
import { clearChangedFixedSizes } from "@/core/containerItemMetadata";
import { materializeFixedLayoutStoreRange } from "@/core/fixedLayoutMaterialization";
import { getDataLength } from "@/core/IndexedData";
import type { LayoutStoreSizeEntry } from "@/core/LayoutStore";
import { LayoutStoreRuntime, type RowSpanCacheInput } from "@/core/LayoutStoreRuntime";
import { PrefixLayoutStore } from "@/core/PrefixLayoutStore";
import { RowLayoutStore } from "@/core/RowLayoutStore";
import { getEndCorrection, getScrollCorrectionMode } from "@/core/scrollCorrection";
import { notifyPosition$, peek$, type StateContext } from "@/state/state";
import type { InternalState } from "@/types.internal";
import { getId } from "@/utils/getId";
import { getScrollVelocity } from "@/utils/getScrollVelocity";
import { hasActiveInitialScroll } from "@/utils/hasActiveInitialScroll";
import { hasActiveMVCPAnchorLock } from "@/utils/hasActiveMVCPAnchorLock";
import { getLayoutStorePropEstimatedSize } from "@/utils/layoutMeasurement";
import { requestAdjust } from "@/utils/requestAdjust";
import { updateSnapToOffsets } from "@/utils/updateSnapToOffsets";

const INITIAL_ESTIMATE_FLUSH_THRESHOLD = 1;
const INITIAL_ESTIMATE_FLUSH_MIN_MEASUREMENTS = 2;
const PERIODIC_ESTIMATE_FLUSH_DELAY = 250;
const PERIODIC_ESTIMATE_FLUSH_MAX_VELOCITY = 0.25;
const PERIODIC_ESTIMATE_FLUSH_MIN_NEW_MEASUREMENTS = 4;

export function clearLayoutStoreKnownSizes(ctx: StateContext) {
    ctx.state.layoutStoreRuntime?.store.clearKnownSizes();
    resetLayoutStoreRuntimeState(ctx.state);
}

export function getActiveLayoutStore(ctx: StateContext) {
    return ctx.state.layoutStoreRuntime?.store;
}

// Detach the sparse array so rebuilding the key map cannot overwrite the positions being read.
export function resetLayoutIdentities(state: InternalState) {
    const previous = state.idCache;
    state.idCache = [];
    state.indexByKey.clear();
    resetLayoutStoreRuntimeState(state);
    return previous;
}

export function materializeLayoutStoreRange(ctx: StateContext, startIndex: number, endIndex: number) {
    const state = ctx.state;
    const store = getActiveLayoutStore(ctx);
    if (!store) return;
    const start = Math.max(0, Math.trunc(startIndex));
    const end = Math.min(store.length - 1, Math.trunc(endIndex));
    if (!(start <= end)) return;

    // Materializing identities only needs geometry for subscribed rows.
    for (let index = start; index <= end; index++) {
        const id = state.idCache[index] ?? getId(state, index);
        state.indexByKey.set(id, index);
        if (ctx.positionListeners.has(id)) notifyPosition$(ctx, id, store.getOffset(index));
    }
    return { end, start };
}

function getMaterializeRange(state: InternalState, fallbackStart: number, fallbackEnd: number) {
    const start =
        typeof state.startBuffered === "number" && state.startBuffered >= 0 ? state.startBuffered : fallbackStart;
    const end = typeof state.endBuffered === "number" && state.endBuffered >= start ? state.endBuffered : fallbackEnd;
    return { end, start };
}

function flushLayoutStoreEstimate(
    ctx: StateContext,
    estimatedSize: number,
    anchorIndex: number,
    options?: { notifyTotalSize?: boolean; requireAnchorCorrection?: boolean; adjustAnchor?: boolean },
) {
    const state = ctx.state;
    const store = getActiveLayoutStore(ctx);
    let didFlush = false;

    if (
        store &&
        store.length > 0 &&
        Math.abs(estimatedSize - store.getEstimatedSize()) > INITIAL_ESTIMATE_FLUSH_THRESHOLD
    ) {
        const canCorrectAnchor = state.didContainersLayout && state.props.maintainVisibleContentPosition.size;
        if (!options?.requireAnchorCorrection || anchorIndex === 0 || canCorrectAnchor) {
            const clampedAnchorIndex = Math.min(Math.max(anchorIndex, 0), store.length - 1);
            // A batch that captured MVCP already includes the estimate in its displacement.
            const adjust = canCorrectAnchor && options?.adjustAnchor !== false;
            const oldAnchorTop = adjust ? store.getOffset(clampedAnchorIndex) : 0;
            store.setEstimatedSize(estimatedSize);
            syncLayoutStoreState(ctx, options?.notifyTotalSize);
            if (adjust) {
                const mode = getScrollCorrectionMode(ctx, false, "item-size");
                if (mode !== "animated") {
                    const delta =
                        mode === "end" ? getEndCorrection(ctx) : store.getOffset(clampedAnchorIndex) - oldAnchorTop;
                    requestAdjust(ctx, delta, "item-size");
                }
            }

            const range = getMaterializeRange(state, clampedAnchorIndex, clampedAnchorIndex);
            materializeLayoutStoreRange(ctx, range.start, range.end);
            didFlush = true;
        }
    }

    return didFlush;
}

export function maybeFlushInitialLayoutStoreEstimate(
    ctx: StateContext,
    options?: { notifyTotalSize?: boolean; adjustAnchor?: boolean },
) {
    const state = ctx.state;
    const runtime = ctx.state.layoutStoreRuntime;
    const store = runtime?.store;
    let didFlush = false;
    const startNoBuffer = state.startNoBuffer;
    const endNoBuffer = state.endNoBuffer;

    if (
        store &&
        !runtime.didFlushInitialEstimate &&
        !state.scrollingTo &&
        typeof startNoBuffer === "number" &&
        typeof endNoBuffer === "number" &&
        startNoBuffer >= 0 &&
        endNoBuffer >= startNoBuffer
    ) {
        let totalMeasuredSize = 0;
        let measuredCount = 0;
        let areAllVisibleSizesKnown = true;

        for (let index = startNoBuffer; index <= endNoBuffer; index++) {
            const id = state.idCache[index] ?? getId(state, index);
            const size = state.sizesKnown.get(id);
            if (size === undefined) {
                areAllVisibleSizesKnown = false;
                break;
            }
            if (size > 0 && !state.fixedItemSizeKeys?.has(id)) {
                totalMeasuredSize += size;
                measuredCount++;
            }
        }

        if (areAllVisibleSizesKnown && measuredCount >= INITIAL_ESTIMATE_FLUSH_MIN_MEASUREMENTS) {
            const nextEstimate = totalMeasuredSize / measuredCount;
            runtime.didFlushInitialEstimate = true;
            runtime.pendingEstimateMeasurements = 0;
            didFlush = flushLayoutStoreEstimate(ctx, nextEstimate, startNoBuffer, options);
        }
    }

    return didFlush;
}

function hasEnoughNewMeasurementsForPeriodicFlush(runtime: LayoutStoreRuntime) {
    return runtime.pendingEstimateMeasurements >= PERIODIC_ESTIMATE_FLUSH_MIN_NEW_MEASUREMENTS;
}

function shouldDeferPeriodicEstimateFlush(state: InternalState) {
    const recentScrollAge = state.scrollTime > 0 ? Date.now() - state.scrollTime : Number.POSITIVE_INFINITY;
    return (
        !state.didContainersLayout ||
        hasActiveInitialScroll(state) ||
        !!state.queuedInitialLayout ||
        !!state.scrollingTo ||
        !!state.scrollRequest ||
        !!state.pendingNativeMVCPAdjust ||
        !!state.userScrollAnchorReset?.keys.size ||
        hasActiveMVCPAnchorLock(state) ||
        recentScrollAge < PERIODIC_ESTIMATE_FLUSH_DELAY ||
        Math.abs(getScrollVelocity(state)) > PERIODIC_ESTIMATE_FLUSH_MAX_VELOCITY
    );
}

function getEstimateFlushAnchorIndex(state: InternalState) {
    const dataLength = getDataLength(state);
    let anchorIndex: number | undefined;
    if (typeof state.firstFullyOnScreenIndex === "number" && state.firstFullyOnScreenIndex >= 0) {
        anchorIndex = state.firstFullyOnScreenIndex;
    } else if (typeof state.startNoBuffer === "number" && state.startNoBuffer >= 0) {
        anchorIndex = state.startNoBuffer;
    } else if (typeof state.startBuffered === "number" && state.startBuffered >= 0) {
        anchorIndex = state.startBuffered;
    }

    return anchorIndex !== undefined && dataLength > 0 ? Math.min(anchorIndex, dataLength - 1) : undefined;
}

function flushPeriodicLayoutStoreEstimate(ctx: StateContext) {
    const state = ctx.state;
    const runtime = ctx.state.layoutStoreRuntime;
    let didFlush = false;

    if (runtime && hasEnoughNewMeasurementsForPeriodicFlush(runtime)) {
        if (shouldDeferPeriodicEstimateFlush(state)) {
            schedulePeriodicLayoutStoreEstimateFlush(ctx);
        } else {
            const store = runtime.store;
            // Hidden zero-size items retain exact geometry but do not predict the size of unknown items.
            const measuredAverage = store.getPositiveMeasuredAverageSize();
            const anchorIndex = getEstimateFlushAnchorIndex(state);
            runtime.pendingEstimateMeasurements = 0;

            if (measuredAverage !== undefined && anchorIndex !== undefined) {
                didFlush = flushLayoutStoreEstimate(ctx, measuredAverage, anchorIndex, {
                    requireAnchorCorrection: true,
                });
            }
        }
    }

    return didFlush;
}

export function schedulePeriodicLayoutStoreEstimateFlush(ctx: StateContext) {
    const state = ctx.state;
    const runtime = ctx.state.layoutStoreRuntime;
    let didSchedule = false;

    if (
        runtime &&
        !state.scheduledWork.has("layoutStoreEstimateFlush") &&
        hasEnoughNewMeasurementsForPeriodicFlush(runtime)
    ) {
        state.scheduledWork.timeout(
            () => flushPeriodicLayoutStoreEstimate(ctx),
            PERIODIC_ESTIMATE_FLUSH_DELAY,
            "layoutStoreEstimateFlush",
        );
        didSchedule = true;
    }

    return didSchedule;
}

export function resetLayoutStoreRuntimeState(state: InternalState) {
    state.scheduledWork.cancel("layoutStoreEstimateFlush");
    state.layoutStoreRuntime?.resetTransientState();
}

export function setLayoutStoreMeasuredSize(
    ctx: StateContext,
    index: number | undefined,
    size: number,
    notifyTotalSize = true,
) {
    const runtime = ctx.state.layoutStoreRuntime;
    const store = runtime?.store;
    let didSet = false;
    if (runtime && store?.hasIndex(index)) {
        const previousCount = store.getMeasuredCount();
        const previousSize = store.getSize(index);
        const didChange = store.setMeasuredSize(index, size);
        // Count new or changed measurements, not the net retained count: invalidation
        // and deletion can remove measurements while fresh geometry keeps arriving.
        if (previousSize !== size || store.getMeasuredCount() !== previousCount) {
            runtime.pendingEstimateMeasurements++;
        }
        if (didChange) {
            // Before every row is measured, the next scroll can be the first chance to sync positions.
            ctx.state.scrollForNextCalculateItemsInView = undefined;
            syncLayoutStoreState(ctx, notifyTotalSize);
        } else if (previousSize !== size && ctx.state.scrollForNextCalculateItemsInView) {
            // A cell can change visibility without changing the tallest cell in its row.
            ctx.state.scrollForNextCalculateItemsInView.containsVisibleRange = undefined;
        }
        didSet = true;
    }
    return didSet;
}

export function reconcileLayoutStoreDataChange(ctx: StateContext) {
    const state = ctx.state;
    const runtime = state.layoutStoreRuntime;
    if (!runtime) return false;

    const { previousData, indexedData, idCache, props } = state;
    const { store, didFlushInitialEstimate } = runtime;
    const data = indexedData.array;
    const slots = Object.keys(idCache);
    const previous = !state.didColumnsChange && previousData !== data ? previousData : undefined;
    const fixed = props.getFixedItemSize;
    let changes: number[] | undefined;
    let keysMatch = true;
    if (
        previous &&
        data &&
        (fixed || (didFlushInitialEstimate && props.hasReliableKeyExtractor && store.getMeasuredCount()))
    ) {
        let aligned = true;
        for (const slot of slots) {
            const i = Number(slot);
            if (i >= data.length || previous[i] !== data[i]) {
                aligned = false;
                if (!state.dataChangeKeyExtractorChanged) break;
            } else if (state.dataChangeKeyExtractorChanged && indexedData.getKey(i) !== idCache[i]) {
                keysMatch = false;
                break;
            }
        }
        if (aligned && keysMatch && (!fixed || store.everyKnownIndex((i) => previous[i] === data[i]))) return true;
        // A seek can resolve sizes without materializing keys. For local edits,
        // patch these slots up to the cost of a sparse rebuild.
        if (fixed && keysMatch) {
            const changed: number[] = [];
            if (store.everyKnownIndex((i) => previous[i] === data[i] || changed.push(i) <= slots.length + 1)) {
                changes = changed;
                for (const i of changed) store.invalidateRange(i, 1);
            }
        }
    }
    clearChangedFixedSizes(state, keysMatch ? previous : undefined);
    if (!seedLayoutStore(ctx, slots, !!changes && store.getMeasuredCount() > 0)) return false;
    const start = state.startNoBuffer ?? 0;
    if (changes) for (const i of changes) if (i < start) materializeFixedLayoutStoreRange(ctx, i, i);
    return true;
}

export function syncActiveRowLayoutStoreSpans(ctx: StateContext) {
    const state = ctx.state;
    const runtime = ctx.state.layoutStoreRuntime;
    const store = runtime?.store;
    const { numColumns, overrideItemLayout } = state.props;

    if (runtime && store instanceof RowLayoutStore && overrideItemLayout && numColumns > 1) {
        const data = state.indexedData;
        const extraData = peek$(ctx, "extraData");
        const cacheInput = getRowSpanCacheInput(state, extraData);
        const cachedSpans = runtime.getCachedRowSpans(cacheInput);
        const spanInvalidationIndex = state.dataSourceSpanInvalidationIndex;
        if (!cachedSpans || spanInvalidationIndex !== undefined) {
            const dataLength = data.getLength();
            const layoutConfig = { span: 1 };
            const spans = cachedSpans ?? new Array<number | undefined>(dataLength);
            const startIndex = cachedSpans ? Math.max(0, Math.min(spanInvalidationIndex ?? 0, dataLength)) : 0;

            for (let index = startIndex; index < dataLength; index++) {
                layoutConfig.span = 1;
                const item = data.getItem(index);
                if (item !== undefined) {
                    overrideItemLayout(layoutConfig, item, index, numColumns, extraData);
                }
                spans[index] = layoutConfig.span;
            }

            store.resize(dataLength, spans, numColumns, spanInvalidationIndex);
            runtime.setCachedRowSpans(cacheInput, spans);
            state.dataSourceSpanInvalidationIndex = undefined;
            return true;
        }
    } else {
        runtime?.clearRowSpanCache();
    }

    return false;
}

// A hint can change the unmeasured viewport until the list has learned its own estimate.
export function commitEstimateChange(ctx: StateContext) {
    const runtime = ctx.state.layoutStoreRuntime;
    if (
        runtime &&
        (runtime.didFlushInitialEstimate ||
            (runtime.store.getMeasuredCount() >= INITIAL_ESTIMATE_FLUSH_MIN_MEASUREMENTS &&
                runtime.store.getPositiveMeasuredAverageSize()))
    ) {
        runtime.propEstimatedSize = getLayoutStorePropEstimatedSize(ctx);
    } else if (ctx.state.scrollLength && peek$(ctx, "numContainers")) {
        return true;
    } else {
        syncLayoutStoreStructure(ctx);
        syncLayoutStoreState(ctx);
    }
    return false;
}

export function syncLayoutStoreStructure(ctx: StateContext) {
    const state = ctx.state;
    const estimatedSize = getLayoutStorePropEstimatedSize(ctx);
    const dataLength = getDataLength(state);
    const rows = state.props.numColumns > 1;
    let runtime = state.layoutStoreRuntime;
    if (runtime && runtime.store instanceof RowLayoutStore === rows) {
        if (runtime.store instanceof RowLayoutStore) {
            if (!state.dataSourceMutationApplied || state.didColumnsChange) {
                runtime.store.resize(dataLength, getReusableRowSpans(ctx, runtime), state.props.numColumns);
            }
        } else {
            runtime.store.resize(dataLength);
        }
        if (estimatedSize !== runtime.propEstimatedSize) {
            runtime.store.setEstimatedSize(estimatedSize);
        }
    } else {
        const store = rows
            ? new RowLayoutStore({
                  estimatedSize,
                  length: dataLength,
                  numColumns: state.props.numColumns,
              })
            : new PrefixLayoutStore(dataLength, estimatedSize);
        runtime = new LayoutStoreRuntime(store, estimatedSize);
        state.layoutStoreRuntime = runtime;
        if (state.sizesKnown.size || state.sizes.size) seedLayoutStore(ctx);
    }
    runtime.propEstimatedSize = estimatedSize;

    return state.layoutStoreRuntime?.store;
}

function getRowSpanCacheInput(state: InternalState, extraData: unknown): RowSpanCacheInput {
    const { dataKey, dataVersion, numColumns, overrideItemLayout } = state.props;
    return {
        data: state.indexedData,
        dataKey,
        dataVersion,
        extraData,
        numColumns,
        overrideItemLayout,
    };
}

function getReusableRowSpans(ctx: StateContext, runtime: LayoutStoreRuntime) {
    const state = ctx.state;
    const { numColumns, overrideItemLayout } = state.props;
    let spans: Array<number | undefined> | undefined;

    if (overrideItemLayout && numColumns > 1) {
        spans = runtime.getCachedRowSpans(getRowSpanCacheInput(state, peek$(ctx, "extraData")));
    } else {
        runtime.clearRowSpanCache();
    }

    return spans;
}

export function rebuildLayoutStoreExact(ctx: StateContext) {
    const state = ctx.state;
    const previousStore = state.layoutStoreRuntime?.store;
    const store = syncLayoutStoreStructure(ctx);
    if (store && store === previousStore) seedLayoutStore(ctx);
    return state.layoutStoreRuntime?.store;
}

export function syncLayoutStoreState(ctx: StateContext, notifyTotalSize = true) {
    const store = getActiveLayoutStore(ctx);
    if (!store) return false;
    addTotalSize(ctx, null, store.getTotalSize(), notifyTotalSize);
    if (ctx.state.props.snapToIndices) updateSnapToOffsets(ctx);
    if (ctx.positionListeners.size) {
        for (const key of ctx.positionListeners.keys()) {
            const index = ctx.state.indexByKey.get(key);
            if (store.hasIndex(index)) notifyPosition$(ctx, key, store.getOffset(index));
        }
    }
    return true;
}

// When neither the old position nor a prepend shift matches, look for the retained keys
// anywhere in the incoming array. Only changed items need fresh keys.
function locateRetainedKeys(state: InternalState, ids: string[], slots: string[], previous?: readonly unknown[]) {
    const { indexedData } = state;
    const data = state.props.data;
    const retained = new Map<string, number>();
    for (const slot of slots) {
        const i = Number(slot);
        retained.set(ids[i], previous && i < data.length && previous[i] === data[i] ? i : -1);
    }
    for (let i = 0; i < data.length; i++) {
        if (previous && i < previous.length && previous[i] === data[i]) continue;
        const key = indexedData.getKey(i);
        const prior = retained.get(key);
        if (prior === undefined) continue;
        if (prior >= 0) return;
        retained.set(key, i);
    }
    return retained;
}

function seedLayoutStore(ctx: StateContext, slots?: string[], patch = false) {
    const { state } = ctx;
    const runtime = state.layoutStoreRuntime!;
    const didFlush = runtime.didFlushInitialEstimate;
    const previousIds = slots && resetLayoutIdentities(state);
    const { previousData, props, sizes, sizesKnown, indexByKey, idCache, pendingDataComparison } = state;
    slots ??= sizesKnown.size || sizes.size ? Object.keys(idCache) : [];
    const length = getDataLength(state);
    const { data } = props;
    // Both references already show the new rows after an in-place versioned edit.
    const previous = previousData !== data && !state.dataChangeKeyExtractorChanged ? previousData : undefined;
    const compared =
        pendingDataComparison?.previousData === previous && pendingDataComparison?.nextData === data
            ? pendingDataComparison?.byIndex
            : undefined;
    const delta = previousData ? length - previousData.length : 0;
    const entries: LayoutStoreSizeEntry[] = [];
    let retained: Map<string, number> | undefined;
    let total = 0;
    let count = 0;
    for (const slot of slots) {
        const index = Number(slot);
        if (!Number.isInteger(index) || index < 0) continue;
        const old = previousIds?.[index];
        let target = index;
        let key: string | undefined;
        if (index < length) {
            key =
                previous && old !== undefined && (previous[index] === data[index] || compared?.[index] !== undefined)
                    ? old
                    : getId(state, index);
        } else if (!props.hasReliableKeyExtractor) continue;

        if (previousIds && old !== undefined && key !== old && previousData) {
            const shifted = index + delta;
            if (delta && shifted >= 0 && shifted < length && (idCache[shifted] ?? getId(state, shifted)) === old) {
                target = shifted;
                key = old;
            } else {
                retained ??= locateRetainedKeys(state, previousIds, slots, previous);
                if (!retained) return false;
                const moved = retained.get(old)!;
                if (moved >= 0) {
                    target = moved;
                    key = old;
                } else if (delta) continue;
            }
        }
        if (key === undefined) continue;
        if (previousIds) {
            idCache[target] = key;
            const current = indexByKey.get(key);
            if (current === target) continue;
            if (current !== undefined) return false;
            indexByKey.set(key, target);
        }
        if (patch && target === index && old === key && previousData?.[index] === data[index]) continue;
        const measured = sizesKnown.size ? sizesKnown.get(key) : undefined;
        const size = measured ?? (sizes.size ? sizes.get(key) : undefined);
        if (size === undefined) continue;
        if (patch) {
            if (measured !== undefined) runtime.store.setMeasuredSize(target, size);
            else runtime.store.setCachedSize(target, size);
            continue;
        }
        entries.push({ index: target, size, type: measured === undefined ? "cached" : "measured" });
        if (measured !== undefined && measured > 0) {
            total += measured;
            count++;
        }
    }
    // Retained rows already contributed to a settled estimate.
    if (patch) {
        runtime.didFlushInitialEstimate = didFlush;
        return true;
    }
    const { store } = runtime;
    const fixed = previousIds && previous && !state.didColumnsChange && props.getFixedItemSize;
    const settled = didFlush && (entries.length > 0 || !!fixed);
    let estimate = settled
        ? undefined
        : count >= INITIAL_ESTIMATE_FLUSH_MIN_MEASUREMENTS
          ? total / count
          : fixed
            ? undefined
            : getLayoutStorePropEstimatedSize(ctx);
    // If a broad edit replaces a measured prefix, use its actual row average
    // instead of estimating the entire prefix from the newly mounted window.
    const start = state.startNoBuffer;
    if (previousIds) runtime.didFlushInitialEstimate = settled;
    if (
        fixed &&
        start != null &&
        start > slots.length &&
        start < length &&
        (store.findFirstUnmeasuredIndex() ?? length) >= start
    ) {
        const rows = store instanceof RowLayoutStore ? store.getRowIndex(start) : start;
        const size = store.getOffset(start);
        if (rows && size > 0) {
            estimate = size / rows;
            runtime.didFlushInitialEstimate = true;
        }
    }
    store.replaceKnownSizeEntries(entries, estimate);
    return true;
}
