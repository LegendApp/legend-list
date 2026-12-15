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
import { hasViewabilityConsumers, requestViewabilityRecalculation, resetViewabilityTimers } from "@/core/viewability";
import { useLatestRef } from "@/hooks/useLatestRef";
import * as slotSignal from "@/state/slotSignals";
import { listen$, peek$, useArr$, useSelector$, useStateContext } from "@/state/state";
import type {
    AdaptiveRender,
    LegendListRecyclingState,
    ViewabilityAmountCallback,
    ViewabilityCallback,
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

function scheduleViewabilityConfigWarning(
    ctx: ReturnType<typeof useStateContext>,
    hookName: "useViewability" | "useViewabilityAmount",
    configId?: string,
) {
    let cancelled = false;

    Promise.resolve().then(() => {
        const viewabilityConfigCallbackPairs = ctx.state?.viewabilityConfigCallbackPairs;
        if (!cancelled && ctx.state) {
            if (!viewabilityConfigCallbackPairs?.length) {
                warnDevOnce(
                    `${hookName}-missing-viewability-config`,
                    `${hookName} requires viewability to be configured on the owning LegendList. Add viewabilityConfig with a visibility threshold.`,
                );
            } else if (
                hookName === "useViewability" &&
                !viewabilityConfigCallbackPairs.some((pair) => pair.viewabilityConfig.id === (configId ?? ""))
            ) {
                const configDescription = configId ? ` for configId "${configId}"` : "";
                warnDevOnce(
                    `${hookName}-missing-viewability-config-${configId ?? "default"}`,
                    `${hookName}${configDescription} requires a matching viewabilityConfig.id on the owning LegendList. Add an id to viewabilityConfig and pass the same id to useViewability.`,
                );
            }
        }
    });

    return () => {
        cancelled = true;
    };
}

export function useAdaptiveRender(): AdaptiveRender {
    const mode = useSelector$("adaptiveRender");
    return mode;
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

export function useViewability<ItemT = any>(callback: ViewabilityCallback<ItemT>, configId?: string) {
    const ctx = useStateContext();
    const containerContext = useContextContainer();

    const callbackRef = useLatestRef(callback);
    const containerId = containerContext?.containerId;

    useEffect(() => {
        // Fail gracefully if used outside context
        if (containerId === undefined) {
            return;
        }

        const key = containerId + (configId ?? "");
        const hadConsumers = hasViewabilityConsumers(ctx);
        ctx.mapViewabilityCallbacks.set(key, (nextValue) => callbackRef.current(nextValue));
        // An earlier sibling may have calculated visibility after this row rendered
        // but before its effect subscribed. Replay the current snapshot at subscription.
        const value = ctx.mapViewabilityValues.get(key);
        if (value) callbackRef.current(value);
        const cancelConfigWarning = IS_DEV
            ? scheduleViewabilityConfigWarning(ctx, "useViewability", configId)
            : undefined;
        if (!hadConsumers) {
            resetViewabilityTimers(ctx);
            requestViewabilityRecalculation(ctx);
        }

        return () => {
            cancelConfigWarning?.();
            ctx.mapViewabilityCallbacks.delete(key);
        };
    }, [ctx, callbackRef, configId, containerId]);
}

export function useViewabilityAmount<ItemT = any>(callback: ViewabilityAmountCallback<ItemT>) {
    const ctx = useStateContext();
    const containerContext = useContextContainer();

    const callbackRef = useLatestRef(callback);
    const containerId = containerContext?.containerId;

    useEffect(() => {
        // Fail gracefully if used outside context
        if (containerId === undefined) {
            return;
        }

        const hadConsumers = hasViewabilityConsumers(ctx);
        ctx.mapViewabilityAmountCallbacks.set(containerId, (nextValue) => callbackRef.current(nextValue));
        const value = ctx.mapViewabilityAmountValues.get(containerId);
        if (value) callbackRef.current(value);
        const cancelConfigWarning = IS_DEV ? scheduleViewabilityConfigWarning(ctx, "useViewabilityAmount") : undefined;
        if (!hadConsumers) {
            resetViewabilityTimers(ctx);
            requestViewabilityRecalculation(ctx);
        }

        return () => {
            cancelConfigWarning?.();
            ctx.mapViewabilityAmountCallbacks.delete(containerId);
        };
    }, [ctx, callbackRef, containerId]);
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
