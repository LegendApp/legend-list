import { calculateItemsInView, schedulePendingDataChangeLayout } from "@/core/calculateItemsInView";
import { resolveContainerItemMetadata } from "@/core/containerItemMetadata";
import { doMaintainScrollAtEnd } from "@/core/doMaintainScrollAtEnd";
import { findIndexForKey, getDataItem, getDataKey, getDataLength } from "@/core/IndexedData";
import { schedulePreservedEndAnchorCorrection } from "@/core/initialScrollAnchor";
import {
    getActiveLayoutStore,
    maybeFlushInitialLayoutStoreEstimate,
    schedulePeriodicLayoutStoreEstimateFlush,
    setLayoutStoreMeasuredSize,
} from "@/core/layoutStoreLifecycle";
import { prepareMVCP } from "@/core/mvcp";
import { setSize } from "@/core/setSize";
import { maybeUpdateAnchoredEndSpace } from "@/core/updateAnchoredEndSpace";
import { Platform } from "@/platform/Platform";
import { peek$, type StateContext, set$ } from "@/state/state";
import { checkAllSizesKnown } from "@/utils/checkAllSizesKnown";
import { checkThresholds } from "@/utils/checkThresholds";
import { getItemSize, type ResolvedItemSize } from "@/utils/getItemSize";
import { roundSize } from "@/utils/helpers";
import { isNativeLayoutNoise, normalizeLayoutSize } from "@/utils/layoutMeasurement";

export function runOrScheduleMVCPRecalculate(ctx: StateContext, isFollowingEnd?: boolean) {
    // Runs the MVCP recalculation pass after item-size changes.
    // On web, an active anchor lock coalesces recalculations to one RAF to reduce oscillating adjustments.
    // End following scrolls to the already published total, so its positions cannot wait for that RAF.
    const state = ctx.state;

    if (state.userScrollAnchorReset !== undefined) {
        calculateItemsInView(ctx);
        if (state.userScrollAnchorReset?.keys.size === 0) {
            state.userScrollAnchorReset = undefined;
        }
    } else if (Platform.OS === "web" && state.mvcpAnchorLock && !isFollowingEnd) {
        if (!state.scheduledWork.has("mvcpRecalculate")) {
            state.scheduledWork.frame(
                () => calculateItemsInView(ctx, { doMVCP: true, mvcpAdjustmentSource: "item-size" }),
                "mvcpRecalculate",
            );
        }
    } else {
        if (Platform.OS === "web") state.scheduledWork.cancel("mvcpRecalculate");
        calculateItemsInView(ctx, { doMVCP: true, mvcpAdjustmentSource: "item-size" });
    }
}

function updateOtherAxisSizeIfNeeded(
    ctx: StateContext,
    sizeObj: { width: number; height: number },
    horizontal: boolean,
) {
    const state = ctx.state;
    if (state.needsOtherAxisSize) {
        const otherAxisSize = horizontal ? sizeObj.height : sizeObj.width;
        const currentOtherAxisSize = peek$(ctx, "otherAxisSize");
        if (!currentOtherAxisSize || otherAxisSize > currentOtherAxisSize) {
            set$(ctx, "otherAxisSize", otherAxisSize);
        }
    }
}

export interface ItemSizeMeasurement {
    containerId?: number;
    generation?: number;
    itemKey: string;
    size: { width: number; height: number };
}

let activeItemSizeBatches: Map<StateContext, ItemSizeMeasurement[]> | undefined;

// Collects synchronous measurements and flushes one position update per list at the outer boundary.
export function batchItemSizeUpdates(runUpdates: () => void) {
    const isOuterBatch = activeItemSizeBatches === undefined;
    activeItemSizeBatches ??= new Map();

    try {
        runUpdates();
    } finally {
        if (isOuterBatch) {
            const batches = activeItemSizeBatches;
            activeItemSizeBatches = undefined;
            for (const [ctx, measurements] of batches) {
                updateItemSizesBatch(ctx, measurements);
            }
        }
    }
}

