import {
    AccessibilityInfo,
    type NativeScrollEvent,
    type NativeSyntheticEvent,
    Platform,
    type ScrollViewProps,
} from "react-native";

import type { Controls } from "./Controls";

type ScrollEvent = NativeSyntheticEvent<NativeScrollEvent>;
export type MotionProps = Pick<ScrollViewProps, "onMomentumScrollBegin" | "onMomentumScrollEnd"> & {
    onProgrammaticMomentumInternal?: (
        name: "onMomentumScrollBegin" | "onMomentumScrollEnd",
        event: NativeScrollEvent,
        readOffset?: boolean,
    ) => NativeScrollEvent | undefined;
};

export function nativeMotion<T>(controls: Controls<T>, horizontal: boolean) {
    const v = controls.view;
    const axis = horizontal ? "width" : "height";
    let reader = false;
    let receipt: ScrollEvent | undefined;
    const callbacks = () => controls.props as MotionProps;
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
            controls.events.prepare();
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
            let mounted = true;
            // Frame-by-frame Android scrollTo calls have no native fling to report.
            if (Platform.OS === "android")
                controls.finishMotion = () => {
                    const event = receipt;
                    receipt = undefined;
                    if (!event) return;
                    const pending = Math.abs(event.nativeEvent.contentOffset[horizontal ? "x" : "y"] - v.scroll) > 0.5;
                    queueMicrotask(() => {
                        if (!mounted) return;
                        const { onProgrammaticMomentumInternal: worklet, onMomentumScrollEnd: end } = callbacks();
                        const nativeEvent = worklet?.("onMomentumScrollEnd", event.nativeEvent, pending && !!end);
                        end?.(
                            nativeEvent
                                ? Object.assign(Object.create(Object.getPrototypeOf(event)), event, { nativeEvent })
                                : event,
                        );
                    });
                };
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
                mounted = false;
                controls.finishMotion = undefined;
                receipt = undefined;
                subscription.remove();
                reset();
            };
        },
        release() {
            if (v.deferred) wait(100);
        },
        reset,
        scroll(y: number, event: ScrollEvent) {
            const e = event.nativeEvent;
            const from = controls.motionStart;
            if (from !== undefined && controls.finishMotion && (receipt || Math.abs(y - from) > 0.5)) {
                const {
                    onProgrammaticMomentumInternal: worklet,
                    onMomentumScrollBegin: begin,
                    onMomentumScrollEnd: end,
                } = callbacks();
                if (worklet || begin || end) {
                    event.persist?.();
                    const first = !receipt;
                    receipt = event;
                    if (first) {
                        worklet?.("onMomentumScrollBegin", e);
                        begin?.(event);
                    }
                }
            }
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
