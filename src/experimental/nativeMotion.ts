import { AccessibilityInfo, type NativeScrollEvent, type NativeSyntheticEvent, Platform } from "react-native";

import type { Controls } from "./Controls";
import { timestamp } from "./clock";
import { getOptions } from "./getOptions";
import { abs, finite, max, min } from "./math";
import type { Target } from "./Viewport";
import { previousJump, scrollTo } from "./window.native";

type ScrollEvent = NativeSyntheticEvent<NativeScrollEvent>;

function seekingStart<T>(c: Controls<T>) {
    return c.view.jump && c.awaitingOffset === 0 && c.props.onStartReached;
}

function arrived<T>(c: Controls<T>, offset: number) {
    const v = c.view;
    // Another jump can start before finishJump releases this one on the next frame.
    if (v.jump) {
        v.jump.origin = offset;
        v.jump.reported = undefined;
    }
    c.clearWait();
    if (c.waitForRows()) return;
    v.landing = undefined;
    if (c.moving) c.nextFrame(c.finishJump);
    else c.finishJump();
}

// A native scroll command can be acknowledged a frame or more after React committed its destination.
export function expectOffset<T>(c: Controls<T>, offset: number, retry?: (value: number) => void) {
    const v = c.view;
    if (!c.moving || c.animation !== undefined) return;
    const sent = v.jump?.sent;
    if (sent) {
        if (sent.length >= 32) sent.shift();
        sent.push(offset);
    }
    if (offset === c.observed) return arrived(c, offset);
    c.awaitingOffset = offset;
    // A lost native event must not block the caller or authorize a page load.
    if (seekingStart(c)) return c.setDeadline(100, c.resolve);
    if (retry && sent?.length === 1 && v.request && !("end" in v.request)) {
        // Fabric can drop the command during a destination commit. Only replay an unacknowledged jump.
        c.setDeadline(500, () => {
            if (v.scroll === offset) retry(offset);
            else c.finishJump();
        });
    } else c.setDeadline(500, c.finishJump);
}

export function acknowledge<T>(c: Controls<T>, offset: number, epsilon: number, extent = Infinity) {
    const { awaitingOffset, view } = c;
    const { jump, request } = view;
    const waiting = awaitingOffset !== undefined;
    if (!jump && !waiting) return false;
    const near = (y: number) => abs(offset - y) <= epsilon;
    // Until native applies a write it can still report where the jump began, or the fling that the jump interrupts.
    const before =
        jump && waiting && (near(jump.start) || (c.active && abs(offset - jump.start) < abs(offset - awaitingOffset)));
    // Native can report earlier writes even after acknowledging the last one in a batch.
    const earlier = before || jump?.sent.some((y, i, all) => (request || i < all.length - 1) && near(y));
    // A row can measure before the first receipt. That receipt has the previous size and isn't a clamp.
    const clamped =
        jump &&
        !(before || (earlier && view.landing)) &&
        extent < view.frame.total - epsilon &&
        near(extent - view.height);
    if (!clamped) {
        if (waiting && near(awaitingOffset)) {
            arrived(c, offset);
            return true;
        }
        if (jump && earlier) {
            if (before) jump.start = offset;
            // A late report after the landing changes nothing.
            if (request || waiting) {
                jump.reported = offset;
                // A superseded write can move the screen until the winning jump lands.
                if (jump.origin !== offset) {
                    jump.origin = offset;
                    if (offset !== previousJump(view)) c.publish(view.update({ refreshJump: true }));
                }
            }
            return true;
        }
        // The reader can move on while rows at the destination are still being measured. A repeat of the starting
        // offset can also be a late report. Accept it, but keep landing.
        if (!jump || near(jump.origin) || (!waiting ? request || near(jump.start) : c.moving && seekingStart(c)))
            return waiting;
    }
    c.cancel();
    return false;
}