interface ItemSizeUpdateResult {
    applyMVCPAdjustment?: () => void;
    didChange?: boolean;
    didMeasureUserScrollAnchorResetItem?: boolean;
    needsRecalculate?: boolean;
    shouldMaintainScrollAtEnd?: boolean;
}

function mergeItemSizeUpdateResult(result: ItemSizeUpdateResult, next: ItemSizeUpdateResult) {
    result.applyMVCPAdjustment ??= next.applyMVCPAdjustment;
    result.didChange ||= next.didChange;
    result.didMeasureUserScrollAnchorResetItem ||= next.didMeasureUserScrollAnchorResetItem;
    result.needsRecalculate ||= next.needsRecalculate;
    result.shouldMaintainScrollAtEnd ||= next.shouldMaintainScrollAtEnd;
}

function flushItemSizeUpdates(ctx: StateContext, result: ItemSizeUpdateResult) {
    const state = ctx.state;
    // The parent's data-change layout pass consumes these sizes and preserves the
    // old positions for MVCP. A child measurement must not overwrite them first.
    if (state.didDataChange && !state.isFirst && state.layoutDataChangeEpoch !== state.dataChangeEpoch) {
        schedulePendingDataChangeLayout(ctx);
        if (result.shouldMaintainScrollAtEnd) {
            state.scheduledWork.microtask(
                () => doMaintainScrollAtEnd(ctx, { immediate: true }),
                "dataChangeItemSizeFollow",
            );
        }
        return;
    }
    if (result.shouldMaintainScrollAtEnd && Platform.OS === "web") {
        queueMicrotask(() => doMaintainScrollAtEnd(ctx, { immediate: true }));
    }
    if (result.didChange) {
        result.applyMVCPAdjustment?.();
    }
    if (result.needsRecalculate) {
        if (result.didChange) {
            // Keep the saved end target through MVCP and ScrollAdjust's temporary padding.
            schedulePreservedEndAnchorCorrection(ctx);
        }
        state.scrollForNextCalculateItemsInView = undefined;
        runOrScheduleMVCPRecalculate(
            ctx,
            result.shouldMaintainScrollAtEnd &&
                (peek$(ctx, "isFollowingEnd") || peek$(ctx, "isWithinMaintainScrollAtEndThreshold")),
        );
    } else if (result.didMeasureUserScrollAnchorResetItem && state.userScrollAnchorReset?.keys.size === 0) {
        state.userScrollAnchorReset = undefined;
    }
    if (result.didChange) {
        maybeUpdateAnchoredEndSpace(ctx);
        checkThresholds(ctx);
    }
    if (result.shouldMaintainScrollAtEnd && Platform.OS !== "web") {
        doMaintainScrollAtEnd(ctx, { immediate: true });
    }
    // A first measurement equal to its estimate still advances estimate sampling.
    // Geometry and recalculation above remain synchronous with this layout pass.
    schedulePeriodicLayoutStoreEstimateFlush(ctx);
}

export function updateItemSizes(ctx: StateContext, measurement: ItemSizeMeasurement) {
    if (activeItemSizeBatches) {
        const measurements = activeItemSizeBatches.get(ctx);
        if (measurements) {
            measurements.push(measurement);
        } else {
            activeItemSizeBatches.set(ctx, [measurement]);
        }
    } else {
        updateItemSizesBatch(ctx, [measurement]);
    }
}

export function isContainerItemCurrent(ctx: StateContext, containerId: number, itemKey: string) {
    if (peek$(ctx, `containerItemKey${containerId}`) !== itemKey) return false;
    const state = ctx.state;
    const index = state.indexByKey.get(itemKey);
    if (
        index !== undefined &&
        index < getDataLength(state) &&
        (state.idCache[index] ?? getDataKey(state, index)) === itemKey &&
        (!state.didDataChange || getDataKey(state, index) === itemKey)
    )
        return true;

    // The parent refreshes the index map after child layout effects. Remeasure the
    // committed slot afterward, including when recycling has changed its assignment.
    state.scheduledWork.microtask(
        () => ctx.containerLayoutTriggers.get(containerId)?.(),
        `containerMeasurementRetry${containerId}`,
    );
    return false;
}

