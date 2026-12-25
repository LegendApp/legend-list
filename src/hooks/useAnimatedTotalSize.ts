import { useLayoutEffect, useMemo } from "react";
import { Animated } from "react-native";

import { listen$, peek$, useStateContext } from "@/state/state";

export function useAnimatedTotalSize(enabled: boolean) {
    const ctx = useStateContext();
    const size = useMemo(() => {
        if (!enabled) return;
        const current = peek$(ctx, "totalSize") ?? 0;
        return { current, value: new Animated.Value(current) };
    }, [ctx, enabled]);

    useLayoutEffect(() => {
        if (!size) return;
        const sync = () => {
            const next = peek$(ctx, "totalSize") ?? 0;
            if (size.current !== next) {
                size.current = next;
                size.value.setValue(next);
            }
        };
        const unsubscribe = listen$(ctx, "totalSize", sync);
        sync();
        return unsubscribe;
    }, [ctx, size]);

    return size?.value;
}
