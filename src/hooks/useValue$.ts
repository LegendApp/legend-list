import { useLayoutEffect, useRef } from "react";

import { useAnimatedValue } from "@/hooks/useAnimatedValue";
import type { ListenerType, StateContext } from "@/state/state";
import { listen$, peek$, useListContext } from "@/state/state";

export function useValue$(
    key: ListenerType,
    params?: {
        getValue?: (value: number) => number;
    },
) {
    const { getValue } = params || {};
    const { live: ctx, render } = useListContext();
    const getNewValue = (from: StateContext) => {
        const value = peek$(from, key);
        return (getValue ? getValue(value) : value) ?? 0;
    };
    const initialValue = getNewValue(render);
    const animValue = useAnimatedValue(initialValue);
    const lastValue = useRef(initialValue);
    useLayoutEffect(() => {
        const syncCurrentValue = () => {
            const nextValue = getNewValue(ctx);
            if (lastValue.current !== nextValue) {
                lastValue.current = nextValue;
                animValue.setValue(nextValue);
            }
        };
        const unsubscribe = listen$(ctx, key, syncCurrentValue);
        syncCurrentValue();
        return unsubscribe;
    }, [animValue, ctx, key]);

    return animValue;
}