// Applies every measurement from one committed layout pass before recalculating positions once.
export function updateItemSizesBatch(ctx: StateContext, measurements: ItemSizeMeasurement[]) {
    const state = ctx.state;
    const result: ItemSizeUpdateResult = {};
    const previousTotalSize = state.totalSize;

    try {
        for (const measurement of measurements) {
            const { height, width } = measurement.size;
            // Fabric's measure() can report NaN for a container with no layout yet. A NaN size would make
            // totalSize NaN, which never equals itself and re-renders forever; onLayout reports it later.
            if (measurement.containerId !== undefined && (!Number.isFinite(height) || !Number.isFinite(width)))
                continue;
            // Recheck ownership after collection: recycling or invalidation can happen during a batch.
            // Explicit imperative sizes have no container id and bypass the assignment check.
            const ownsMeasuredItem =
                measurement.containerId === undefined ||
                (isContainerItemCurrent(ctx, measurement.containerId, measurement.itemKey) &&
                    (measurement.generation === undefined ||
                        (state.containerItemGenerations[measurement.containerId] ?? 0) === measurement.generation));
            if (ownsMeasuredItem) {
                let index = state.indexByKey.get(measurement.itemKey);
                if (index === undefined && measurement.containerId === undefined) {
                    index = findIndexForKey(state, measurement.itemKey);
                    if (index !== undefined) {
                        state.indexByKey.set(measurement.itemKey, index);
                        state.idCache[index] = measurement.itemKey;
                    }
                }
                const itemData = index === undefined ? undefined : getDataItem(state, index);
                const metadata =
                    measurement.containerId !== undefined && index !== undefined && itemData !== undefined
                        ? resolveContainerItemMetadata(state, measurement.containerId, index, itemData)
                        : undefined;
                const nextResult = applyItemSize(ctx, measurement.itemKey, measurement.size, metadata);
                mergeItemSizeUpdateResult(result, nextResult);
            }
        }
        // The batch anchor already covers changes to both measurements and the estimate.
        if (
            maybeFlushInitialLayoutStoreEstimate(ctx, {
                adjustAnchor: !result.applyMVCPAdjustment,
                notifyTotalSize: false,
            })
        ) {
            result.didChange = true;
            result.needsRecalculate = true;
        }
    } finally {
        // Keep the internal total current while measuring, but publish only the batch result.
        // Publish before scroll recalculation, including when an item callback interrupts the batch.
        // An unchanged total can include old-architecture pending shrink or temporary padding;
        // leave those published sizes alone.
        // Read web end-follow geometry before the total-size notification can commit.
        if (result.shouldMaintainScrollAtEnd && Platform.OS === "web") {
            doMaintainScrollAtEnd(ctx, { prepareOnly: true });
        }
        if (state.totalSize !== previousTotalSize) {
            set$(ctx, "totalSize", state.totalSize);
        }
    }

    flushItemSizeUpdates(ctx, result);
}

