import type * as React from "react";
import { Animated, type ScrollView } from "react-native";

import type { Controls } from "./Controls";
import { finite, max, min } from "./math";
import { useLayoutEffect, useMemo, useReducer } from "./reactHooks";
import { nativeOffset } from "./window.native";

type Offset = Animated.Value & { __onAnimatedValueUpdateReceived?: (value: number) => void };
type Binding = { detach(): void };
const animation = Animated as typeof Animated & {
    attachNativeEvent?(target: unknown, event: string, mapping: object[]): Binding;
};

/** A header pins from `start` for `distance`. A bounded pin returns inline after `release`. */
export type Pin = { start: number; distance: number; release?: number; reverseOrigin?: number };

type Lifecycle = { connect(): void; scroll(raw: number): void; settle(): void; stop(): void };
export type StickyDriver =
    | (Lifecycle & { Header: React.ComponentType<any> })
    | (Lifecycle & { current(): number; offset: Offset; refresh(): void });

// All mounted headers share one event binding. Their transforms run while JS is busy recycling.
// An adapter header instead pins itself on the scroll host and needs no binding.
export function useNativeSticky<T>(
    controls: Controls<T>,
    host: React.RefObject<React.ComponentRef<typeof ScrollView> | null>,
    horizontal: boolean,
    Header?: React.ComponentType<any>,
) {
    const attach = animation.attachNativeEvent;
    const [epoch, commit] = useReducer((n) => n + 1, 0);
    const enabled = !!controls.view.headers?.next.size;
    const driver = useMemo((): StickyDriver | undefined => {
        if (!enabled || (!Header && !attach)) return;
        if (Header) return { connect() {}, Header, scroll() {}, settle() {}, stop() {} };
        let value = nativeOffset(controls, controls.observed ?? controls.view.scroll);
        const offset: Offset = new Animated.Value(value);
        let target: unknown;
        let binding: Binding | undefined;
        let last: number | undefined;
        let stale = false;
        let timer: ReturnType<typeof setTimeout> | undefined;
        function copy(raw: number) {
            if (offset.__onAnimatedValueUpdateReceived) offset.__onAnimatedValueUpdateReceived(raw);
            else offset.setValue(raw);
            value = raw;
            stale = false;
        }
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
            copy(last);
            last = undefined;
            commit();
        }
        return {
            connect,
            /** The offset the native driver has applied. */
            current: () => last ?? value,
            offset,
            // Animated derives a new curve's first transform from its JS value. Copy the
            // last event once before a header renders while the native driver moves it.
            refresh() {
                if (stale && last !== undefined && offset.__onAnimatedValueUpdateReceived) copy(last);
            },
            scroll(raw: number) {
                if (!finite(raw)) return;
                if (connect() || !binding) {
                    offset.setValue(raw);
                    value = raw;
                }
                last = raw;
                stale = true;
                clearTimeout(timer);
                timer = setTimeout(settle, 110);
            },
            settle,
            stop,
        };
    }, [enabled, controls, host, horizontal, attach, Header]);
    useLayoutEffect(() => {
        controls.view.nativeSticky = !!driver;
        driver?.connect();
    });
    useLayoutEffect(() => driver?.stop, [driver]);
    return { driver, epoch };
}

// How far past its pin start the offset is, in the direction the header pins.
function progress({ start, reverseOrigin }: Pin, scroll: number) {
    return reverseOrigin === undefined ? scroll - start : reverseOrigin - start - scroll;
}

export function pinAt(pin: Pin, scroll: number) {
    const { distance, release, reverseOrigin } = pin;
    if (distance <= 0) return 0;
    const p = progress(pin, scroll);
    const translation = min(distance, max(0, p));
    if (reverseOrigin !== undefined) return -translation;
    return release !== undefined && p > release ? translation * max(0, release + 1 - p) : translation;
}

// Both curves share a slope only while each one is pinned.
function pinned(pin: Pin, scroll: number) {
    const p = progress(pin, scroll);
    return p >= 0 && p < pin.distance;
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

export function stickyTranslation(offset: Animated.Value, pin: Pin) {
    const { start, distance, release, reverseOrigin } = pin;
    if (distance <= 0) return 0;
    const right = finite(distance) ? "clamp" : "extend";
    const d = finite(distance) ? distance : 1;
    if (reverseOrigin !== undefined) {
        const edge = reverseOrigin - start;
        return offset.interpolate({
            extrapolateLeft: right,
            extrapolateRight: "clamp",
            inputRange: [edge - d, edge],
            outputRange: [-d, 0],
        });
    }
    if (release !== undefined && finite(distance))
        // Return a pushed header inline once it has left the viewport.
        return offset.interpolate({
            extrapolateLeft: "clamp",
            extrapolateRight: "clamp",
            inputRange: [start, start + d, start + release, start + release + 1],
            outputRange: [0, d, d, 0],
        });
    return offset.interpolate({
        extrapolateLeft: "clamp",
        extrapolateRight: right,
        inputRange: [start, start + d],
        outputRange: [0, d],
    });
}
