import { getStartOffsetAdjustment } from "@/core/getStartOffsetAdjustment";
import type { LooseScrollViewProps } from "@/platform/scrollview-types";
import type { StateContext, ViewabilityState } from "@/state/state";
import type {
    ViewAmountToken,
    ViewabilityConfig,
    ViewabilityConfigCallbackPair,
    ViewabilityConfigCallbackPairs,
    ViewToken,
} from "@/types.base";
import type { LegendListPropsBase } from "@/types.internal";
import { findContainerId, warnDevOnce } from "@/utils/helpers";

export function setupViewability(
    props: Pick<
        LegendListPropsBase<any, LooseScrollViewProps>,
        "viewabilityConfig" | "viewabilityConfigCallbackPairs" | "onViewableItemsChanged"
    >,
    ctx?: StateContext,
): ViewabilityConfigCallbackPairs<any> {
    const { viewabilityConfig, viewabilityConfigCallbackPairs, onViewableItemsChanged } = props;
    let missingPairIds = 0;
    const pairs = (viewabilityConfigCallbackPairs ?? []).map((pair, index) => {
        if (pair.viewabilityConfig.id === undefined) missingPairIds++;
        const normalizedConfig = normalizeViewabilityConfig(pair.viewabilityConfig, `pair-${index}`);
        return normalizedConfig === pair.viewabilityConfig ? pair : { ...pair, viewabilityConfig: normalizedConfig };
    });

    pairs.push({
        onViewableItemsChanged,
        viewabilityConfig: normalizeViewabilityConfig(viewabilityConfig, ""),
    });

    const configIds = new Set(pairs.map(({ viewabilityConfig: config }) => config.id!));
    if (missingPairIds > 1 || configIds.size !== pairs.length) {
        warnDevOnce(
            "viewability-duplicate-config-id",
            "Each viewability config must have a unique id when using multiple configs.",
        );
    }
    if (ctx) {
        for (const id of ctx.mapViewabilityConfigStates.keys()) {
            if (!configIds.has(id)) {
                ctx.state.scheduledWork.cancel(`viewability:${id}`);
                ctx.mapViewabilityConfigStates.delete(id);
            }
        }
    }
    return pairs;
}

function normalizeViewabilityConfig(config: ViewabilityConfig | undefined, defaultId: string): ViewabilityConfig {
    const normalized = config ?? {};
    const hasThreshold =
        normalized.itemVisiblePercentThreshold !== undefined ||
        normalized.viewAreaCoveragePercentThreshold !== undefined;
    if (normalized.id !== undefined && hasThreshold) {
        return normalized;
    }

    return {
        ...normalized,
        id: normalized.id ?? defaultId,
        ...(hasThreshold ? undefined : { viewAreaCoveragePercentThreshold: 0 }),
    };
}

export function getViewabilityStartOffset(config: ViewabilityConfig | undefined) {
    const startOffset = config?.startOffset ?? 0;
    return Number.isFinite(startOffset) && startOffset > 0 ? startOffset : 0;
}

export function hasViewabilityConsumers(ctx: StateContext, pairs = ctx.state?.viewabilityConfigCallbackPairs): boolean {
    return (
        !!ctx.mapViewabilityCallbacks?.size ||
        !!ctx.mapViewabilityAmountCallbacks?.size ||
        !!pairs?.some((pair) => pair.onViewableItemsChanged)
    );
}

export function requestViewabilityRecalculation(ctx: StateContext) {
    const state = ctx.state;
    if (state) {
        state.scrollForNextCalculateItemsInView = undefined;
        state.triggerCalculateItemsInView?.();
    }
}

export function recordViewabilityInteraction(ctx: StateContext) {
    if (!ctx.state.hasViewabilityInteraction) {
        ctx.state.hasViewabilityInteraction = true;
        requestViewabilityRecalculation(ctx);
    }
}

interface VisibleRow {
    containerId: number;
    index: number;
    item: any;
    key: string;
    size: number;
    top: number;
}

// All thresholds see the same rows. A timer takes a new sample because the
// data, layout or viewport may have changed while it was waiting.
function readRows(ctx: StateContext, start: number, end: number, keys?: string[]) {
    const { state } = ctx;
    const data = state.indexedData;
    const scroll = state.scroll - getStartOffsetAdjustment(ctx);
    const rows: VisibleRow[] = [];
    state.layoutStoreRuntime?.store.forEachLayout(
        Math.max(0, start),
        Math.min(end, data.getLength() - 1),
        (index, offset, size) => {
            const item = data.getItem(index);
            if (item === undefined && data.array) return;
            const key = keys?.[index] ?? data.getKey(index);
            rows[index - start] = {
                containerId: findContainerId(ctx, key),
                index,
                item,
                key,
                size,
                top: offset - scroll,
            };
        },
        // Keep the same fractional offsets as individual store lookups.
        Infinity,
    );
    return rows;
}