function applyItemSize(
    ctx: StateContext,
    itemKey: string,
    sizeObj: { width: number; height: number },
    resolvedMeasurementItem?: ResolvedItemSize,
) {
    const state = ctx.state;
    const wasPendingEndMeasurement = !!state.pendingEndMeasurements?.delete(itemKey);
    const userScrollAnchorReset = state.userScrollAnchorReset;
    const didMeasureUserScrollAnchorResetItem = !!userScrollAnchorReset?.keys.delete(itemKey);
    const {
        didContainersLayout,
        sizesKnown,
        props: { getFixedItemSize, getItemType, horizontal, onItemSizeChanged, maintainScrollAtEnd },
    } = state;
    if (!state.props.dataSource && !state.props.data) return { didMeasureUserScrollAnchorResetItem };

    const index = state.indexByKey.get(itemKey)!;
    const itemData = index === undefined ? undefined : getDataItem(state, index);
    // Unloaded placeholders still contribute measured geometry, but cannot be
    // passed to callbacks whose contract requires a loaded item.
    if (getFixedItemSize && itemData !== undefined) {
        if (!resolvedMeasurementItem?.didResolveFixedItemSize) {
            const type = resolvedMeasurementItem?.itemType ?? (getItemType ? (getItemType(itemData, index) ?? "") : "");
            resolvedMeasurementItem = {
                didResolveFixedItemSize: true,
                fixedItemSize: getFixedItemSize(itemData, index, type),
                itemType: type,
            };
        }
        const size = resolvedMeasurementItem.fixedItemSize;
        if (size !== undefined && size === sizesKnown.get(itemKey)) {
            updateOtherAxisSizeIfNeeded(ctx, sizeObj, horizontal);
            return { didMeasureUserScrollAnchorResetItem };
        }
    }

    // Need to calculate if haven't all laid out yet
    let needsRecalculate = !didContainersLayout;

    const prevSizeKnown = state.sizesKnown.get(itemKey);
    const didMeasurePendingEnd = prevSizeKnown === undefined && !!state.pendingMaintainScrollAtEnd;

    // Measurements must use the item-size path: generic adjustments suppress
    // native scroll events and can swallow the next offset in a scrollbar drag.
    const applyMVCPAdjustment = state.props.maintainVisibleContentPosition.size
        ? prepareMVCP(ctx, false, "item-size")
        : undefined;
    const diff = updateOneItemSize(ctx, itemKey, sizeObj, resolvedMeasurementItem, false);

    const size = sizesKnown.get(itemKey);
    if (diff !== 0 && size !== undefined) {
        // Check if item is in view
        const { startBuffered, endBuffered } = state;
        needsRecalculate ||= index >= startBuffered && index <= endBuffered;
        needsRecalculate ||= state.containerItemKeys.has(itemKey);

        // Call onItemSizeChanged callback
        onItemSizeChanged?.({
            index,
            itemData: getDataItem(state, index),
            itemKey,
            previous: size - diff,
            size,
        });
    }
    updateOtherAxisSizeIfNeeded(ctx, sizeObj, horizontal);

    if (didContainersLayout || checkAllSizesKnown(state, state.startBuffered, state.endBuffered)) {
        const canMaintainScrollAtEnd =
            ((diff !== 0 && prevSizeKnown !== size) || didMeasurePendingEnd) &&
            (!!maintainScrollAtEnd?.onItemLayout || wasPendingEndMeasurement || !!state.pendingMaintainScrollAtEnd);
        return {
            applyMVCPAdjustment: diff !== 0 ? applyMVCPAdjustment : undefined,
            didChange: diff !== 0,
            didMeasureUserScrollAnchorResetItem,
            needsRecalculate,
            shouldMaintainScrollAtEnd: canMaintainScrollAtEnd,
        };
    }

    return {
        applyMVCPAdjustment: diff !== 0 ? applyMVCPAdjustment : undefined,
        didChange: diff !== 0,
        didMeasureUserScrollAnchorResetItem,
    };
}

