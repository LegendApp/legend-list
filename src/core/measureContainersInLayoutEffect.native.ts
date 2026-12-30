import { getContainerSlot, resolveContainerItemMetadata } from "@/core/containerItemMetadata";
import { schedulePreparedScroll } from "@/core/doScrollParams";
import { getDataItem } from "@/core/IndexedData";
import { WorkKey } from "@/core/ScheduledWork";
import {
    type ItemSizeMeasurement,
    isContainerItemCurrent,
    ownsContainer,
    updateItemSizes,
    updateItemSizesBatch,
} from "@/core/updateItemSizes";
import * as slotSignal from "@/state/slotSignals";
import { peek$, type StateContext, set$ } from "@/state/state";
import { isListHidden } from "@/utils/isListHidden";

function resolveSkippedAnchorReset(ctx: StateContext, itemKey: string) {
    const state = ctx.state;
    const anchorReset = state.userScrollAnchorReset;
    if (anchorReset?.keys.delete(itemKey) && anchorReset.keys.size === 0) {
        state.userScrollAnchorReset = undefined;
    }
}

function revealMeasuredGeneration(ctx: StateContext, containerId: number, itemKey: string, generation: number) {
    if (ctx.state.props.hideItemsUntilMeasured && ownsContainer(ctx, containerId, itemKey, generation))
        set$(ctx, slotSignal.layoutReady(containerId), true);
}

export function measureContainersInLayoutEffect(
    ctx: StateContext,
    targetContainerIds: ReadonlySet<number> | null = null,
) {
    const state = ctx.state;
    const measurements: (ItemSizeMeasurement & { containerId: number; generation: number })[] = [];
    // A late Fabric callback must apply independently once collection closes.
    let collecting = true;
    const containerIds = targetContainerIds ?? ctx.viewRefs.keys();

    for (const containerId of containerIds) {
        const view = ctx.viewRefs.get(containerId)?.current;
        const itemKey = peek$(ctx, slotSignal.key(containerId));
        if (itemKey !== undefined) {
            // Assignment changes also advance this token. Advancing it for every pass
            // prevents an older same-key callback from overwriting a newer measurement.
            const slot = getContainerSlot(state, containerId);
            const generation = ++slot.generation;
            if (!isContainerItemCurrent(ctx, containerId, itemKey)) continue;
            const index = state.indexByKey.get(itemKey)!;
            const itemData = state.props.getFixedItemSize && getDataItem(state, index, containerId);
            const fixedItemSize =
                itemData !== undefined
                    ? resolveContainerItemMetadata(state, containerId, index, itemData)?.fixedItemSize
                    : undefined;
            // sizesKnown includes the list's scroll-axis gap, while the fixed-size
            // callback describes only the item itself.
            const canSkipMeasurement =
                !state.needsOtherAxisSize &&
                fixedItemSize !== undefined &&
                state.sizesKnown.get(itemKey) === fixedItemSize + ctx.scrollAxisGap;
            if (canSkipMeasurement) {
                resolveSkippedAnchorReset(ctx, itemKey);
                revealMeasuredGeneration(ctx, containerId, itemKey, generation);
            } else if (view?.measure) {
                view.measure((_x, _y, width, height) => {
                    if (slot.generation !== generation) return;
                    const measurement = { containerId, generation, itemKey, size: { height, width } };
                    if (collecting) measurements.push(measurement);
                    else {
                        updateItemSizes(ctx, measurement);
                        revealMeasuredGeneration(ctx, containerId, itemKey, generation);
                    }
                });
            } else {
                // A view without measure() would otherwise remain hidden indefinitely.
                revealMeasuredGeneration(ctx, containerId, itemKey, generation);
            }
        }
    }
    collecting = false;
    if (measurements.length) {
        let measured = measurements;
        // A 0×0 row in a hidden list has no layout rather than no size, so it keeps its size until
        // it is measured once shown. Before the scroller can be measured, onLayout reports empty rows.
        if (measurements.some(isEmptySize) && isListHidden(ctx) !== false) {
            measured = [];
            for (const measurement of measurements) {
                if (isEmptySize(measurement)) {
                    ctx.hiddenRowContainerIds ??= new Set();
                    ctx.hiddenRowContainerIds.add(measurement.containerId!);
                } else {
                    measured.push(measurement);
                }
            }
        }
        updateItemSizesBatch(ctx, measured);
        if (state.props.hideItemsUntilMeasured)
            for (const { containerId, generation, itemKey } of measurements)
                revealMeasuredGeneration(ctx, containerId, itemKey, generation);
    }
    schedulePreparedScroll(ctx);
    // Start the next batch only after the current slots commit, including any
    // visible rows assigned while their measurements were being applied.
    if (ctx.pendingBufferFill && ctx.pendingContainerIds === undefined) {
        state.scheduledWork.frame(() => {
            if (ctx.pendingContainerIds !== undefined) return;
            ctx.pendingBufferFill = false;
            state.triggerCalculateItemsInView?.();
        }, WorkKey.fillBuffer);
    }
}

function isEmptySize({ size }: ItemSizeMeasurement) {
    return size.width === 0 && size.height === 0;
}