export function updateViewableItems(
    ctx: StateContext,
    pairs: ViewabilityConfigCallbackPairs<any>,
    scrollSize: number,
    start: number,
    end: number,
    startBuffered = start,
    endBuffered = end,
) {
    let rows: VisibleRow[] | undefined;
    for (const pair of pairs) {
        const { id, waitForInteraction } = pair.viewabilityConfig;
        let current = ctx.mapViewabilityConfigStates.get(id!);
        if (waitForInteraction && !ctx.state.hasViewabilityInteraction) {
            ctx.state.scheduledWork.cancel(`viewability:${id}`);
            if (current) current.minimumViewTime = undefined;
            continue;
        }
        if (!current) {
            current = { end, endBuffered, start, startBuffered, viewableItems: [] };
            ctx.mapViewabilityConfigStates.set(id!, current);
        } else {
            current.start = start;
            current.end = end;
            current.startBuffered = startBuffered;
            current.endBuffered = endBuffered;
        }
        rows ??= readRows(ctx, start, end, ctx.state.idCache);
        publishViewability(ctx, pair, current, rows, scrollSize, pair === pairs[pairs.length - 1]);
    }
}

function publishViewability(
    ctx: StateContext,
    pair: ViewabilityConfigCallbackPair,
    current: ViewabilityState,
    rows: VisibleRow[],
    scrollSize: number,
    publishAmounts: boolean,
) {
    const { state } = ctx;
    const { viewabilityConfig: config, onViewableItemsChanged } = pair;
    const configId = config.id!;
    const { start, end, startBuffered, endBuffered } = current;
    const startOffset = getViewabilityStartOffset(config);
    // Only explicit occlusion covers pixels. Content insets can add empty scroll range.
    scrollSize = Math.max(0, scrollSize - (state.viewabilityInsetEnd ?? 0) - startOffset);
    const area = config.viewAreaCoveragePercentThreshold;
    const threshold = area ?? config.itemVisiblePercentThreshold ?? 0;
    const minimumViewTime = Math.max(0, Number(config.minimumViewTime) || 0);
    const allowsZeroCoverage = !minimumViewTime && !startOffset && !state.viewabilityInsetEnd;
    const timerKey = `viewability:${configId}` as const;
    let timing = current.minimumViewTime;
    const { dataSource, dataKey } = state.props;
    if (timing && (!minimumViewTime || timing.dataSource !== dataSource || timing.dataKey !== dataKey)) {
        state.scheduledWork.cancel(timerKey);
        timing = undefined;
        current.minimumViewTime = undefined;
    }
    if (minimumViewTime && !timing) {
        timing = { dataKey, dataSource, since: new Map() };
        current.minimumViewTime = timing;
    }
    const now = timing ? performance.now() : 0;
    const since = timing ? new Map<string, number>() : undefined;
    let nextDeadline: number | undefined;

    // Retire old amounts before publishing any row that recycled the same container.
    const amounts = ctx.mapViewabilityAmountValues;
    if (publishAmounts) {
        for (const [id, value] of amounts) {
            let row = rows[value.index - start];
            if (row?.key !== value.key) {
                const index = state.indexByKey.get(value.key);
                if (index !== undefined) row = rows[index - start];
            }
            if (row?.containerId !== id || row.key !== value.key) {
                clearViewabilityAmount(ctx, value);
            }
        }
    }

    const previous = new Map<string, ViewToken>();
    for (const token of current.viewableItems) previous.set(token.key, token);
    const entered: ViewToken[] = [];
    const viewableItems: ViewToken[] = [];
    for (const row of rows) {
        if (!row) continue;
        const { containerId, index, item, key, size } = row;
        const top = row.top - startOffset;
        const bottom = top + size;
        const full = top >= 0 && bottom <= scrollSize && bottom > top;
        const sizeVisible = full ? size : Math.min(bottom, scrollSize) - Math.max(top, 0);
        const percentVisible = size ? (full ? 100 : 100 * (sizeVisible / size)) : 0;
        const percentOfScroller = scrollSize > 0 ? 100 * (sizeVisible / scrollSize) : 0;
        const percent = full ? 100 : area != null ? percentOfScroller : percentVisible;
        const isViewable =
            scrollSize > 0 && (sizeVisible > 0 || (sizeVisible === 0 && allowsZeroCoverage)) && percent >= threshold;

        if (isViewable && timing) {
            const enteredAt = timing.since.get(key) ?? now;
            since!.set(key, enteredAt);
            const deadline = enteredAt + minimumViewTime;
            if (now < deadline) {
                nextDeadline = Math.min(nextDeadline ?? deadline, deadline);
                continue;
            }
        }
        if (publishAmounts) {
            const last = amounts.get(containerId);
            if (
                (!timing || isViewable || last) &&
                (!last ||
                    last.index !== index ||
                    last.item !== item ||
                    last.key !== key ||
                    last.isViewable !== isViewable ||
                    last.sizeVisible !== sizeVisible ||
                    last.size !== size ||
                    last.scrollSize !== scrollSize)
            ) {
                const amount = {
                    containerId,
                    index,
                    isViewable,
                    item,
                    key,
                    percentOfScroller,
                    percentVisible,
                    scrollSize,
                    size,
                    sizeVisible,
                };
                amounts.set(containerId, amount);
                notify(ctx.mapViewabilityAmountCallbacks, containerId, amount);
            }
        }
        if (isViewable) {
            const token = { containerId, index, isViewable, item, key };
            viewableItems.push(token);
            if (!previous.delete(key)) entered.push(token);
        }
    }

    if (timing) {
        timing.since = since!;
        if (nextDeadline !== timing.deadline || (nextDeadline !== undefined && !state.scheduledWork.has(timerKey))) {
            state.scheduledWork.cancel(timerKey);
            timing.deadline = nextDeadline;
            if (nextDeadline !== undefined && Number.isFinite(nextDeadline)) {
                state.scheduledWork.timeout(
                    () => {
                        if (current.minimumViewTime !== timing) return;
                        timing.deadline = undefined;
                        const pairs = state.viewabilityConfigCallbackPairs;
                        const latest = pairs ? pairs.find((p) => p.viewabilityConfig.id === configId) : pair;
                        if (latest && hasViewabilityConsumers(ctx, pairs ?? [latest])) {
                            publishViewability(
                                ctx,
                                latest,
                                current,
                                readRows(ctx, current.start, current.end),
                                state.scrollLength,
                                pairs ? latest === pairs[pairs.length - 1] : publishAmounts,
                            );
                        }
                    },
                    Math.min(2147483647, Math.max(0, nextDeadline - now)),
                    timerKey,
                );
            }
        }
    }

    current.viewableItems = viewableItems;
    if (!previous.size && !entered.length) return;
    // A key outside this range has exited, even at a zero-coverage boundary.
    const changed: ViewToken[] = [];
    const data = state.indexedData;
    for (const token of previous.values()) {
        const index = state.indexByKey.get(token.key);
        const item = index === undefined ? undefined : data.getItem(index);
        changed.push({ ...token, index: index ?? token.index, isViewable: false, item: item ?? token.item });
    }
    for (const token of entered) changed.push(token);
    for (const token of changed) publishViewabilityToken(ctx, configId, token);
    onViewableItemsChanged?.({ changed, end, endBuffered, start, startBuffered, viewableItems });
}

