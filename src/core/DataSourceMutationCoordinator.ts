import { updateContainerItemMetadata } from "@/core/containerItemMetadata";
import { getLayoutOffset } from "@/core/layoutAccessors";
import { notifyPosition$, peek$, type StateContext, set$ } from "@/state/state";
import type { DataSourceMutationBatch, DataSourceOperation, LegendListDataSource, ViewToken } from "@/types.base";

interface MaterializedEntry {
    index: number;
    key: string;
}

export interface DataSourceMutationResult {
    applied: boolean;
    materializedCount: number;
    resetReason?: string;
}

function transformMoveIndex(index: number, from: number, to: number, count: number) {
    let nextIndex = index;
    if (count > 0 && from !== to) {
        if (index >= from && index < from + count) {
            nextIndex = to + index - from;
        } else {
            const indexAfterRemoval = index >= from + count ? index - count : index;
            nextIndex = indexAfterRemoval >= to ? indexAfterRemoval + count : indexAfterRemoval;
        }
    }
    return nextIndex;
}

export function transformDataSourceIndex(index: number, operations: readonly DataSourceOperation[]) {
    let nextIndex = index;
    for (const operation of operations) {
        if (operation.type === "splice") {
            const deletedEnd = operation.index + operation.deleteCount;
            if (nextIndex >= deletedEnd) {
                nextIndex += operation.insertCount - operation.deleteCount;
            } else if (nextIndex >= operation.index) {
                const insertedOffset = Math.min(nextIndex - operation.index, Math.max(0, operation.insertCount - 1));
                nextIndex = operation.index + insertedOffset;
            }
        } else if (operation.type === "move") {
            nextIndex = transformMoveIndex(nextIndex, operation.from, operation.to, operation.count);
        }
    }
    return nextIndex;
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

function collectMaterializedEntries(ctx: StateContext) {
    const { idCache, indexByKey } = ctx.state;
    const byIndex = new Map<number, MaterializedEntry>();
    for (const key of Object.keys(idCache)) {
        const index = Number(key);
        const itemKey = idCache[index];
        if (Number.isInteger(index) && itemKey !== undefined) {
            byIndex.set(index, { index, key: itemKey });
        }
    }
    for (const [itemKey, index] of indexByKey) {
        if (Number.isInteger(index) && !byIndex.has(index)) {
            byIndex.set(index, { index, key: itemKey });
        }
    }
    return byIndex;
}

// A fully materialized update range can be checked without visiting unrelated keys.
// Incomplete caches and structural batches retain the full reconciliation path.
function collectUpdatedEntries(ctx: StateContext, operations: readonly DataSourceOperation[]) {
    let count = 0;
    for (const operation of operations) {
        if (operation.type !== "update") return undefined;
        count += operation.count;
    }
    if (count > ctx.state.indexByKey.size) return undefined;
    const entries = new Map<number, MaterializedEntry & { invalidateLayout: boolean }>();
    for (const operation of operations) {
        if (operation.type !== "update") return undefined;
        for (let index = operation.index; index < operation.index + operation.count; index++) {
            const key = ctx.state.idCache[index];
            if (key === undefined || ctx.state.indexByKey.get(key) !== index) return undefined;
            const previous = entries.get(index);
            entries.set(index, {
                index,
                invalidateLayout: previous?.invalidateLayout === true || operation.layout === "invalidate",
                key,
            });
        }
    }
    return entries;
}

function snapshotAnchorPositions(ctx: StateContext) {
    const state = ctx.state;
    const anchorKeys = new Set(state.idsInView);
    if (state.scrollingTo?.index !== undefined) {
        const scrollTargetKey =
            state.idCache[state.scrollingTo.index] ??
            Array.from(state.indexByKey).find((entry) => entry[1] === state.scrollingTo?.index)?.[0];
        if (scrollTargetKey !== undefined) {
            anchorKeys.add(scrollTargetKey);
        }
    }

    const positions = new Map<string, number>();
    for (const key of anchorKeys) {
        const index = state.indexByKey.get(key);
        const offset = getLayoutOffset(ctx, index);
        if (offset !== undefined) {
            positions.set(key, offset);
        }
    }
    return positions;
}

function applyOperationToEntries(
    entries: Map<number, MaterializedEntry>,
    operation: DataSourceOperation,
    invalidatedKeys: Set<string>,
    changedKeys: Map<string, "shift" | "update">,
    removedKeys: Set<string>,
) {
    const nextEntries = new Map<number, MaterializedEntry>();
    for (const entry of entries.values()) {
        let nextIndex = entry.index;
        let isRemoved = false;
        if (operation.type === "splice") {
            const deletedEnd = operation.index + operation.deleteCount;
            if (entry.index >= operation.index && entry.index < deletedEnd) {
                isRemoved = true;
            } else if (entry.index >= deletedEnd) {
                nextIndex += operation.insertCount - operation.deleteCount;
            }
        } else if (operation.type === "move") {
            nextIndex = transformMoveIndex(entry.index, operation.from, operation.to, operation.count);
        } else if (
            operation.type === "update" &&
            entry.index >= operation.index &&
            entry.index < operation.index + operation.count
        ) {
            changedKeys.set(entry.key, "update");
            if (operation.layout === "invalidate") {
                invalidatedKeys.add(entry.key);
            }
        }

        if (isRemoved) {
            removedKeys.add(entry.key);
        } else {
            if (nextIndex !== entry.index && !changedKeys.has(entry.key)) {
                changedKeys.set(entry.key, "shift");
            }
            entry.index = nextIndex;
            nextEntries.set(nextIndex, entry);
        }
    }
    return nextEntries;
}

function transformRange(
    range: { end: number; start: number } | undefined,
    operations: readonly DataSourceOperation[],
    length: number,
) {
    let nextRange: { end: number; start: number } | undefined;
    if (range && length > 0) {
        const first = Math.min(length - 1, Math.max(0, transformDataSourceIndex(range.start, operations)));
        const second = Math.min(length - 1, Math.max(0, transformDataSourceIndex(range.end, operations)));
        nextRange = {
            end: Math.min(length - 1, Math.max(first, second)),
            start: Math.max(0, Math.min(first, second)),
        };
    }
    return nextRange;
}

function updateViewabilityState(
    ctx: StateContext,
    source: LegendListDataSource<unknown>,
    nextIndexByKey: Map<string, number>,
    operations: readonly DataSourceOperation[],
) {
    const sourceLength = source.getLength();
    const transformViewabilityIndex = (index: number) =>
        index < 0 || sourceLength === 0
            ? -1
            : Math.min(sourceLength - 1, Math.max(0, transformDataSourceIndex(index, operations)));
    for (const [configId, viewabilityState] of ctx.mapViewabilityConfigStates) {
        for (const key of viewabilityState.minimumViewTime?.since.keys() ?? []) {
            if (!nextIndexByKey.has(key)) viewabilityState.minimumViewTime!.since.delete(key);
        }
        const changed: ViewToken[] = [];
        const viewableItems: ViewToken[] = [];
        for (const token of viewabilityState.viewableItems) {
            const index = nextIndexByKey.get(token.key);
            if (index === undefined) {
                const removedToken = { ...token, isViewable: false };
                changed.push(removedToken);
                const callbackKey = token.containerId + configId;
                ctx.mapViewabilityValues.set(callbackKey, removedToken);
                ctx.mapViewabilityCallbacks.get(callbackKey)?.(removedToken);
            } else {
                const item = source.getItem(index);
                const nextToken = { ...token, index, item };
                viewableItems.push(nextToken);
                if (index !== token.index || item !== token.item) {
                    const callbackKey = token.containerId + configId;
                    ctx.mapViewabilityValues.set(callbackKey, nextToken);
                    ctx.mapViewabilityCallbacks.get(callbackKey)?.(nextToken);
                }
            }
        }

        if (changed.length > 0) {
            const pair = ctx.state.viewabilityConfigCallbackPairs?.find(
                (candidate) => candidate.viewabilityConfig.id === configId,
            );
            pair?.onViewableItemsChanged?.({
                changed,
                end: viewabilityState.end,
                endBuffered: viewabilityState.endBuffered,
                start: viewabilityState.start,
                startBuffered: viewabilityState.startBuffered,
                viewableItems,
            });
        }
        viewabilityState.viewableItems = viewableItems;
        viewabilityState.start = transformViewabilityIndex(viewabilityState.start);
        viewabilityState.end = transformViewabilityIndex(viewabilityState.end);
        viewabilityState.startBuffered = transformViewabilityIndex(viewabilityState.startBuffered);
        viewabilityState.endBuffered = transformViewabilityIndex(viewabilityState.endBuffered);
    }

    for (const [containerId, token] of ctx.mapViewabilityAmountValues) {
        const index = nextIndexByKey.get(token.key);
        if (index === undefined) {
            const removedToken = { ...token, isViewable: false, sizeVisible: -1 };
            ctx.mapViewabilityAmountValues.set(containerId, removedToken);
            ctx.mapViewabilityAmountCallbacks.get(containerId)?.(removedToken);
        } else if (index !== token.index || source.getItem(index) !== token.item) {
            ctx.mapViewabilityAmountValues.delete(containerId);
        }
    }
}

export function applyDataSourceMutationBatches(
    ctx: StateContext,
    source: LegendListDataSource<unknown>,
    batches: readonly DataSourceMutationBatch[],
): DataSourceMutationResult {
    const state = ctx.state;
    const operations = batches.flatMap((batch) => batch.operations);
    const explicitReset = operations.some((operation) => operation.type === "reset");
    if (explicitReset) {
        return { applied: false, materializedCount: 0, resetReason: "the data source requested a reset" };
    }

    const updatedEntries = collectUpdatedEntries(ctx, operations);
    const isUpdateOnly = updatedEntries !== undefined;
    let entries = updatedEntries ?? collectMaterializedEntries(ctx);
    const anchorPositions = state.dataSourceAnchorPositions ?? snapshotAnchorPositions(ctx);
    const invalidatedKeys = new Set<string>();
    const removedKeys = new Set<string>();
    const changedKeys = new Map<string, "shift" | "update">();
    if (updatedEntries) {
        // Updates retain indexes. Collect their effects once instead of rebuilding
        // every affected entry for each operation in the batch.
        for (const entry of updatedEntries.values()) {
            changedKeys.set(entry.key, "update");
            if (entry.invalidateLayout) invalidatedKeys.add(entry.key);
        }
    } else {
        for (const operation of operations) {
            entries = applyOperationToEntries(entries, operation, invalidatedKeys, changedKeys, removedKeys);
        }
    }

    let resetReason: string | undefined;
    const nextIndexByKey = isUpdateOnly ? state.indexByKey : new Map<string, number>();
    try {
        for (const entry of entries.values()) {
            const finalKey = source.getKey(entry.index);
            if (finalKey !== entry.key) {
                resetReason = `materialized key ${entry.key} changed at index ${entry.index}`;
                break;
            }
            if (!isUpdateOnly && nextIndexByKey.has(entry.key)) {
                resetReason = `materialized key ${entry.key} is duplicated`;
                break;
            }
            if (!isUpdateOnly) nextIndexByKey.set(entry.key, entry.index);
        }
    } catch (error) {
        resetReason = `reading a materialized key failed: ${error instanceof Error ? error.message : String(error)}`;
    }
    if (resetReason) {
        return { applied: false, materializedCount: entries.size, resetReason };
    }

    const layoutStore = state.layoutStoreRuntime?.store;
    if (layoutStore) {
        for (const operation of operations) {
            if (operation.type === "splice") {
                layoutStore.splice(operation.index, operation.deleteCount, operation.insertCount);
            } else if (operation.type === "move") {
                layoutStore.move(operation.from, operation.to, operation.count);
            } else if (operation.type === "update" && operation.layout === "invalidate") {
                layoutStore.invalidateRange(operation.index, operation.count);
            }
        }
    }

    if (state.props.overrideItemLayout && state.props.numColumns > 1) {
        let spanInvalidationIndex = state.dataSourceSpanInvalidationIndex;
        for (const operation of operations) {
            let operationIndex: number | undefined;
            if (operation.type === "splice") {
                operationIndex = operation.index;
            } else if (operation.type === "move") {
                operationIndex = Math.min(operation.from, operation.to);
            } else if (operation.type === "update" && operation.layout === "invalidate") {
                operationIndex = operation.index;
            }
            if (operationIndex !== undefined) {
                spanInvalidationIndex = Math.min(spanInvalidationIndex ?? operationIndex, operationIndex);
            }
        }
        state.dataSourceSpanInvalidationIndex = spanInvalidationIndex;
        state.layoutStoreRuntime?.transformCachedRowSpans(operations);
    }

    state.dataSourceAnchorPositions ??= anchorPositions;
    if (!isUpdateOnly) {
        state.idCache.length = 0;
        state.indexByKey.clear();
        for (const entry of entries.values()) {
            state.idCache[entry.index] = entry.key;
            state.indexByKey.set(entry.key, entry.index);
        }
    }

    for (const key of removedKeys) {
        state.sizes.delete(key);
        state.sizesKnown.delete(key);
        state.containerItemKeys.delete(key);
        state.userScrollAnchorReset?.keys.delete(key);
        state.layoutStoreRuntime?.positionListenerOffsets?.delete(key);
        notifyPosition$(ctx, key, undefined);
    }
    for (const key of invalidatedKeys) {
        state.sizes.delete(key);
        state.sizesKnown.delete(key);
    }

    for (const [key, change] of changedKeys) {
        const containerId = state.containerItemKeys.get(key);
        const index = nextIndexByKey.get(key);
        if (containerId !== undefined && index !== undefined) {
            const item = source.getItem(index);
            if (invalidatedKeys.has(key)) {
                // Reject callbacks from the old content even before the next layout pass.
                state.containerItemGenerations[containerId] = (state.containerItemGenerations[containerId] ?? 0) + 1;
                state.containerItemMetadata.delete(containerId);
            }
            updateContainerItemMetadata(state, containerId, index, item);
            // Retained sync publishes the index after allocation, so Container can reuse its render cache.
            if (change === "shift" && Object.is(peek$(ctx, `containerItemData${containerId}`), item)) {
                continue;
            }
            set$(ctx, `containerItemIndex${containerId}`, index);
            set$(ctx, `containerItemData${containerId}`, item);
            const versionKey = `containerDataVersion${containerId}` as const;
            set$(ctx, versionKey, (peek$(ctx, versionKey) ?? 0) + 1);
            if (invalidatedKeys.has(key)) {
                ctx.containerLayoutTriggers.get(containerId)?.();
            }
        }
    }

    updateViewabilityState(ctx, source, nextIndexByKey, operations);
    state.idsInView = state.idsInView.filter((key) => nextIndexByKey.has(key));
    if (state.lastFirstVisibleItemCallback) {
        const index = nextIndexByKey.get(state.lastFirstVisibleItemCallback.key);
        state.lastFirstVisibleItemCallback =
            index === undefined ? undefined : { ...state.lastFirstVisibleItemCallback, index };
    }

    const finalLength = batches.at(-1)?.length ?? source.getLength();
    const transformClampedIndex = (index: number) =>
        finalLength > 0 ? Math.min(finalLength - 1, Math.max(0, transformDataSourceIndex(index, operations))) : 0;
    const activeStickyIndex = peek$(ctx, "activeStickyIndex");
    if (activeStickyIndex >= 0) {
        set$(ctx, "activeStickyIndex", finalLength > 0 ? transformClampedIndex(activeStickyIndex) : -1);
    }
    state.scrollTargetPinnedRange = transformRange(state.scrollTargetPinnedRange, operations, finalLength);
    if (state.scrollingTo?.index !== undefined) {
        state.scrollingTo.index = transformClampedIndex(state.scrollingTo.index);
    }
    if (state.initialScroll?.index !== undefined) {
        state.initialScroll.index = transformClampedIndex(state.initialScroll.index);
    }
    const bootstrap = state.initialScroll?.bootstrap;
    if (bootstrap?.targetIndexSeed !== undefined) {
        bootstrap.targetIndexSeed = transformClampedIndex(bootstrap.targetIndexSeed);
    }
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
        state.firstFullyOnScreenIndex === undefined ? undefined : transformClampedIndex(state.firstFullyOnScreenIndex);
    state.scrollForNextCalculateItemsInView = undefined;

    return { applied: true, materializedCount: isUpdateOnly ? state.indexByKey.size : entries.size };
}