export function nativeMotion<T>(controls: Controls<T>, horizontal: boolean) {
    const v = controls.view;
    const axis = horizontal ? "width" : "height";
    let reader = false;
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
        const projected = Platform.OS === "ios" && !controls.active && v.jump && abs(y - v.jump.origin) >= v.height;
        expectOffset(controls, y, projected ? send : undefined);
        scrollTo(controls, y);
    }
    // Keep a measured start hidden until the native scroll view reaches the corrected offset.
    let reveal: (() => void) | undefined;
    function waitForInitial(show: () => void, seed?: number) {
        const start = timestamp();
        let ticks = 0;
        let goal = v.scroll;
        function check() {
            if (v.scroll !== goal) {
                ticks = 0;
                goal = v.scroll;
            }
            ticks++;
            const end = v.inputs.initialScrollAtEnd && v.intent;
            // Fabric can drop the first end write while mounting the chat's content view.
            if (android && end && goal > 0 && controls.observed === undefined && fits(goal)) send(goal);
            const seeded = seed === goal && ticks >= 2 && controls.observed === undefined;
            // iOS can drop a followed end write and report the top inset before a retry lands.
            const landing = v.landing?.initial || (end && !android);
            if (!landing || !v.scroll || seeded || timestamp() - start >= 450) reveal?.();
            else {
                if (android && ticks === 3) send(max(0, goal - 1));
                if (ticks === 4) send(goal);
                startup = requestAnimationFrame(check);
            }
        }
        function clear() {
            cancelAnimationFrame(startup);
            reveal = undefined;
        }
        reveal = () => {
            clear();
            show();
        };
        let startup = requestAnimationFrame(check);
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
        if (!fits(y)) {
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
                    // Totals with the same rows can differ by rounding.
                    if (abs(v.scroll - y) < 0.01) send(y);
                }
            });
        }
    }
    function waitFor(pending: () => boolean, resume: () => void) {
        function check() {
            if (pending()) controls.nextFrame(check);
            else resume();
        }
        controls.nextFrame(check);
        return true;
    }
    let committed = v.scroll;
    let afterCommit: (() => void) | undefined;
    function drive(target: Target, animated: boolean, interrupted?: typeof v.jump): boolean {
        // Superseding a jump must preserve the physical window and outstanding writes.
        if (!animated && !interrupted) {
            // The Android animator outlives an instant scrollTo. Wait for its final receipt.
            if (android && fling)
                return waitFor(
                    () => fling && timestamp() - reported < 500,
                    () => {
                        fling = false;
                        controls.land(target);
                    },
                );
            if ("offset" in target && controls.scrollWithin?.(target.offset)) return true;
        }
        if (!controls.host?.current?.scrollTo) return false;
        if (!animated) {
            // Fabric can draw Android's destination before the controller receives the command.
            const { synchronous, ios } = v.inputs;
            if (!synchronous || (synchronous === true && !ios)) {
                const origin = controls.observed ?? v.scroll;
                v.jump = interrupted ?? { origin, sent: [], start: origin };
            }
            return false;
        }
        clearWrite();
        if (android && "end" in target && extent < v.frame.total - 1) {
            const start = timestamp();
            return waitFor(
                () => extent < v.frame.total - 1 && timestamp() - start < 500,
                () => {
                    extent = max(extent, v.frame.total);
                    drive(target, true);
                },
            );
        }
        const from = v.scroll;
        let generation = v.generation;
        function destination() {
            if (generation !== v.generation && "index" in target && "key" in target && typeof target.key === "string") {
                target = { ...target, index: v.geometry.index(target.key) ?? target.index };
                generation = v.generation;
            }
            return min(max(0, v.endOffset), max(v.minOffset, v.destination(target)));
        }
        const goal = destination();

        let commanded = goal;
        let arrival = controls.observed ?? from;
        let since = timestamp();
        let retries = 0;
        function issue(to: number) {
            v.fling = true;
            commanded = to;
            reported = since = timestamp();
            fling = true;
            scrollTo(controls, to, true);
        }
        function check() {
            const to = destination();
            const y = controls.observed ?? arrival;
            if (arrival !== y) {
                arrival = y;
                since = reported;
            }
            const idle = timestamp() - since;
            const delta = abs(y - to);
            const finished =
                delta < 0.01 ||
                (!fling && delta <= 1) ||
                (idle >= 64 && delta <= 0.5) ||
                (idle >= 500 && delta < 2) ||
                (retries > 0 && idle >= 1000);
            const needsRetry =
                (to !== commanded && (to === 0 || abs(y - commanded) < 1)) ||
                idle >= (delta <= 1 ? 96 : retries ? 1000 : 500);
            if (finished || (needsRetry && retries >= 2)) {
                fling = false;
                controls.cancel();
                return;
            }
            if (needsRetry) {
                retries++;
                issue(to);
            }
            controls.nextFrame(check);
        }
        // Android restarts its animator on every scrollTo. Measure the route before moving,
        // including short jumps that start at the current scroll position.
        const glide = android && (!("offset" in target) || !v.inputs.getFixedItemSize);
        let waits = 0;
        function prepareNextFrame() {
            controls.nextFrame(() => prepare(destination()));
        }
        function prepare(to: number) {
            const delta = to - v.scroll;
            const far = abs(delta) > 4 * v.height;
            if ((far || glide) && timestamp() - since < 500) {
                const step = Math.sign(delta) * v.height;
                const start = far ? to - 3 * step : v.scroll;
                // Without the controller UIKit can move before JS receives the first scroll event.
                const ahead = glide ? to : !android && !v.inputs.synchronous ? start + step : start;
                const margin = glide ? 1.5 * v.distance : 0;
                const top = max(0, min(start, ahead) - margin);
                const bottom = max(start, ahead) + v.height;
                const prepared = v.approach;
                if (prepared?.start !== start || prepared.top > top || prepared.bottom < bottom) {
                    afterCommit = prepareNextFrame;
                    controls.publish(v.update({ approach: { bottom, start, top } }));
                    return;
                }
                if (glide && waits++ < 6) {
                    const g = v.geometry;
                    const end = min(g.length - 1, g.at(max(0, bottom - v.leading)));
                    for (let i = g.at(max(0, top - v.leading)); i <= end; i++) {
                        if (g.known(i) === undefined) {
                            prepareNextFrame();
                            return;
                        }
                    }
                }
                if (far) scrollTo(controls, start);
                if (v.approach !== prepared) return;
            }
            controls.nextFrame(check);
            issue(to);
        }
        // A short animation can start immediately if the host has not supplied row sizes.
        const screens = glide && v.geometry.revision ? 1 : 4;
        if ((android || Platform.OS === "ios") && abs(goal - from) > screens * v.height) {
            prepare(goal);
        } else if ("index" in target || ("end" in target && !android)) {
            controls.nextFrame(() => {
                controls.nextFrame(check);
                issue("end" in target ? min(goal, destination()) : destination());
            });
        } else {
            controls.nextFrame(check);
            if (v.scroll !== committed) afterCommit = () => issue(destination());
            else issue(goal);
        }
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
        v.deferred = sample = undefined;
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
                    void controls.ref.scrollToEnd({ animated: !!getOptions(mode)?.animated });
            });
        }
    }
    function wait(ms: number) {
        clearTimeout(timer);
        delay = ms;
        timer = setTimeout(settle, ms);
    }
    const motion = {
        cancel() {
            afterCommit = undefined;
            clearWrite();
            reveal?.();
        },
        commit() {
            committed = v.scroll;
            if (v.jump || !afterCommit) return;
            const start = afterCommit;
            afterCommit = undefined;
            start();
        },
        drag() {
            reset();
            fling = false;
            controls.gesture(false);
            controls.events.prepare();
            v.intent = undefined;
            v.nativeEnd = false;
            controls.active = true;
            v.deferred = { growth: 0 };
        },
        drive,
        momentum() {
            controls.active = true;
            wait(500);
        },
        mount() {
            // Suspense disconnects layout effects without discarding the reader's gesture.
            if (delay) wait(100);
            controls.motion = motion;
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
                v.nativeEnd = false;
                controls.motion = undefined;
                clearWrite();
                subscription.remove();
                clearTimers();
            };
        },
        mountedSize,
        release() {
            if (v.deferred) wait(100);
        },
        scroll(y: number, event: ScrollEvent) {
            const distance = abs(y - v.scroll);
            if (
                android &&
                v.inputs?.dataSource &&
                v.inputs.nativeAnchor &&
                v.intent &&
                !controls.active &&
                !controls.moving
            ) {
                // Only shift an end position that actually reached the host. A receipt for an
                // earlier extent can arrive after the next streaming update has committed.
                if (distance < 1) v.nativeEnd = true;
                else if (v.nativeEnd && abs(y + v.height - event.nativeEvent.contentSize?.[axis]) < 1) return true;
            }
            const e = event.nativeEvent;
            const landing = v.landing && timestamp() < v.landing.expires;
            const atNativeEnd =
                distance >= 1 &&
                (reveal || landing) &&
                abs(y + e.layoutMeasurement?.[axis] - e.contentSize?.[axis]) < 1;
            if (reveal) {
                if (distance >= 1) {
                    // Fabric rounds to two-point steps above 2^24. Confirm the physical end
                    // before revealing, and keep the logical end for subsequent appends.
                    if (
                        v.inputs.ios &&
                        v.inputs.initialScrollAtEnd &&
                        v.scroll >= 2 ** 24 &&
                        distance < 2 &&
                        atNativeEnd
                    ) {
                        clearWrite();
                        reveal();
                    }
                    return true;
                }
                reveal();
            }
            // A late end event from the previous content size must not cancel initial alignment.
            if (
                v.inputs?.ios &&
                !v.inputs.horizontal &&
                landing &&
                v.landing?.initial &&
                !controls.active &&
                !controls.moving &&
                atNativeEnd &&
                abs(e.contentSize?.height - v.frame.total) >= 1 &&
                v.atEnd
            )
                return true;
            if (v.jump?.waitingForSize) return true;
            if (fling) reported = timestamp();
            if ((unmountedOffset !== undefined || v.endWrite) && distance < 1) clearWrite();
            if (delay) wait(delay);
            if (!reader || controls.active || controls.moving || landing) {
                sample = undefined;
                return;
            }
            const prev = sample;
            const length = e.contentSize[axis],
                size = e.layoutMeasurement[axis],
                epoch = controls.adjustments;
            sample = { epoch, length, size, y };
            if (!prev || prev.epoch !== epoch || prev.length !== length || prev.size !== size || abs(y - prev.y) <= 1)
                return;
            const now = timestamp();
            const sign = Math.sign(y - prev.y);
            if (sign !== direction || now - last > 250) controls.gesture(sign < 0);
            direction = sign;
            last = now;
        },
        settle(y: number) {
            fling = false;
            if (finite(y)) controls.observed = y;
            settle();
        },
        toTop() {
            const reportedByReader = direction < 0 && !!sample && sample.y <= v.minOffset && last !== -Infinity;
            reset();
            if (!reportedByReader) controls.gesture();
        },
        // AppKit can acknowledge the clamped end before a distant document supplies
        // wrapped heights. Let those updates correct the existing jump.
        waitForEndLayout: () =>
            Platform.OS === "macos" && !!v.inputs.dataSource && v.scroll >= 2 ** 22 && v.scroll === v.endOffset,
        waitForInitial,
        write,
    };
    return motion;
}