export function clearViewabilityAmount(ctx: StateContext, token: ViewAmountToken) {
    ctx.mapViewabilityAmountValues.delete(token.containerId);
    notify(ctx.mapViewabilityAmountCallbacks, token.containerId, {
        ...token,
        isViewable: false,
        percentOfScroller: 0,
        percentVisible: 0,
        sizeVisible: -1,
    });
}

function notify<K, T>(map: Map<K, Set<(token: T) => void>>, key: K, value: T) {
    const listeners = map.get(key);
    if (listeners) for (const callback of listeners) callback(value);
}

export function viewabilityKey(id: number, configId: string) {
    return `${id}:${configId}`;
}

export function publishViewabilityToken(ctx: StateContext, configId: string, token: ViewToken) {
    const key = viewabilityKey(token.containerId, configId);
    ctx.mapViewabilityValues.set(key, token);
    notify(ctx.mapViewabilityCallbacks, key, token);
}

export function areViewabilityConfigsEqual(a: ViewabilityConfig | undefined, b: ViewabilityConfig | undefined) {
    return (
        a?.id === b?.id &&
        a?.itemVisiblePercentThreshold === b?.itemVisiblePercentThreshold &&
        a?.minimumViewTime === b?.minimumViewTime &&
        a?.startOffset === b?.startOffset &&
        a?.viewAreaCoveragePercentThreshold === b?.viewAreaCoveragePercentThreshold &&
        a?.waitForInteraction === b?.waitForInteraction
    );
}

export function resetViewabilityTimers(ctx: StateContext) {
    for (const [configId, value] of ctx.mapViewabilityConfigStates) {
        value.minimumViewTime = undefined;
        ctx.state.scheduledWork.cancel(`viewability:${configId}`);
    }
}

export function clearViewability(ctx: StateContext) {
    resetViewabilityTimers(ctx);
    ctx.mapViewabilityConfigStates.clear();
    ctx.mapViewabilityValues.clear();
    ctx.mapViewabilityAmountValues.clear();
}
