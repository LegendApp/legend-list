import { getContainerSlot, updateContainerItemMetadata } from "@/core/containerItemMetadata";
import { transformMoveIndex } from "@/core/LayoutStore";
import { getLayoutOffset } from "@/core/layoutAccessors";
import { refreshContainerData } from "@/core/syncMountedContainer";
import { updateViewabilityAfterMutation } from "@/core/viewability";
import * as slotSignal from "@/state/slotSignals";
import { notifyPosition$, peek$, type StateContext, set$ } from "@/state/state";
import type { DataSourceMutationBatch, DataSourceOperation, LegendListDataSource } from "@/types.base";

function transformIndex(index: number, op: DataSourceOperation, dropDeleted: boolean) {
    if (op.type === "move") return transformMoveIndex(index, op.from, op.to, op.count);
    if (op.type !== "splice" || index < op.index) return index;
    if (index >= op.index + op.deleteCount) return index + op.insertCount - op.deleteCount;
    // A target can land in a replacement slot. The old key cannot.
    return dropDeleted ? -1 : Math.min(index, op.index + Math.max(0, op.insertCount - 1));
}

export function transformDataSourceIndex(index: number, operations: readonly DataSourceOperation[]) {
    for (const operation of operations) index = transformIndex(index, operation, false);
    return index;
}

// Track one contiguous run of insertions as the batch removes or adds rows.
export function getDataSourcePrepend(batches: readonly DataSourceMutationBatch[] | undefined) {
    let start = 0;
    let end = 0;
    let retainedSuffixStart = 0;
    let hasSeparateDeletion = false;
    for (const batch of batches ?? []) {
        for (const operation of batch.operations) {
            if (operation.type === "update") continue;
            if (operation.type !== "splice") return undefined;
            const { index, deleteCount, insertCount } = operation;
            hasSeparateDeletion ||= deleteCount > 0 && index > end;
            // Preserve deletions of original rows even when the inserted run disappears.
            retainedSuffixStart -= Math.min(deleteCount, Math.max(0, retainedSuffixStart - index));
            if (deleteCount > 0 && (index < start || index + deleteCount > end)) {
                retainedSuffixStart = Math.max(retainedSuffixStart, index);
            }
            start -= Math.min(deleteCount, Math.max(0, start - index));
            end -= Math.min(deleteCount, Math.max(0, end - index));
            if (insertCount > 0) {
                if (start === end) start = end = index;
                if (index < start || index > end) return undefined;
                end += insertCount;
                if (index < retainedSuffixStart) retainedSuffixStart += insertCount;
            }
        }
    }
    if (start === 0 && end > 0 && batches?.length) {
        const finalLength = batches[batches.length - 1].length;
        return {
            count: end,
            isRetainedPrepend:
                !hasSeparateDeletion &&
                retainedSuffixStart <= end &&
                finalLength > end &&
                finalLength > batches[0].previousLength,
        };
    }
}

function collectUpdates(
    ctx: StateContext,
    operations: readonly Extract<DataSourceOperation, { type: "update" }>[],
    updated: Map<string, number>,
    invalidated: Set<string>,
) {
    const { idCache, indexByKey } = ctx.state;
    let missing = false;
    let count = 0;
    for (const operation of operations) {
        // Large, mostly unmaterialized ranges are cheaper to check from the cache.
        if (operation.count > indexByKey.size) return false;
        count += operation.count;
        for (let index = operation.index; index < operation.index + operation.count; index++) {
            const key = idCache[index];
            if (key === undefined) {
                missing = true;
                continue;
            }
            if (indexByKey.get(key) !== index) return false;
            updated.set(key, index);
            if (operation.layout === "invalidate") invalidated.add(key);
        }
    }
    // Missing or overlapping ranges can hide keys stored on just one side of the cache.
    if (missing || count > indexByKey.size) {
        if (Object.keys(idCache).length !== indexByKey.size) return false;
        for (const [key, index] of indexByKey) {
            if (idCache[index] !== key) return false;
        }
    }
    return true;
}

