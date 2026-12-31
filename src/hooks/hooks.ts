import type * as React from "react";

import type { Controls } from "@/core/Controls";
import { subscribeRow } from "@/core/Events";
import type { Row } from "@/core/Viewport";
import { diagnostics } from "@/core/validation";
import { isWeb } from "@/platform/host";
import type {
    AdaptiveRender,
    LegendListRecyclingState,
    ViewabilityAmountCallback,
    ViewabilityCallback,
} from "@/types.base";
import {
    createContext,
    useCallback,
    useContext,
    useEffect,
    useLayoutEffect,
    useMemo,
    useRef,
    useState,
} from "./reactHooks";

type Owner = { controls: Controls<any>; size: { width: number; height: number } };
type RowOwner = Owner & { identity: string; index: number; item: unknown; last: boolean };
const emptySize = { height: 0, width: 0 };
export const Context = createContext<Owner | RowOwner | null>(null);

export function useRow() {
    const owner = useContext(Context);
    return owner && "identity" in owner ? owner : null;
}

export function useIsLastItem() {
    return !!useRow()?.last;
}
export function useListScrollSize() {
    return useContext(Context)?.size ?? emptySize;
}
// Only useSyncLayout and useRecyclingState request extra DOM measurements.
function queueMeasurements<T>(controls: Controls<T>) {
    const requested = new Set<string>();
    const ticket = requestAnimationFrame(() => {
        controls.measure = controls.cancelMeasure = undefined;
        const current = controls.view.frame;
        const measurements: [Row<T>, number][] = [];
        for (const row of current.rows) if (requested.has(row.key)) controls.readRow?.(measurements, row);
        controls.measureRows(current, measurements);
    });
    controls.measure = (key) => requested.add(key);
    controls.cancelMeasure = () => {
        cancelAnimationFrame(ticket);
        controls.measure = controls.cancelMeasure = undefined;
    };
}
function useMeasureRow(row: RowOwner | null) {
    const controls = row?.controls;
    const key = row?.identity;
    return useCallback(() => {
        if (!controls || key === undefined) return;
        if (isWeb && controls.readRow && !controls.measure) queueMeasurements(controls);
        controls.measure?.(key);
    }, [controls, key]);
}
export function useSyncLayout() {
    return useMeasureRow(useRow());
}
export function useRecyclingState<T>(initial: T | ((info: LegendListRecyclingState<T>) => T)) {
    const row = useRow();
    const owner = useMemo(() => {
        if (typeof initial !== "function") return { initial };
        const initialize = initial as (assignment?: LegendListRecyclingState<T>) => T;
        return {
            initial: row
                ? initialize({ index: row.index, item: row.item as T, prevIndex: undefined, prevItem: undefined })
                : initialize(),
        };
    }, [row?.identity]);
    const live = useRef(owner);
    useLayoutEffect(() => {
        live.current = owner;
    }, [owner]);
    const [edit, set] = useState<{ owner: typeof owner; value: T }>();
    if (edit && edit.owner !== owner) set(undefined);
    const sync = useMeasureRow(row);
    const assigned = !!row;
    const update = useCallback(
        (action: React.SetStateAction<T>) => {
            if (!assigned || live.current !== owner) return;
            set((prev) => {
                if (live.current !== owner) return prev;
                const current = prev?.owner === owner ? prev.value : owner.initial;
                const value = typeof action === "function" ? (action as (previous: T) => T)(current) : action;
                return Object.is(value, current) ? prev : { owner, value };
            });
            sync();
        },
        [assigned, owner, sync],
    );
    return [edit?.owner === owner ? edit.value : owner.initial, update] as const;
}

/**
 * Runs on mount and when the row key or a dependency changes. Omit deps to run after every render.
 * Only a key change supplies prevItem and prevIndex.
 */
export function useRecyclingEffect(
    effect: (info: LegendListRecyclingState<unknown>) => void | (() => void),
    deps?: React.DependencyList,
) {
    const row = useRow();
    const previous = useRef<typeof row>(null);
    useEffect(
        () => {
            if (!row) return;
            const old = previous.current;
            const recycled = old?.identity === row.identity ? undefined : old;
            return effect({ index: row.index, item: row.item, prevIndex: recycled?.index, prevItem: recycled?.item });
        },
        deps && [row?.identity, ...deps],
    );
    // Keep the latest committed item even when the caller's dependencies did not change.
    useEffect(() => {
        previous.current = row;
    });
}

function useRowObserver(callback: ViewabilityAmountCallback, id?: string) {
    const row = useRow();
    const latest = useRef({ callback, identity: row?.identity });
    useLayoutEffect(() => {
        latest.current = { callback, identity: row?.identity };
        // A reassigned or unmounting row must not receive its previous item's tokens.
        return () => {
            latest.current.identity = undefined;
        };
    });
    useEffect(() => {
        if (!row) return;
        diagnostics?.observer(row.controls.props, id);
        const events = row.controls.events;
        const key = row.identity;
        const observer = {
            id,
            key,
            notify: (token: Parameters<typeof callback>[0]) => {
                if (latest.current.identity === key) latest.current.callback(token);
            },
        };
        return subscribeRow(events, observer);
    }, [row?.controls, row?.identity, id]);
}
export function useViewability<T = any>(callback: ViewabilityCallback<T>, configId = "") {
    useRowObserver(callback, configId);
}
export function useViewabilityAmount<T = any>(callback: ViewabilityAmountCallback<T>) {
    useRowObserver(callback);
}
export function useAdaptiveRenderChange(callback: (mode: AdaptiveRender) => void) {
    const controls = useContext(Context)?.controls;
    useLayoutEffect(() => controls?.watch(() => controls.mode, callback), [controls, callback]);
}
export function useAdaptiveRender(): AdaptiveRender {
    const row = useContext(Context);
    const [mode, set] = useState(row?.controls.mode ?? "normal");
    useAdaptiveRenderChange(set);
    return mode;
}
