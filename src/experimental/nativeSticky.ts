import * as React from "react";
import { Animated, type ScrollView } from "react-native";

import type { Controls } from "./Controls";

type Offset = Animated.Value & { __onAnimatedValueUpdateReceived?: (value: number) => void };
type Binding = { detach(): void };
const animation = Animated as typeof Animated & {
    attachNativeEvent?(target: unknown, event: string, mapping: object[]): Binding;
};

// All mounted headers share one event binding. Their transforms run while JS is busy recycling.
export function useNativeSticky<T>(
    controls: Controls<T>,
    host: React.RefObject<ScrollView | null>,
    indices: number[] | undefined,
    length: number,
    horizontal: boolean,
) {
    const attach = animation.attachNativeEvent;
    const next = React.useMemo(() => {
        if (!attach || !indices?.length) return;
        const headers = new Map<number, number>();
        let following = Infinity;
        for (let i = indices.length - 1; i >= 0; i--) {
            const index = indices[i];
            if (index >= 0 && index < length) {
                headers.set(index, following);
                following = index;
            }
        }
        return headers.size ? headers : undefined;
    }, [attach, indices, length]);
    const [epoch, commit] = React.useReducer((n) => n + 1, 0);
    const enabled = !!next;
    const driver = React.useMemo(() => {
        if (!enabled || !attach) return;
        const offset: Offset = new Animated.Value(controls.nativeOffset(controls.observed ?? controls.view.scroll));
        let target: unknown;
        let binding: Binding | undefined;
        let last: number | undefined;
        let timer: ReturnType<typeof setTimeout> | undefined;
        function stop() {
            clearTimeout(timer);
            last = timer = undefined;
            binding?.detach();
            target = binding = undefined;
        }
        function connect() {
            const node = host.current?.getScrollableNode?.();
            if (node === target) return false;
            stop();
            target = node;
            if (node != null)
                binding = attach!(node, "onScroll", [
                    { nativeEvent: { contentOffset: { [horizontal ? "x" : "y"]: offset } } },
                ]);
            return true;
        }
        function settle() {
            if (last === undefined) return;
            if (controls.active) {
                timer = setTimeout(settle, 100);
                return;
            }
            // Synchronize the JS value once for Fabric's next measure without overwriting a newer gesture.
            if (offset.__onAnimatedValueUpdateReceived) offset.__onAnimatedValueUpdateReceived(last);
            else offset.setValue(last);
            last = undefined;
            commit();
        }
        return {
            connect,
            offset,
            scroll(raw: number) {
                if (!Number.isFinite(raw)) return;
                if (connect() || !binding) offset.setValue(raw);
                last = raw;
                clearTimeout(timer);
                timer = setTimeout(settle, 110);
            },
            settle,
            stop,
        };
    }, [enabled, controls, host, horizontal, attach]);
    React.useLayoutEffect(() => {
        driver?.connect();
    });
    React.useLayoutEffect(() => driver?.stop, [driver]);
    if (driver && next) return { ...driver, epoch, next };
}

export function stickyTranslation(offset: Animated.Value, start: number, distance: number, reverseOrigin?: number) {
    if (distance <= 0) return 0;
    const right = Number.isFinite(distance) ? "clamp" : "extend";
    const d = Number.isFinite(distance) ? distance : 1;
    if (reverseOrigin !== undefined) {
        const edge = reverseOrigin - start;
        return offset.interpolate({
            extrapolateLeft: right,
            extrapolateRight: "clamp",
            inputRange: [edge - d, edge],
            outputRange: [-d, 0],
        });
    }
    return offset.interpolate({
        extrapolateLeft: "clamp",
        extrapolateRight: right,
        inputRange: [start, start + d],
        outputRange: [0, d],
    });
}