function snapshotAnchorPositions(ctx: StateContext) {
    const { idCache, idsInView, indexByKey, scrollingTo } = ctx.state;
    const positions = new Map<string, number>();
    const snapshot = (key: string, index: number | undefined) => {
        const offset = getLayoutOffset(ctx, index);
        if (offset !== undefined) positions.set(key, offset);
    };
    for (const key of idsInView) snapshot(key, indexByKey.get(key));
    const target = scrollingTo?.index;
    if (target !== undefined) {
        const key = idCache[target];
        if (key === undefined) {
            for (const [id, index] of indexByKey) {
                if (index !== target) continue;
                snapshot(id, index);
                break;
            }
        } else if (!positions.has(key)) snapshot(key, target);
    }
    return positions;
}

export function applyDataSourceMutationBatches(
    ctx: StateContext,
    source: LegendListDataSource<unknown>,
    batches: readonly DataSourceMutationBatch[],
): string | undefined {
    const state = ctx.state;
    const operations = batches.length === 1 ? batches[0].operations : batches.flatMap((batch) => batch.operations);
    if (operations.some((operation) => operation.type === "reset")) {
        return "the data source requested a reset";
    }

    const { idCache, indexByKey } = state;
    const updated = new Map<string, number>();
    const invalidatedKeys = new Set<string>();
    const removedKeys = new Set<string>();
    const updatesOnly = operations.every((op) => op.type === "update");
    const contentUpdates = updatesOnly && operations.every((op) => op.layout === "preserve") ? updated : undefined;
    const direct = updatesOnly && collectUpdates(ctx, operations, updated, invalidatedKeys);
    if (direct && contentUpdates?.size === 0) return;
    const nextIndexByKey = direct ? indexByKey : new Map<string, number>();
    let resetReason: string | undefined;

    // Transform each cached key through the batch, then validate every destination before touching live state.
    if (!direct) {
        const visit = (key: string, index: number) => {
            let changed = false;
            for (const operation of operations) {
                if (operation.type === "update") {
                    if (index >= operation.index && index < operation.index + operation.count) {
                        changed = true;
                        if (operation.layout === "invalidate") invalidatedKeys.add(key);
                    }
                } else {
                    index = transformIndex(index, operation, true);
                    if (index < 0) {
                        removedKeys.add(key);
                        return;
                    }
                }
            }
            if (nextIndexByKey.has(key)) resetReason = `materialized key ${key} is duplicated`;
            nextIndexByKey.set(key, index);
            if (changed) updated.set(key, index);
        };
        for (const name of Object.keys(idCache)) {
            const index = Number(name);
            if (Number.isInteger(index) && idCache[index] !== undefined) visit(idCache[index], index);
        }
        for (const [key, index] of indexByKey) {
            if (Number.isInteger(index) && idCache[index] === undefined) visit(key, index);
        }
    }
    const entries = direct ? updated : nextIndexByKey;
    try {
        for (const [key, index] of entries) {
            if (source.getKey(index) !== key) {
                resetReason = `materialized key ${key} changed at index ${index}`;
                break;
            }
        }
    } catch (error) {
        resetReason = `reading a materialized key failed: ${error instanceof Error ? error.message : String(error)}`;
    }
    if (resetReason) return resetReason;

    if (!contentUpdates) {
        // Stage the edit before publishing any row changes. Listeners may deliver another batch.
        if (state.pendingDataSourceChange?.batches) {
            for (const batch of batches) state.pendingDataSourceChange.batches.push(batch);
        } else state.pendingDataSourceChange = { anchors: snapshotAnchorPositions(ctx), batches: batches.slice() };
        const store = state.layoutStoreRuntime?.store;
        const hasSpans = state.props.overrideItemLayout && state.props.numColumns > 1;
        for (const operation of operations) {
            let index: number;
            if (operation.type === "splice") {
                index = operation.index;
                store?.splice(index, operation.deleteCount, operation.insertCount);
            } else if (operation.type === "move") {
                index = Math.min(operation.from, operation.to);
                store?.move(operation.from, operation.to, operation.count);
            } else if (operation.type === "update" && operation.layout === "invalidate") {
                index = operation.index;
                store?.invalidateRange(index, operation.count);
            } else continue;
            if (hasSpans) {
                state.dataSourceSpanInvalidationIndex = Math.min(state.dataSourceSpanInvalidationIndex ?? index, index);
            }
        }
        if (hasSpans) state.layoutStoreRuntime?.transformCachedRowSpans(operations);
    }
    if (!direct) {
        state.idCache.length = 0;
        state.indexByKey = nextIndexByKey;
        for (const [key, index] of nextIndexByKey) state.idCache[index] = key;
    }

    for (const key of removedKeys) {
        state.sizes.delete(key);
        state.sizesKnown.delete(key);
        state.containerItemKeys.delete(key);
        state.userScrollAnchorReset?.keys.delete(key);
        notifyPosition$(ctx, key, undefined);
    }
    for (const key of invalidatedKeys) {
        state.sizes.delete(key);
        state.sizesKnown.delete(key);
    }

    for (const key of (updatesOnly ? updated : state.containerItemKeys).keys()) {
        const containerId = state.containerItemKeys.get(key);
        const index = nextIndexByKey.get(key);
        if (containerId !== undefined && index !== undefined) {
            const changed = updatesOnly || updated.has(key);
            if (!changed && index === indexByKey.get(key)) continue;
            const item = source.getItem(index);
            if (changed) {
                // Reject callbacks from the old content even before the next layout pass.
                const slot = getContainerSlot(state, containerId);
                if (invalidatedKeys.has(key)) slot.generation++;
                slot.item = undefined;
            }
            updateContainerItemMetadata(state, containerId, index, item);
            // Retained sync publishes the index after allocation, so Container can reuse its render cache.
            if (!changed && Object.is(peek$(ctx, slotSignal.data(containerId)), item)) {
                continue;
            }
            set$(ctx, slotSignal.index(containerId), index);
            set$(ctx, slotSignal.data(containerId), item);
            refreshContainerData(ctx, containerId);
            if (invalidatedKeys.has(key)) {
                ctx.containerLayoutTriggers.get(containerId)?.();
            }
        }
    }

    const finalLength = batches.at(-1)?.length ?? source.getLength();
    const transformClampedIndex = (index: number) =>
        finalLength > 0 ? Math.min(finalLength - 1, Math.max(0, transformDataSourceIndex(index, operations))) : 0;
    if (!contentUpdates) state.scrollForNextCalculateItemsInView = undefined;
    if (!updatesOnly) {
        state.idsInView = state.idsInView.filter((key) => nextIndexByKey.has(key));
        if (state.lastFirstVisibleItemCallback) {
            const index = nextIndexByKey.get(state.lastFirstVisibleItemCallback.key);
            state.lastFirstVisibleItemCallback =
                index === undefined ? undefined : { ...state.lastFirstVisibleItemCallback, index };
        }

        const activeStickyIndex = peek$(ctx, "activeStickyIndex");
        if (activeStickyIndex >= 0) {
            set$(ctx, "activeStickyIndex", finalLength > 0 ? transformClampedIndex(activeStickyIndex) : -1);
        }
        // The destination is a viewport. Moving either endpoint can split the old range.
        state.scrollTargetPinnedRange = undefined;
        const { scrollingTo, initialScroll } = state;
        if (scrollingTo?.index !== undefined) scrollingTo.index = transformClampedIndex(scrollingTo.index);
        if (initialScroll?.index !== undefined) initialScroll.index = transformClampedIndex(initialScroll.index);
        const bootstrap = initialScroll?.bootstrap;
        if (bootstrap?.visibleIndices) {
            bootstrap.visibleIndices = bootstrap.visibleIndices.map(transformClampedIndex);
        }

        state.startBuffered = finalLength > 0 ? transformClampedIndex(state.startBuffered) : -1;
        state.endBuffered = finalLength > 0 ? transformClampedIndex(state.endBuffered) : -1;
        state.startNoBuffer =
            state.startNoBuffer === null || finalLength === 0 ? null : transformClampedIndex(state.startNoBuffer);
        state.endNoBuffer =
            state.endNoBuffer === null || finalLength === 0 ? null : transformClampedIndex(state.endNoBuffer);
        state.firstFullyOnScreenIndex =
            state.firstFullyOnScreenIndex === undefined
                ? undefined
                : transformClampedIndex(state.firstFullyOnScreenIndex);
    }
    updateViewabilityAfterMutation(ctx, source, finalLength, transformClampedIndex, contentUpdates);
}