export function updateOneItemSize(
    ctx: StateContext,
    itemKey: string,
    sizeObj: { width: number; height: number },
    resolvedMeasurementItem?: ResolvedItemSize,
    notifyTotalSize = true,
) {
    const state = ctx.state;
    const {
        indexByKey,
        sizesKnown,
        averageSizes,
        props: { horizontal, getItemType, getFixedItemSize },
    } = state;
    if (!state.props.dataSource && !state.props.data) return 0;

    const index = indexByKey.get(itemKey);
    const layoutStore = getActiveLayoutStore(ctx);
    if (layoutStore && !layoutStore.hasIndex(index)) {
        return 0;
    }

    const itemIndex = index as number;
    const itemData = getDataItem(state, itemIndex);
    let itemType = resolvedMeasurementItem?.itemType;
    let fixedItemSize = resolvedMeasurementItem?.fixedItemSize;
    if (itemData !== undefined && getFixedItemSize && !resolvedMeasurementItem?.didResolveFixedItemSize) {
        itemType = getItemType ? (getItemType(itemData, itemIndex) ?? "") : "";
        fixedItemSize = getFixedItemSize(itemData, itemIndex, itemType);
    }
    const resolvedItemSize =
        resolvedMeasurementItem?.didResolveFixedItemSize || itemType !== undefined || fixedItemSize !== undefined
            ? {
                  didResolveFixedItemSize: resolvedMeasurementItem?.didResolveFixedItemSize,
                  fixedItemSize,
                  itemType,
              }
            : undefined;
    const prevSize =
        layoutStore && index !== undefined
            ? layoutStore.getSize(index)
            : getItemSize(ctx, itemKey, itemIndex, itemData, notifyTotalSize, resolvedItemSize);
    const rawSize = normalizeLayoutSize(horizontal ? sizeObj.width : sizeObj.height);
    if (fixedItemSize === undefined) {
        state.fixedItemSizeKeys?.delete(itemKey);
    } else {
        state.fixedItemSizeKeys ??= new Set();
        state.fixedItemSizeKeys.add(itemKey);
    }
    const prevSizeKnown = sizesKnown.get(itemKey);
    // A newly pinned Android slot may be measured before its fixed layout has a cached key.
    const referenceSize =
        prevSizeKnown ??
        (Platform.OS === "android" && fixedItemSize !== undefined ? fixedItemSize + ctx.scrollAxisGap : undefined);
    const isKnownNativeNoise =
        Platform.OS !== "web" && referenceSize !== undefined && isNativeLayoutNoise(rawSize - referenceSize);
    if (isKnownNativeNoise && prevSize === prevSizeKnown) {
        setLayoutStoreMeasuredSize(ctx, index, prevSizeKnown, notifyTotalSize);
        return 0;
    }

    // On web, prefer whole-pixel sizes to avoid cumulative subpixel gaps/overlaps with transforms
    const size = isKnownNativeNoise ? referenceSize : Platform.OS === "web" ? Math.round(rawSize) : roundSize(rawSize);
    sizesKnown.set(itemKey, size);

    // Update averages per item type
    // Don't update averages if size is 0, because it likely is rendering conditionally
    // and that shouldn't affect averages.
    if (fixedItemSize === undefined && size > 0) {
        itemType ??= itemData !== undefined && getItemType ? (getItemType(itemData, itemIndex) ?? "") : "";
        let averages = averageSizes[itemType];
        if (!averages) {
            averages = averageSizes[itemType] = { avg: 0, num: 0 };
        }

        // If averages were just reset then the number might be 0
        if (averages.num === 0) {
            averages.avg = size;
            averages.num++;
        }
        // TODO: It's possible there might be an issue with items toggling to/from 0 as it might skip
        // this first block if previous size was 0. But I think it's won't cause any real problems so it's fine.
        else if (prevSizeKnown !== undefined && prevSizeKnown > 0) {
            // Add the diff / num
            averages.avg += (size - prevSizeKnown) / averages.num;
        } else {
            // Add size to total and divide by new num
            averages.avg = (averages.avg * averages.num + size) / (averages.num + 1);
            averages.num++;
        }
    }

    const didSizeChange = !prevSize || Math.abs(prevSize - size) > 0.1;
    const didSetPrefixLayoutStoreSize = setLayoutStoreMeasuredSize(ctx, index, size, notifyTotalSize);

    // Update saved size if it changed. With the prefix layout store, also record
    // equal-to-estimate measurements so future estimate flushes do not reclassify
    // real measured rows as estimated rows.
    if (didSizeChange || didSetPrefixLayoutStoreSize) {
        if (!didSetPrefixLayoutStoreSize) {
            setSize(ctx, itemKey, size, notifyTotalSize);
        }
        if (notifyTotalSize) maybeFlushInitialLayoutStoreEstimate(ctx);
        return didSizeChange ? size - prevSize : 0;
    }
    return 0;
}
