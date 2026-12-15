import {
    createContext,
    type SetStateAction,
    useCallback,
    useContext,
    useEffect,
    useLayoutEffect,
    useMemo,
    useReducer,
    useRef,
} from "react";

import { IsNewArchitecture } from "@/constants-platform";
import {
    clearViewability,
    hasViewabilityConsumers,
    requestViewabilityRecalculation,
    viewabilityKey,
} from "@/core/viewability";
import { useLatestRef } from "@/hooks/useLatestRef";
import * as slotSignal from "@/state/slotSignals";
import {
    listen$,
    peek$,
    type StateContext,
    subscribeToKey,
    useArr$,
    useSelector$,
    useStateContext,
} from "@/state/state";
import type {
    AdaptiveRender,
    LegendListRecyclingState,
    ViewabilityAmountCallback,
    ViewabilityCallback,
    ViewToken,
} from "@/types.base";
import { IS_DEV } from "@/utils/devEnvironment";
import { isFunction, isNullOrUndefined, warnDevOnce } from "@/utils/helpers";

export interface ContextContainerType {
    containerId: number;
    triggerLayout: () => void;
}

export const ContextContainer = createContext<ContextContainerType | null>(null);
const NO_CONTAINER_ID = -1;

function useContextContainer(): ContextContainerType | null {
    return useContext(ContextContainer);
}

function scheduleViewabilityConfigWarning(ctx: StateContext, configId?: string) {
    let cancelled = false;
    Promise.resolve().then(() => {
        if (cancelled || !ctx.state) return;
        const pairs = ctx.state.viewabilityConfigCallbackPairs;
        const name = configId === undefined ? "useViewabilityAmount" : "useViewability";
        if (!pairs?.length) {
            warnDevOnce(
                `${name}-missing-viewability-config`,
                `${name} requires viewability to be configured on the owning LegendList. Add viewabilityConfig with a visibility threshold.`,
            );
        } else if (configId !== undefined && !pairs.some((pair) => pair.viewabilityConfig.id === configId)) {
            const description = configId ? ` for configId "${configId}"` : "";
            warnDevOnce(
                `useViewability-missing-viewability-config-${configId}`,
                `useViewability${description} requires a matching viewabilityConfig.id on the owning LegendList. Add an id to viewabilityConfig and pass the same id to useViewability.`,
            );
        }
    });
    return () => {
        cancelled = true;
    };
}

export function useAdaptiveRender(): AdaptiveRender {
    return useSelector$("adaptiveRender");
}

export function useAdaptiveRenderChange(callback: (mode: AdaptiveRender) => void) {
    const ctx = useStateContext();
    const callbackRef = useLatestRef(callback);

    useLayoutEffect(() => {
        let mode = peek$(ctx, "adaptiveRender");
        return listen$(ctx, "adaptiveRender", (nextMode) => {
            if (mode !== nextMode) {
                mode = nextMode;
                callbackRef.current(nextMode);
            }
        });
    }, [ctx]);
}

export function useViewability<ItemT = any>(callback: ViewabilityCallback<ItemT>, configId = "") {
    useRowViewability(
        callback,
        (ctx, id, notify) => [
            subscribeToKey(ctx.mapViewabilityCallbacks, viewabilityKey(id, configId), notify),
            ctx.mapViewabilityConfigStates.get(configId)?.byContainer[id],
        ],
        configId,
    );
}

export function useViewabilityAmount<ItemT = any>(callback: ViewabilityAmountCallback<ItemT>) {
    useRowViewability(callback, (ctx, id, notify) => [
        subscribeToKey(ctx.mapViewabilityAmountCallbacks, id, notify),
        ctx.mapViewabilityAmountValues.get(id),
    ]);
}

function useRowViewability<T extends ViewToken>(
    callback: (value: T) => void,
    listen: (ctx: StateContext, id: number, notify: (value: T) => void) => [() => void, T | undefined],
    configId?: string,
) {
    const ctx = useStateContext();
    const id = useContextContainer()?.containerId;
    const callbackRef = useLatestRef(callback);
    useEffect(() => {
        if (id === undefined) return;
        const hadConsumers = hasViewabilityConsumers(ctx);
        // A sibling may already have calculated visibility before this effect ran.
        const [unsubscribe, value] = listen(ctx, id, (next) => callbackRef.current(next));
        if (value && peek$(ctx, slotSignal.key(value.containerId)) === value.key) callbackRef.current(value);
        const cancel = IS_DEV ? scheduleViewabilityConfigWarning(ctx, configId) : undefined;
        if (!hadConsumers) requestViewabilityRecalculation(ctx);
        return () => {
            cancel?.();
            unsubscribe();
            if (!hasViewabilityConsumers(ctx)) clearViewability(ctx);
        };
    }, [ctx, callbackRef, id, configId]);
}

