import * as React from "react";
import { useSyncExternalStore } from "use-sync-external-store/shim";

import type { DoScrollToParams } from "@/core/doScrollParams";
import { type AnimatedValue, createAnimatedValue } from "@/platform/Animated";
import type { LooseView } from "@/platform/scrollview-types";
import type {
    ColumnWrapperStyle,
    ScrollToEndOptions,
    ViewAmountToken,
    ViewabilityAmountCallback,
    ViewabilityCallback,
    ViewToken,
} from "@/types.base";
import type { InternalScrollTarget, InternalState, MaintainVisibleContentPositionNormalized } from "@/types.internal";

// This is an implementation of a simple state management system, inspired by Legend State.
// It stores values and listeners in Maps, with peek$ and set$ functions to get and set values.
// The set$ function also triggers the listeners.
//
// This is definitely not general purpose and has one big optimization/caveat: use$ is only ever called
// once for each unique name. So we don't need to manage a Set of listeners or dispose them,
// which saves needing useEffect hooks or managing listeners in a Set.

export type ListenerType = keyof ListenerTypeValueMap;

export type LegendListListenerType = Extract<
    ListenerType,
    | "activeStickyIndex"
    | "anchoredEndSpaceSize"
    | "footerSize"
    | "headerSize"
    | "isFollowingEnd"
    | "isAtEnd"
    | "isAtStart"
    | "isNearEnd"
    | "isNearStart"
    | "isWithinMaintainScrollAtEndThreshold"
    | "adaptiveRender"
    | "lastItemKeys"
    | "lastPositionUpdate"
    | "numContainers"
    | "numContainersPooled"
    | "otherAxisSize"
    | "readyToRender"
    | "snapToOffsets"
    | "totalSize"
>;

export type ListenerTypeValueMap = {
    activeStickyIndex: number;
    alignItemsAtEndPadding: number;
    anchoredEndSpaceSize: number;
    containerLayoutEpoch: number;
    debugComputedScroll: number;
    debugRawScroll: number;
    extraData: any;
    footerSize: number;
    headerSize: number;
    isFollowingEnd: boolean;
    isAtEnd: boolean;
    isAtStart: boolean;
    isNearEnd: boolean;
    isNearStart: boolean;
    isWithinMaintainScrollAtEndThreshold: boolean;
    lastItemKeys: string[];
    lastPositionUpdate: number;
    maintainVisibleContentPosition: MaintainVisibleContentPositionNormalized;
    numColumns: number;
    numContainers: number;
    numContainersPooled: number;
    otherAxisSize: number;
    readyToRender: boolean;
    isScrollActive: boolean;
    scrollAdjust: number;
    scrollAdjustPending: number;
    scrollAdjustUserOffset: number;
    scrollSize: { width: number; height: number };
    snapToOffsets: number[];
    stickySettle: number;
    stylePaddingTop: number;
    totalSize: number;
    adaptiveRender: "normal" | "light";
    [key: `containerColumn${number}`]: number;
    [key: `containerDataVersion${number}`]: number;
    [key: `containerItemData${number}`]: any;
    [key: `containerItemIndex${number}`]: number;
    [key: `containerItemKey${number}`]: string;
    [key: `containerLayoutReady${number}`]: boolean;
    [key: `containerPosition${number}`]: number;
    [key: `containerSpan${number}`]: number;
};

export interface ViewabilityState {
    end: number;
    endBuffered: number;
    start: number;
    startBuffered: number;
    viewableItems: ViewToken[];
    minimumViewTime?: {
        dataSource: object | undefined;
        dataKey: InternalState["props"]["dataKey"];
        since: Map<string, number>;
        deadline?: number;
    };
}

