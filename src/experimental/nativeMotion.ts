import { AccessibilityInfo, type NativeScrollEvent } from "react-native";

import type { Controls } from "./Controls";

export function nativeMotion<T>(controls: Controls<T>, horizontal: boolean) {
    const v = controls.view;
    const axis = horizontal ? "width" : "height";
    let reader = false;
    let sample: { y: number; length: number; size: number; epoch: number } | undefined;
    let last = -Infinity;
    let direction = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let delay = 0;

    function reset() {
        clearTimeout(timer);
        delay = 0;
        controls.active = false;
        v.deferred = undefined;
        sample = undefined;
        last = -Infinity;
    }
    function settle() {
        const pending = v.deferred;
        reset();
        if (!pending || !controls.props.maintainScrollAtEnd) return;
        v.intent = v.nearEnd(pending.growth) || undefined;
        if (pending.growth && v.intent) {
            const mode = controls.props.maintainScrollAtEnd;
            void controls.ref.scrollToEnd({ animated: typeof mode === "object" && mode.animated === true });
        }
    }
    function wait(ms: number) {
        clearTimeout(timer);
        delay = ms;
        timer = setTimeout(settle, ms);
    }
    return {
        drag() {
            reset();
            controls.gesture(false);
            v.intent = undefined;
            controls.active = true;
            v.deferred = { growth: 0 };
        },
        momentum() {
            controls.active = true;
            wait(500);
        },
        mount() {
            let requested = true;
            const subscription = AccessibilityInfo.addEventListener("screenReaderChanged", (enabled) => {
                requested = false;
                reader = enabled;
                sample = undefined;
                last = -Infinity;
            });
            void AccessibilityInfo.isScreenReaderEnabled().then((enabled) => {
                if (requested) reader = enabled;
            });
            return () => {
                requested = false;
                subscription.remove();
                reset();
            };
        },
        release() {
            if (v.deferred) wait(100);
        },
        reset,
        scroll(y: number, e: NativeScrollEvent) {
            if (delay) wait(delay);
            if (!reader || controls.active || controls.moving || (v.landing && performance.now() < v.landing.expires)) {
                sample = undefined;
                return;
            }
            const prev = sample;
            const length = e.contentSize[axis],
                size = e.layoutMeasurement[axis],
                epoch = controls.adjustments;
            sample = { epoch, length, size, y };
            if (
                !prev ||
                prev.epoch !== epoch ||
                prev.length !== length ||
                prev.size !== size ||
                Math.abs(y - prev.y) <= 1
            )
                return;
            const now = performance.now();
            const sign = Math.sign(y - prev.y);
            if (sign !== direction || now - last > 250) controls.gesture(sign < 0);
            direction = sign;
            last = now;
        },
        settle,
    };
}
