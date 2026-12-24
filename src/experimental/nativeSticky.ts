import type * as React from "react";
import { Animated, type ScrollView } from "react-native";

import type { Controls } from "./Controls";
import { isFiniteNumber, max, min } from "./math";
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
    | (Partial<Lifecycle> & { Header: React.ComponentType<any> })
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
        if (Header) return { Header };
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
                if (!isFiniteNumber(raw)) return;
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
        driver?.connect?.();
    });
    useLayoutEffect(() => driver?.stop, [driver]);
    return { driver, epoch };
}

// The translation a forward pin applies at this offset.
export function pinAt({ distance, release, start }: Pin, scroll: number) {
    if (distance <= 0) return 0;
    const p = scroll - start;
    const translation = min(distance, max(0, p));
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
    if (gesture && !(pinned(prior.pin, scroll) && pinned(pin, scroll))) return 0;
    return prior.shift + pinAt(pin, scroll) - pinAt(prior.pin, scroll);
}

export function stickyTranslation(offset: Animated.Value, pin: Pin) {
    const { start, distance, release, reverseOrigin } = pin;
    if (distance <= 0) return 0;
    const finite = isFiniteNumber(distance);
    const d = finite ? distance : 1;
    const reverse = reverseOrigin !== undefined;
    const edge = reverse ? reverseOrigin - start : start;
    const inputRange = reverse ? [edge - d, edge] : [start, start + d];
    const outputRange = reverse ? [-d, 0] : [0, d];
    // Return a pushed header inline once it has left the viewport.
    if (!reverse && finite && release !== undefined) {
        inputRange.push(start + release, start + release + 1);
        outputRange.push(d, 0);
    }
    return offset.interpolate({
        extrapolateLeft: reverse && !finite ? "extend" : "clamp",
        extrapolateRight: !reverse && !finite ? "extend" : "clamp",
        inputRange,
        outputRange,
    });
}