export interface StateContext {
    animatedScrollY: AnimatedValue;
    columnWrapperStyle: ColumnWrapperStyle | undefined;
    containerLayoutTriggers: Map<number, () => void>;
    contextNum: number; // For debug checking that it's the right context
    listeners: Map<ListenerType, Set<(value: any) => void>>;
    mapViewabilityCallbacks: Map<string, ViewabilityCallback>;
    mapViewabilityValues: Map<string, ViewToken>;
    mapViewabilityAmountCallbacks: Map<number, ViewabilityAmountCallback>;
    mapViewabilityAmountValues: Map<number, ViewAmountToken>;
    mapViewabilityConfigStates: Map<string, ViewabilityState>;
    pendingContainerIds: Set<number> | null | undefined;
    // Rows skipped by a layout pass while the list was hidden; see measureRowsSkippedWhileHidden.
    hiddenRowContainerIds?: Set<number>;
    positionListeners: Map<string, Set<(value: any) => void>>;
    state: InternalState;
    scrollAxisGap: number;
    clearTemporaryScrollAdjust?: () => void;
    // Late-bound by LegendList so lower-level scroll modules can call back up without import cycles.
    doMaintainScrollAtEnd?: () => boolean;
    doScrollTo?: (params: DoScrollToParams) => void;
    interruptUserScroll?: () => void;
    scrollTo?: (params: InternalScrollTarget) => void;
    scrollToEnd?: (options?: ScrollToEndOptions) => boolean;
    onStickyScroll?: (offset: number) => void;
    syncStickyOffset?: (offset: number) => void;
    values: Map<ListenerType, any>;
    viewRefs: Map<number, React.RefObject<LooseView | null>>;
}

const ContextState = React.createContext<StateContext | null>(null);
type ContainerStyle = Pick<StateContext, "columnWrapperStyle" | "animatedScrollY"> &
    Pick<
        InternalState["props"],
        | "contentContainerAlignItems"
        | "contentExtentComponentInternal"
        | "horizontal"
        | "positionComponentInternal"
        | "rtl"
        | "showImmediately"
        | "stickyHeaderIndicesSet"
    > & { anchoredEndSpace: boolean };
export const ContainerStyleContext = React.createContext<ContainerStyle | undefined>(undefined);
const SIGNAL_NAMES_SEPARATOR = "\0";
type NonEmptySignalNames = readonly [ListenerType, ...ListenerType[]];

let contextNum = 0;

function createStateContext(): StateContext {
    return {
        animatedScrollY: createAnimatedValue(0),
        columnWrapperStyle: undefined,
        containerLayoutTriggers: new Map<number, () => void>(),
        contextNum: contextNum++,
        listeners: new Map(),
        mapViewabilityAmountCallbacks: new Map<number, ViewabilityAmountCallback>(),
        mapViewabilityAmountValues: new Map<number, ViewAmountToken>(),
        mapViewabilityCallbacks: new Map<string, ViewabilityCallback>(),
        mapViewabilityConfigStates: new Map(),
        mapViewabilityValues: new Map<string, ViewToken>(),
        pendingContainerIds: undefined,
        positionListeners: new Map(),
        scrollAxisGap: 0,
        state: undefined as any,
        values: new Map<ListenerType, any>([
            ["alignItemsAtEndPadding", 0],
            ["containerLayoutEpoch", 0],
            ["stylePaddingTop", 0],
            ["headerSize", 0],
            ["numContainers", 0],
            ["activeStickyIndex", -1],
            ["isAtEnd", false],
            ["isAtStart", false],
            ["isNearEnd", false],
            ["isNearStart", false],
            ["isWithinMaintainScrollAtEndThreshold", false],
            ["adaptiveRender", "normal"],
            ["totalSize", 0],
            ["scrollAdjustPending", 0],
        ]),
        viewRefs: new Map<number, React.RefObject<LooseView | null>>(),
    };
}

export function useListState() {
    const [value] = React.useState(() => {
        const live = createStateContext();
        return { context: { live, render: live }, isEmpty: false };
    });
    return value;
}

export function StateProvider({ children }: { children: React.ReactNode }) {
    return <ContextState.Provider value={useListState().context}>{children}</ContextState.Provider>;
}

export function useStateContext() {
    return useListContext().live;
}

export function useListContext() {
    return React.useContext(ContextState)!;
}

function createSignalStore(ctx: StateContext | null, names: readonly ListenerType[]) {
    let snapshot: any[] = [];
    return {
        get: () => {
            if (!ctx) return snapshot;
            // React can read before subscribing or before deferred listeners run.
            // Copy only when a value changes and preserve all prior snapshots.
            let next = snapshot;
            for (let i = 0; i < names.length; i++) {
                const value = peek$(ctx, names[i]);
                if (i >= snapshot.length || !Object.is(value, snapshot[i])) {
                    if (next === snapshot) next = snapshot.slice();
                    next[i] = value;
                }
            }
            snapshot = next;
            return snapshot;
        },
        subscribe: (cb: () => void) => {
            if (!ctx) return () => {};
            for (const name of names) addListener(ctx, name, cb);
            return () => {
                for (const name of names) ctx.listeners.get(name)?.delete(cb);
            };
        },
    };
}

