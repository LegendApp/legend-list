import * as React from "react";

import type {
    AdaptiveRender,
    LegendListRecyclingState,
    ViewabilityAmountCallback,
    ViewabilityCallback,
} from "@/types.base";
import type { Controls } from "./Controls";

export const Context = React.createContext<{
    controls: Controls<any>;
    identity: string;
    index: number;
    item: unknown;
    last: boolean;
    width: number;
    height: number;
} | null>(null);

export function useIsLastItem() {
    return !!React.useContext(Context)?.last;
}
export function useListScrollSize() {
    const { width = 0, height = 0 } = React.useContext(Context) ?? {};
    return { height, width };
}
const noop = () => {};
export function useSyncLayout() {
    return React.useContext(Context)?.controls.sync ?? noop;
}
function useAssignment() {
    const current = React.useContext(Context);
    const prior = React.useRef<typeof current>(null);
    const info = React.useMemo(
        () => ({
            index: current?.index ?? -1,
            item: current?.item,
            prevIndex: prior.current?.index,
            prevItem: prior.current?.item,
        }),
        [current?.identity],
    );
    React.useLayoutEffect(() => {
        prior.current = current;
    });
    return { current, info };
}
export function useRecyclingState<T>(initial: T | ((info: LegendListRecyclingState<T>) => T)) {
    const { info, current } = useAssignment();
    const owner = React.useMemo(
        () => ({
            initial:
                typeof initial === "function"
                    ? (initial as (assignment?: LegendListRecyclingState<T>) => T)(
                          current ? (info as LegendListRecyclingState<T>) : undefined,
                      )
                    : initial,
        }),
        [info],
    );
    const [edit, set] = React.useState<{ owner: typeof owner; value: T }>();
    if (edit && edit.owner !== owner) set(undefined);
    const sync = useSyncLayout();
    const update = React.useCallback(
        (action: React.SetStateAction<T>) => {
            set((prev) => ({
                owner,
                value:
                    typeof action === "function"
                        ? (action as (value: T) => T)(prev?.owner === owner ? prev.value : owner.initial)
                        : action,
            }));
            sync();
        },
        [owner, sync],
    );
    return [edit?.owner === owner ? edit.value : owner.initial, update] as const;
}
export function useRecyclingEffect(effect: (info: LegendListRecyclingState<unknown>) => void | (() => void)) {
    const { info, current } = useAssignment();
    React.useEffect(() => (current ? effect(info) : undefined), [info]);
}

function useRowObserver(callback: ViewabilityAmountCallback, id?: string) {
    const row = React.useContext(Context);
    const latest = React.useRef(callback);
    React.useLayoutEffect(() => {
        latest.current = callback;
    });
    React.useLayoutEffect(() => {
        if (!row) return;
        const events = row.controls.events;
        const observer = {
            id,
            key: row.identity,
            notify: (token: Parameters<typeof callback>[0]) => latest.current(token),
        };
        events.observers.add(observer);
        return () => {
            events.observers.delete(observer);
        };
    }, [row?.controls, row?.identity, id]);
}
export function useViewability<T = any>(callback: ViewabilityCallback<T>, configId = "") {
    useRowObserver(callback, configId);
}
export function useViewabilityAmount<T = any>(callback: ViewabilityAmountCallback<T>) {
    useRowObserver(callback);
}
export function useAdaptiveRenderChange(callback: (mode: AdaptiveRender) => void) {
    const controls = React.useContext(Context)?.controls;
    React.useLayoutEffect(() => controls?.watch(() => controls.mode, callback), [controls, callback]);
}
export function useAdaptiveRender(): AdaptiveRender {
    const row = React.useContext(Context);
    const [mode, set] = React.useState(row?.controls.mode ?? "normal");
    useAdaptiveRenderChange(set);
    return mode;
}
