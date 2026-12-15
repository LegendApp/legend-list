import { getContainerSlot, updateContainerItemMetadata } from "@/core/containerItemMetadata";
import { transformMoveIndex } from "@/core/LayoutStore";
import { getLayoutOffset } from "@/core/layoutAccessors";
import { clearViewabilityAmount, publishViewabilityToken, reportViewabilityChanges } from "@/core/viewability";
import * as slotSignal from "@/state/slotSignals";
import { notifyPosition$, peek$, type StateContext, set$ } from "@/state/state";
import type { DataSourceMutationBatch, DataSourceOperation, LegendListDataSource, ViewToken } from "@/types.base";

export interface DataSourceMutationResult {
    applied: boolean;
    materializedCount: number;
    resetReason?: string;
}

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
    operations: readonly DataSourceOperation[],
    updated: Map<string, number>,
    invalidated: Set<string>,
) {
    const { idCache, indexByKey } = ctx.state;
    if (!operations.every((operation) => operation.type === "update")) return false;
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

function updateViewabilityState(
    ctx: StateContext,
    source: LegendListDataSource<unknown>,
    nextIndexByKey: Map<string, number>,
    sourceLength: number,
    transformClampedIndex: (index: number) => number,
) {
    const transformViewabilityIndex = (index: number) =>
        index < 0 || !sourceLength ? -1 : transformClampedIndex(index);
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
                publishViewabilityToken(ctx, configId, removedToken);
            } else {
                const item = source.getItem(index);
                if (index === token.index && item === token.item) viewableItems.push(token);
                else {
                    const next = { ...token, index, item };
                    viewableItems.push(next);
                    publishViewabilityToken(ctx, configId, next);
                }
            }
        }

        viewabilityState.viewableItems = viewableItems;
        if (changed.length) {
            const pair = ctx.state.viewabilityConfigCallbackPairs?.find((p) => p.viewabilityConfig.id === configId);
            reportViewabilityChanges(viewabilityState, changed, pair?.onViewableItemsChanged);
        }
        viewabilityState.start = transformViewabilityIndex(viewabilityState.start);
        viewabilityState.end = transformViewabilityIndex(viewabilityState.end);
        viewabilityState.startBuffered = transformViewabilityIndex(viewabilityState.startBuffered);
        viewabilityState.endBuffered = transformViewabilityIndex(viewabilityState.endBuffered);
    }

    for (const [containerId, token] of ctx.mapViewabilityAmountValues) {
        const index = nextIndexByKey.get(token.key);
        if (index === undefined) {
            clearViewabilityAmount(ctx, token);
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
    const operations = batches.length === 1 ? batches[0].operations : batches.flatMap((batch) => batch.operations);
    if (operations.some((operation) => operation.type === "reset")) {
        return { applied: false, materializedCount: 0, resetReason: "the data source requested a reset" };
    }

    const { idCache, indexByKey } = state;
    const updated = new Map<string, number>();
    const invalidatedKeys = new Set<string>();
    const removedKeys = new Set<string>();
    const isUpdateOnly = collectUpdates(ctx, operations, updated, invalidatedKeys);
    const nextIndexByKey = isUpdateOnly ? indexByKey : new Map<string, number>();
    let resetReason: string | undefined;

    // Transform each cached key through the batch, then validate every destination before touching live state.
    if (!isUpdateOnly) {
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
    const entries = isUpdateOnly ? updated : nextIndexByKey;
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
    if (resetReason) {
        return { applied: false, materializedCount: entries.size, resetReason };
    }

    state.dataSourceAnchorPositions ??= snapshotAnchorPositions(ctx);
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

    if (!isUpdateOnly) {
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

    for (const key of (isUpdateOnly ? updated : state.containerItemKeys).keys()) {
        const containerId = state.containerItemKeys.get(key);
        const index = nextIndexByKey.get(key);
        if (containerId !== undefined && index !== undefined) {
            const changed = isUpdateOnly || updated.has(key);
            if (!changed && index === indexByKey.get(key)) continue;
            const item = source.getItem(index);
            if (invalidatedKeys.has(key)) {
                // Reject callbacks from the old content even before the next layout pass.
                const slot = getContainerSlot(state, containerId);
                slot.generation++;
                slot.item = undefined;
            }
            updateContainerItemMetadata(state, containerId, index, item);
            // Retained sync publishes the index after allocation, so Container can reuse its render cache.
            if (!changed && Object.is(peek$(ctx, slotSignal.data(containerId)), item)) {
                continue;
            }
            set$(ctx, slotSignal.index(containerId), index);
            set$(ctx, slotSignal.data(containerId), item);
            const versionKey = slotSignal.dataVersion(containerId);
            set$(ctx, versionKey, (peek$(ctx, versionKey) ?? 0) + 1);
            if (invalidatedKeys.has(key)) {
                ctx.containerLayoutTriggers.get(containerId)?.();
            }
        }
    }

    const finalLength = batches.at(-1)?.length ?? source.getLength();
    const transformClampedIndex = (index: number) =>
        finalLength > 0 ? Math.min(finalLength - 1, Math.max(0, transformDataSourceIndex(index, operations))) : 0;
    updateViewabilityState(ctx, source, nextIndexByKey, finalLength, transformClampedIndex);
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
    if (!isUpdateOnly) state.scrollTargetPinnedRange = undefined;
    if (state.scrollingTo?.index !== undefined) {
        state.scrollingTo.index = transformClampedIndex(state.scrollingTo.index);
    }
    if (state.initialScroll?.index !== undefined) {
        state.initialScroll.index = transformClampedIndex(state.initialScroll.index);
    }
    const bootstrap = state.initialScroll?.bootstrap;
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