function addListener(ctx: StateContext, name: ListenerType, cb: (value: any) => void) {
    let subscribers = ctx.listeners.get(name);
    if (!subscribers) {
        subscribers = new Set();
        ctx.listeners.set(name, subscribers);
    }
    subscribers.add(cb);
    return subscribers;
}

export function listen$<T extends ListenerType>(
    ctx: StateContext,
    signalName: T,
    cb: (value: ListenerTypeValueMap[T]) => void,
): () => void {
    const subscribers = addListener(ctx, signalName, cb);
    return () => subscribers.delete(cb);
}

// Function to get value based on ListenerType without requiring generic type
export function peek$<T extends ListenerType>(
    ctx: Pick<StateContext, "values">,
    signalName: T,
): ListenerTypeValueMap[T] {
    const { values } = ctx;
    return values.get(signalName);
}

// Listeners that set$ collects instead of calling, so the caller can call each one once.
export type DeferredListeners = Map<(value: any) => void, any>;

export function set$<T extends ListenerType>(
    ctx: StateContext,
    signalName: T,
    value: ListenerTypeValueMap[T] | undefined,
    deferred?: DeferredListeners,
) {
    const { listeners, values } = ctx;
    if (!Object.is(values.get(signalName), value)) {
        values.set(signalName, value);
        const setListeners = listeners.get(signalName);
        if (setListeners) {
            for (const listener of setListeners) {
                if (deferred) {
                    deferred.set(listener, value);
                } else {
                    listener(value);
                }
            }
        }
    }
}

export function listenPosition$(ctx: StateContext, key: string, cb: (value: number) => void) {
    const { positionListeners } = ctx;
    let listeners = positionListeners.get(key);
    if (!listeners) {
        listeners = new Set();
        positionListeners.set(key, listeners);
    }
    listeners.add(cb);

    return () => {
        if (listeners.delete(cb) && !listeners.size) {
            positionListeners.delete(key);
            ctx.state.layoutStoreRuntime?.positionListenerOffsets?.delete(key);
        }
    };
}

export function notifyPosition$(ctx: StateContext, key: string, offset: number | undefined) {
    const listeners = ctx.positionListeners.get(key);
    if (!listeners) return;
    const runtime = ctx.state.layoutStoreRuntime;
    if (runtime) {
        if (offset === undefined) {
            runtime.positionListenerOffsets?.delete(key);
        } else {
            runtime.positionListenerOffsets ??= new Map();
            const offsets = runtime.positionListenerOffsets;
            if (offsets.get(key) === offset) return;
            offsets.set(key, offset);
        }
    }
    for (const listener of listeners) listener(offset);
}

export function useArr$<T extends NonEmptySignalNames>(signalNames: T): { [K in keyof T]: ListenerTypeValueMap[T[K]] };
export function useArr$(signalNames: NonEmptySignalNames) {
    const ctx = React.useContext(ContextState);
    const key = signalNames.join(SIGNAL_NAMES_SEPARATOR);
    const { subscribe, get } = React.useMemo(
        () => createSignalStore(ctx, key.split(SIGNAL_NAMES_SEPARATOR) as ListenerType[]),
        [ctx, key],
    );
    return useSyncExternalStore(subscribe, get, get);
}

export function useSelector$<T extends ListenerType>(signalName: T): ListenerTypeValueMap[T];
export function useSelector$<T extends ListenerType, R>(
    signalName: T,
    selector: (value: ListenerTypeValueMap[T]) => R,
): R;
export function useSelector$<T extends ListenerType, R>(
    signalName: T,
    selector?: (value: ListenerTypeValueMap[T]) => R,
) {
    const ctx = React.useContext(ContextState);
    const { get, subscribe } = React.useMemo(
        () => ({
            get: () => ctx?.values.get(signalName),
            subscribe: (cb: () => void) => (ctx ? listen$(ctx, signalName, cb) : () => {}),
        }),
        [ctx, signalName],
    );
    const read = selector ? () => selector(get()) : get;
    return useSyncExternalStore(subscribe, read, read);
}
