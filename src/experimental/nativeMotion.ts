import {
    AccessibilityInfo,
    type NativeScrollEvent,
    type NativeSyntheticEvent,
    Platform,
    type ScrollViewProps,
} from "react-native";

import type { Controls } from "./Controls";
import type { Target } from "./Viewport";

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
    let followFrame: number | undefined;

    const android = Platform.OS === "android";
    let fling = false;
    let reported = 0;
    let extent = Infinity;
    let unmountedOffset: number | undefined;
    let retry: number | undefined;
    let release: ReturnType<typeof setTimeout> | undefined;
    function clearWrite() {
        if (release === undefined) return;
        clearTimeout(release);
        release = undefined;
        if (retry !== undefined) cancelAnimationFrame(retry);
        retry = unmountedOffset = undefined;
        v.endWrite = false;
    }
    function send(y: number) {
        if (v.jump?.waitingForSize) {
            v.jump.waitingForSize = false;
            v.request = undefined;
        }
        const projected =
            Platform.OS === "ios" && !controls.active && v.jump && Math.abs(y - v.jump.origin) >= v.height;
        controls.expectOffset(y, projected ? send : undefined);
        controls.host?.current?.scrollTo({ [horizontal ? "x" : "y"]: controls.nativeOffset(y), animated: false });
    }
    // Keep a measured start hidden until the native scroll view reaches the corrected offset.
    let reveal: (() => void) | undefined;
    let startup: number | undefined;
    function waitForInitial(show: () => void, seed?: number) {
        const start = Date.now();
        let ticks = 0;
        let goal = v.scroll;
        function check() {
            if (v.scroll !== goal) {
                ticks = 0;
                goal = v.scroll;
            }
            ticks++;
            const seeded = seed === goal && ticks >= 2 && controls.observed === undefined;
            if (!v.landing?.initial || !v.scroll || seeded || Date.now() - start >= 450) reveal?.();
            else {
                if (android && ticks === 3) send(Math.max(0, goal - 1));
                if (ticks === 4) send(goal);
                startup = requestAnimationFrame(check);
            }
        }
        function clear() {
            if (startup !== undefined) cancelAnimationFrame(startup);
            startup = undefined;
            reveal = undefined;
        }
        reveal = () => {
            clear();
            show();
        };
        startup = requestAnimationFrame(check);
        return clear;
    }
    function fits(y: number) {
        // Android includes mounted keyboard padding in its measured extent.
        return y + v.height <= extent + (android ? 0 : (v.inputs.outside ?? 0)) + 1;
    }
    function write(y: number) {
        if (v.jump?.waitingForSize && unmountedOffset === y) return;
        clearWrite();
        if (v.fling) return;
        const beyond = !fits(y) && v.motionOffset === undefined;
        if (beyond) {
            unmountedOffset = y;
            v.endWrite = !!v.inputs.maintainScrollAtEnd && v.intent === true;
            release = setTimeout(() => {
                const missed = unmountedOffset;
                clearWrite();
                if (android && missed === v.scroll) send(missed);
            }, 450);
            if (android) {
                if (v.jump) v.jump.waitingForSize = true;
                return;
            }
            // iOS applies the first write when the extent arrives in this same frame.
            if (v.endWrite)
                retry = requestAnimationFrame(() => {
                    retry = undefined;
                });
        }
        send(y);
    }
    function mountedSize(size: number) {
        extent = size;
        if (unmountedOffset !== undefined && fits(unmountedOffset) && retry === undefined) {
            retry = requestAnimationFrame(() => {
                const y = unmountedOffset;
                retry = undefined;
                if (y !== undefined && fits(y)) {
                    unmountedOffset = undefined;
                    if (v.scroll === y) send(y);
                }
            });
        }
    }
    function drive(target: Target, animated: boolean): boolean {
        // The Android animator outlives an instant scrollTo. Wait for its final receipt.
        if (android && fling && !animated) {
            const resume = () => {
                if (fling && Date.now() - reported < 500) controls.animation = requestAnimationFrame(resume);
                else {
                    fling = false;
                    controls.animation = undefined;
                    controls.land(target);
                }
            };
            controls.animation = requestAnimationFrame(resume);
            return true;
        }
        if (!animated) return "offset" in target && !!controls.scrollWithin?.(target.offset);
        if (!controls.host?.current?.scrollTo) return false;
        clearWrite();
        if (android && "end" in target && extent < v.frame.total - 1) {
            const start = Date.now();
            const resume = () => {
                if (extent < v.frame.total - 1 && Date.now() - start < 500)
                    controls.animation = requestAnimationFrame(resume);
                else {
                    extent = Math.max(extent, v.frame.total);
                    drive(target, true);
                }
            };
            controls.animation = requestAnimationFrame(resume);
            return true;
        }
        const from = v.scroll;
        let generation = v.generation;
        function destination() {
            if (generation !== v.generation && "index" in target && "key" in target && typeof target.key === "string") {
                target = { ...target, index: v.geometry.index(target.key) ?? target.index };
                generation = v.generation;
            }
            return Math.min(Math.max(0, v.frame.total - v.height), Math.max(v.minOffset, v.destination(target)));
        }
        const goal = destination();
        const screens = Math.abs(goal - from) / v.height;
        if (
            !android ||
            (screens <= 6 && !callbacks().onProgrammaticMomentumInternal && !v.inputs.stickyHeaderIndices?.length)
        ) {
            let commanded = goal;
            let arrival = controls.observed ?? from;
            let since = Date.now();
            let elapsed = 0;
            let retries = 0;
            let prior = 0;
            function issue(to: number) {
                v.fling = target;
                commanded = to;
                elapsed = 0;
                reported = since = Date.now();
                fling = true;
                controls.host?.current?.scrollTo({
                    [horizontal ? "x" : "y"]: controls.nativeOffset(to),
                    animated: true,
                });
            }
            function check(time: number) {
                elapsed += prior ? time - prior : 16;
                prior = time;
                const to = destination();
                const y = controls.observed ?? arrival;
                if (arrival !== y) {
                    arrival = y;
                    since = reported;
                    elapsed = 0;
                }
                const idle = Math.max(elapsed, Date.now() - since);
                const delta = Math.abs(y - to);
                if (
                    delta < 0.01 ||
                    (!fling && delta <= 1) ||
                    (idle >= 64 && delta <= 0.5) ||
                    (idle >= 500 && ((retries > 0 && idle >= 1000) || delta < 2))
                ) {
                    fling = false;
                    controls.cancel();
                    return;
                }
                if (
                    (to !== commanded && (to === 0 || Math.abs(y - commanded) < 1)) ||
                    idle >= (delta <= 1 ? 96 : retries ? 1000 : 500)
                ) {
                    if (retries++ < 2) issue(to);
                    else {
                        fling = false;
                        controls.cancel();
                        return;
                    }
                }
                controls.animation = requestAnimationFrame(check);
            }
            if ("index" in target || ("end" in target && !android)) {
                controls.animation = requestAnimationFrame(() => {
                    controls.animation = requestAnimationFrame(check);
                    issue("end" in target ? Math.min(goal, destination()) : destination());
                });
            } else {
                controls.animation = requestAnimationFrame(check);
                if (v.scroll !== controls.lastOffset) controls.afterCommit = () => issue(destination());
                else issue(goal);
            }
            return true;
        }
        // Bound the distance between two issued frames, even after a delayed frame or retarget.
        controls.motionStart = from;
        v.motionOffset = controls.observed ?? from;
        let previousTime = 0;
        let position = from;
        let progress = 0;
        let landed: number | undefined;
        const duration = Math.max(15, Math.min(90, Math.ceil((Math.PI * screens) / 3))) * 16;
        function step(now: number) {
            const dt = now - previousTime;
            const ready = previousTime > 0;
            previousTime = now;
            controls.animation = requestAnimationFrame(step);
            if (!ready) return;
            const to = destination();
            const limit = v.height * (dt > 24 ? 3 : 1.5);
            progress = Math.min(1, progress + Math.max(1, dt) / duration);
            if (Math.abs(to - position) > 90 * v.height) {
                position = to - Math.sign(to - position) * v.height;
                progress = 1;
            } else if (progress < 1 || Math.abs(to - position) > limit) {
                const next = from + ((to - from) * (1 - Math.cos(progress * Math.PI))) / 2;
                position += Math.max(-limit, Math.min(limit, next - position));
            } else {
                if (position === to && landed !== undefined) {
                    if (Math.abs(v.motionOffset! - to) < 1 || now - landed >= 500) {
                        controls.cancel();
                        // Drop the extra rows kept while native events were behind.
                        controls.publish(v.update({ observed: v.scroll }));
                    }
                    return;
                }
                landed = now;
                position = to;
            }
            controls.publish(v.update({ target: { offset: position } }));
        }
        controls.animation = requestAnimationFrame(step);
        return true;
    }
    function clearTimers() {
        clearTimeout(timer);
        if (followFrame !== undefined) cancelAnimationFrame(followFrame);
        followFrame = undefined;
    }
    function reset() {
        clearTimers();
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
            followFrame = requestAnimationFrame(() => {
                followFrame = undefined;
                const mode = controls.props.maintainScrollAtEnd;
                if (mode && v.intent && !controls.active && !controls.moving)
                    void controls.ref.scrollToEnd({ animated: typeof mode === "object" && mode.animated === true });
            });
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
            fling = false;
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
            // Suspense disconnects layout effects without discarding the reader's gesture.
            if (delay) wait(100);
            controls.drive = drive;
            controls.cancelWrite = () => {
                clearWrite();
                reveal?.();
            };
            controls.nativeWrite = write;
            let requested = true;
            let mounted = true;
            // Frame-by-frame Android scrollTo calls have no native fling to report.
            if (android)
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
                controls.drive = undefined;
                controls.cancelWrite = controls.nativeWrite = undefined;
                clearWrite();
                controls.finishMotion = undefined;
                receipt = undefined;
                subscription.remove();
                clearTimers();
            };
        },
        mountedSize,
        release() {
            if (v.deferred) wait(100);
        },
        scroll(y: number, event: ScrollEvent) {
            if (reveal) {
                if (Math.abs(y - v.scroll) >= 1) return true;
                reveal();
            }
            if (v.jump?.waitingForSize) return true;
            if (fling) reported = Date.now();
            if ((unmountedOffset !== undefined || v.endWrite) && Math.abs(y - v.scroll) < 1) clearWrite();
            if (v.motionOffset !== undefined) v.motionOffset = y;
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
        settle(y: number) {
            fling = false;
            if (Number.isFinite(y)) controls.observed = y;
            settle();
        },
        toTop() {
            const reportedByReader = direction < 0 && !!sample && sample.y <= v.minOffset && last !== -Infinity;
            reset();
            if (!reportedByReader) controls.gesture();
        },
        waitForInitial,
    };
}