export function useRecyclingEffect(effect: (info: LegendListRecyclingState<unknown>) => void | (() => void)) {
    const container = useContextContainer();
    const id = container?.containerId ?? NO_CONTAINER_ID;
    const [key, index, item] = useArr$([slotSignal.key(id), slotSignal.index(id), slotSignal.data(id)]);
    const ready = !!container && key !== undefined && index !== undefined;
    const previous = useRef<{ key: string; index: number; item: unknown } | undefined>(undefined);

    // Keep the cleanup for the lifetime of the assignment. Same-key moves
    // still update the details passed to the next recycling callback.
    useEffect(() => {
        const prev = previous.current;
        if (ready && prev && prev.key !== key) {
            return effect({ index, item, prevIndex: prev.index, prevItem: prev.item });
        }
    }, [ready, key]);
    useEffect(() => {
        previous.current = ready ? { index, item, key } : undefined;
    }, [ready, key, index, item]);
}

export function useRecyclingState<ItemT>(valueOrFun: ((info: LegendListRecyclingState<ItemT>) => ItemT) | ItemT) {
    const containerContext = useContextContainer();
    const ctx = useStateContext();
    const id = containerContext?.containerId ?? NO_CONTAINER_ID;
    const key = useSelector$(slotSignal.key(id));
    // Only a change of key resets local state. Read the other signals on
    // assignment and keep this instance distinct if the key later returns.
    const owner = useMemo(() => {
        if (!isFunction(valueOrFun)) return { value: valueOrFun };
        const index = containerContext && key !== undefined ? peek$(ctx, slotSignal.index(id)) : undefined;
        const value =
            index === undefined
                ? (valueOrFun as () => ItemT)()
                : valueOrFun({
                      index,
                      item: peek$(ctx, slotSignal.data(id)),
                      prevIndex: undefined,
                      prevItem: undefined,
                  });
        return { value: value as ItemT };
    }, [ctx, id, key]);

    type Edit<T> = { owner: typeof owner; value: T };
    const [edit, dispatch] = useReducer((prev: Edit<ItemT> | null, update: Edit<SetStateAction<ItemT>> | null) => {
        if (!update) return null;
        if (update.owner !== owner) return prev;
        const current = prev?.owner === owner ? prev.value : owner.value;
        const next = isFunction(update.value) ? update.value(current) : update.value;
        return Object.is(current, next) ? prev : { owner, value: next as ItemT };
    }, null);

    // Only explicitly edited rows have state to release on recycling.
    if (edit && edit.owner !== owner) dispatch(null);
    const triggerLayout = containerContext?.triggerLayout;
    const setState = useCallback(
        (value: SetStateAction<ItemT>) => {
            if (triggerLayout) {
                dispatch({ owner, value });
                triggerLayout();
            }
        },
        [owner, triggerLayout],
    );

    return [edit?.owner === owner ? edit.value : owner.value, setState] as const;
}

export function useIsLastItem(): boolean {
    const containerContext = useContextContainer();
    const containerId = containerContext?.containerId ?? NO_CONTAINER_ID;
    const itemKey = useSelector$(slotSignal.key(containerId));

    const isLast = useSelector$("lastItemKeys", (lastItemKeys) => {
        // Fail gracefully if used outside context
        if (containerContext && !isNullOrUndefined(itemKey)) {
            return lastItemKeys?.includes(itemKey) || false;
        }
        return false;
    });

    return isLast;
}

export function useListScrollSize(): { width: number; height: number } {
    const scrollSize = useSelector$("scrollSize");
    return scrollSize;
}

const noop = () => {};
export function useSyncLayout() {
    const containerContext = useContextContainer();
    return IsNewArchitecture && containerContext ? containerContext.triggerLayout : noop;
}
