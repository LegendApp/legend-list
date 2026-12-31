import type * as React from "react";
import type { ScrollView } from "react-native";

import type { Controls } from "@/core/Controls";
import { nativeOffset } from "@/core/window.native";
import { useLayoutEffect, useMemo } from "@/hooks/reactHooks";
import { finite, max, min } from "@/utils/math";
import { ReactNative } from "./nativeHost";

type Offset = ReactNative.Animated.Value & { __onAnimatedValueUpdateReceived?: (value: number) => void };
type Binding = { detach(): void };
const animation = ReactNative.Animated as typeof ReactNative.Animated & {
    attachNativeEvent?(target: unknown, event: string, mapping: object[]): Binding;
};

/** A header pins from `start` for `distance`. A bounded pin returns inline after `release`. */
export type Pin = { start: number; distance: number; release?: number; reverseOrigin?: number };

type Lifecycle = { connect(): void; refresh(): void; scroll(raw: number): void; settle(): void; stop(): void };
export type StickyDriver =
    | (Partial<Lifecycle> & { Header: React.ComponentType<any> })
    | (Lifecycle & { current(): number; offset: Offset });

// All mounted headers share one event binding. Their transforms run while JS is busy recycling.
// An adapter header instead pins itself on the scroll host and needs no binding.
export function useNativeSticky<T>(
    controls: Controls<T>,
    host: React.RefObject<React.ComponentRef<typeof ScrollView> | null>,
    coordinate: "x" | "y",
    commit: () => void,
    Header?: React.ComponentType<any>,
) {
    const attach = animation.attachNativeEvent;
    const enabled = !!controls.view.headers?.next.size;
    const driver = useMemo((): StickyDriver | undefined => {
        if (!enabled || (!Header && !attach)) return;
        if (Header) return { Header };
        let value = nativeOffset(controls, controls.observed ?? controls.view.scroll);
        const offset: Offset = new ReactNative.Animated.Value(value);
        let target: unknown;
        let binding: Binding | undefined;
        let last: number | undefined;
        let replaced = false;
        let timer: ReturnType<typeof setTimeout> | undefined;
        function copy(raw: number, native?: boolean) {
            if (!native && offset.__onAnimatedValueUpdateReceived) offset.__onAnimatedValueUpdateReceived(raw);
            else offset.setValue(raw);
            value = raw;
        }
        function stop() {
            clearTimeout(timer);
            binding?.detach();
            last = target = binding = undefined;
        }
        function connect() {
            const node = host.current?.getScrollableNode?.();
            if (node === target) return false;
            stop();
            target = node;
            if (node != null)
                binding = attach!(node, "onScroll", [{ nativeEvent: { contentOffset: { [coordinate]: offset } } }]);
            return true;
        }
        function settle() {
            if (last === undefined) return;
            if (controls.active) {
                timer = setTimeout(settle, 100);
            } else {
                // Synchronize the JS value once for Fabric's next measure without overwriting a newer gesture.
                // Native can have applied this offset to a curve that was replaced while it moved.
                copy(last, replaced);
                last = undefined;
                replaced = false;
                commit();
            }
        }
        return {
            connect,
            // Animated derives a new curve's first transform from its JS value. Copy the
            // last event once before a header renders while the native driver moves it.
            current() {
                if (last !== undefined && last !== value && offset.__onAnimatedValueUpdateReceived) copy(last);
                return last ?? value;
            },
            /** The offset the native driver has applied. */
            offset,
            // iOS connects a new curve without evaluating it, and Fabric ignores the committed transform. If a
            // jump's only scroll event runs first, the header follows its old curve until the next scroll.
            refresh() {
                if (!binding) return;
                const { jump, scroll } = controls.view;
                replaced = true;
                // While native moves, wait for it to settle instead of sending an offset that it has passed.
                if (jump || last === undefined) copy(jump ? nativeOffset(controls, scroll) : value, true);
            },
            scroll(raw: number) {
                if (!finite(raw)) return;
                if (connect() || !binding) {
                    offset.setValue(raw);
                    value = raw;
                }
                last = raw;
                clearTimeout(timer);
                timer = setTimeout(settle, 110);
            },
            settle,
            stop,
        };
    }, [enabled, coordinate, Header]);
    useLayoutEffect(() => {
        controls.view.nativeSticky = !!driver;
        driver?.connect?.();
    });
    useLayoutEffect(() => driver?.stop, [driver]);
    return driver;
}

export function pinAt({ distance, release, start }: Pin, scroll: number) {
    const p = scroll - start;
    const translation = max(0, min(distance, p));
    return release !== undefined && p > release ? translation * max(0, release + 1 - p) : translation;
}

// Both curves share a slope only while each one is pinned.
function pinned({ distance, start }: Pin, scroll: number) {
    return scroll >= start && scroll - start < distance;
}

/**
 * Fabric can keep the previous native transform until the next scroll event.
 * Returns the layout correction that keeps the old curve aligned with the new one
 * at the applied offset. In motion the correction only holds while both are pinned.
 */
export function stickyShift(
    prior: { pin: Pin; shift: number } | undefined,
    pin: Pin,
    scroll: number,
    gesture: boolean,
    programmatic: boolean,
) {
    // An RTL host can change coordinate systems between curves. Only align forward curves.
    if (!prior || pin.reverseOrigin !== undefined || prior.pin.reverseOrigin !== undefined) return 0;
    if (programmatic) return gesture ? 0 : prior.shift;
    if (gesture && !(pinned(prior.pin, scroll) && pinned(pin, scroll))) return prior.shift;
    return prior.shift + pinAt(pin, scroll) - pinAt(prior.pin, scroll);
}

export function stickyTranslation(offset: ReactNative.Animated.Value, pin: Pin) {
    const { start, distance, release, reverseOrigin } = pin;
    if (distance <= 0) return 0;
    const bounded = finite(distance);
    const right = bounded ? "clamp" : "extend";
    const d = bounded ? distance : 1;
    if (reverseOrigin !== undefined)
        return offset.interpolate({
            extrapolateLeft: right,
            extrapolateRight: "clamp",
            inputRange: [reverseOrigin - start - d, reverseOrigin - start],
            outputRange: [-d, 0],
        });
    // Return a pushed header inline once it has left the viewport.
    const exit = release !== undefined && bounded;
    return offset.interpolate({
        extrapolateLeft: "clamp",
        extrapolateRight: right,
        inputRange: [start, start + d, ...(exit ? [start + release, start + release + 1] : [])],
        outputRange: [0, d, ...(exit ? [d, 0] : [])],
    });
}
