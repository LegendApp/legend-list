import type { NativeScrollEvent, NativeSyntheticEvent } from "react-native";

import type { Controls } from "./Controls";
import { cancelFrame, timestamp } from "./clock";
import { getOptions } from "./getOptions";
import { abs, max, min } from "./math";
import { ReactNative } from "./nativeHost";
import { endTarget, type IndexTarget, type Target } from "./Viewport";
import { sameValues } from "./validation";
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
    c.clear();
    if (c.waitForRows()) return;
    v.landing = undefined;
    if (c.moving) c.nextFrame(c.finishJump);
    else c.finishJump();
}

// A native scroll command can be acknowledged a frame or more after React committed its destination.
export function expectOffset<T>(c: Controls<T>, offset: number, retry?: (value: number) => void) {
    const v = c.view;
    // An animated scroll finishes with its glide. A correction before it doesn't.
    if (!c.moving || c.animation !== undefined || v.approach) return;
    const sent = v.jump?.sent;
    if (sent && sent.push(offset) > 32) sent.shift();
    // Native already shows this offset, unless it has yet to run an earlier write.
    if (offset === c.observed && abs((sent?.at(-2) ?? offset) - offset) < 1) return arrived(c, offset);
    c.awaitingOffset = offset;
    // A lost native event must not block the caller or authorize a page load.
    if (seekingStart(c)) return c.expire(100, c.resolve);
    // Fabric can drop the command during a destination commit. Only replay an unacknowledged jump.
    const replay = sent?.length === 1 && v.request && !("end" in v.request) && retry;
    c.expire(500, () => (replay && v.scroll === offset ? replay(offset) : c.finishJump()));
}

export function acknowledge<T>(c: Controls<T>, offset: number, epsilon: number, extent = Infinity) {
    const { awaitingOffset, view } = c;
    const { jump, late, request } = view;
    if (late) {
        late.held = false;
        // The stopped jump has landed under the reader's finger.
        if (abs(offset - late.sent.at(-1)!) < view.height) view.late = undefined;
    }
    const waiting = awaitingOffset !== undefined;
    if (!jump && !waiting) return false;
    const near = (y: number) => abs(offset - y) <= epsilon;
    // The glide that a pending jump interrupts can report any position on its way.
    const gliding = c.moving && waiting && jump?.glide;
    // A finger may have moved the screen since UIKit applied an earlier write.
    const from = (y: number) =>
        near(y) || (waiting && c.moving && c.active && abs(offset - y) < abs(offset - awaitingOffset));
    // No clamp is past the target, so a glide's position there predates the write.
    const before = jump && waiting && (from(jump.start) || (gliding && offset > awaitingOffset));
    // Native can report earlier writes even after acknowledging the last one in a batch.
    const earlier =
        before ||
        jump?.sent.some((y, i, all) => (request || i < all.length - 1) && (view.inputs.ios ? from(y) : near(y)));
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
        if (jump && (earlier || gliding)) {
            if (before) jump.start = offset;
            if (!request && !waiting) {
                // A late report must not replace the landed screen as the next jump's origin.
                c.observed = jump.origin;
            } else {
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
    let sample: { y: number; layout: number[] } | undefined;
    let last = 0;
    let direction = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let delay = 0;
    let followFrame: number | undefined;

    const android = ReactNative.Platform.OS === "android";
    // A native animation outlives the command that cancels it.
    const animating = () => !controls.active && delay > 0;
    let extent = Infinity;
    // The lowest total since native last reported its size.
    let lowest = Infinity;
    let sent = 0;
    let unmountedOffset: number | undefined;
    let retry: number | undefined;
    let release: ReturnType<typeof setTimeout> | undefined;
    function clearWrite() {
        clearTimeout(release);
        cancelFrame(retry);
        release = retry = unmountedOffset = undefined;
        v.endWrite = false;
    }
    function send(y: number) {
        if (v.jump?.waiting) {
            v.jump.waiting = false;
            v.request = undefined;
        }
        const projected =
            ReactNative.Platform.OS === "ios" && !controls.active && v.jump && abs(y - v.jump.origin) >= v.height;
        sent = y;
        expectOffset(controls, y, projected ? send : undefined);
        scrollTo(controls, y);
    }
    // Keep a measured start hidden until the native scroll view reaches the corrected offset.
    let reveal: (() => void) | undefined;
    let nudged = false;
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
            // Android can drop the mount offset on either axis, so wait for a scroll event.
            const seeded = !android && seed === goal && ticks >= 2 && controls.observed === undefined;
            // iOS can drop a followed end write and report the top inset before a retry lands.
            // Refreshed data ends the landing, but Android can still have dropped its write.
            // An animated scroll replaces the opening.
            const landing =
                v.landing?.initial || (android ? !v.inputs.initialScrollAtEnd && !v.glide && !v.approach : end);
            // Logical 0 is the native origin unless the list is inverted (horizontal RTL) and can scroll.
            const origin = !goal && (!android || !v.inputs.inverted || v.frame.total <= v.height + 1);
            // The offset can land while rows still fill the viewport from its end.
            const landed = controls.observed !== undefined && abs(controls.observed - goal) < 1;
            const done = !v.filling && (!landing || origin || seeded || landed);
            if (nudged) {
                nudged = false;
                send(goal);
            } else if (done || timestamp() - start >= 450) return reveal?.();
            else if (android && ticks === 3) {
                nudged = true;
                // Keep the nudge outside the one-point reveal tolerance after rounding.
                send(goal >= 2 ? goal - 2 : goal + 2);
            } else if (ticks === 4) send(goal);
            startup = requestAnimationFrame(check);
        }
        function clear() {
            cancelFrame(startup);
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
        // Android includes mounted keyboard padding in its measured extent, unless the scroll view owns it.
        const { anchoredEndSpaceOwnerInternal: owner, pendingContentInsetEndInternal: pending } = controls.props;
        const owned = owner === "scroll" && pending === undefined ? v.trailing : 0;
        return y + v.height <= extent + (android ? 0 : (v.inputs.outside ?? 0)) + owned + 1;
    }
    function write(y: number) {
        moved = true;
        if (v.jump?.waiting && unmountedOffset === y) return;
        clearWrite();
        if (v.fling) return;
        lowest = min(lowest, v.frame.total);
        if (android && fits(y) && y + v.height > lowest + 1) {
            // Android runs commands before the commits of the same frame, and a shorter commit among them
            // clamps the offset again. Write it once they have mounted.
            unmountedOffset = y;
            retry = requestAnimationFrame(() => {
                clearWrite();
                if (abs(v.scroll - y) < 0.01) send(y);
            });
            return;
        }
        if (!fits(y)) {
            unmountedOffset = y;
            v.endWrite = !!(v.inputs.maintainScrollAtEnd && v.intent);
            release = setTimeout(() => {
                const missed = unmountedOffset;
                clearWrite();
                if (android && missed === v.scroll) send(missed);
            }, 450);
            if (android) {
                if (v.jump) v.jump.waiting = true;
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
        lowest = v.frame.total;
        v.nativeSize = size;
        if (retry === undefined && unmountedOffset !== undefined && fits(unmountedOffset)) {
            retry = requestAnimationFrame(() => {
                // Clearing the write also cancels this frame. The anchor can have moved a followed end since.
                const y = v.endWrite && v.atEnd ? v.scroll : unmountedOffset!;
                retry = undefined;
                if (fits(y)) {
                    unmountedOffset = undefined;
                    // Totals with the same rows can differ by rounding.
                    if (abs(v.scroll - y) < 0.01) send(y);
                }
            });
        }
    }
    function waitFor(pending: () => boolean, resume: () => void) {
        controls.nextFrame(() => {
            if (pending()) waitFor(pending, resume);
            else resume();
        });
        return true;
    }
    // A page that loads during the glide moves the offset with the row that is there.
    function followOffset(offset: number): Target {
        const { generation } = v;
        let into: number;
        let row: IndexTarget;
        let followed: Target;
        return {
            get offset() {
                if (v.generation === generation) {
                    // Rows above can still measure, so another row can take this offset.
                    row = { index: v.geometry.at(offset - v.leading) };
                    into = offset - v.positionAtIndex(row.index);
                    followed = controls.follow(row);
                }
                return followed === row ? offset : into + v.positionAtIndex((followed as IndexTarget).index);
            },
        };
    }
    // The approach that React last committed.
    let mounted: typeof v.approach;
    function drive(target: Target, animated: boolean, interrupted?: typeof v.jump, pending?: number): boolean {
        // UIKit can add a bar's height to the inset without reporting it, so the list can't know the real top.
        // A host that can scroll past its content reaches the offset that the caller asked for.
        const above = "offset" in target ? -target.offset : "index" in target ? (target.viewOffset ?? 0) : 0;
        const overflows =
            above > 0 &&
            v.inputs.ios &&
            !horizontal &&
            controls.ref.getScrollResponder()?.props?.scrollToOverflowEnabled;
        // Keep the current offset valid until the next command leaves it.
        v.overflow = max(0, min(v.overflow, -v.scroll), overflows ? above : 0);
        // Superseding a jump must preserve the physical window and outstanding writes.
        if (!animated && !interrupted && pending === undefined) {
            // The Android animator outlives an instant scrollTo. Wait for its final receipt.
            // Android also runs a command before it mounts a shift, which would then move the destination.
            // The first scroll event with the new rows clears beforeShift.
            let waits = 0;
            const busy = () => animating() || (v.beforeShift !== undefined && waits++ < 12);
            if (android && busy()) return waitFor(busy, () => controls.land(target));
            // Mounted rows can still wait for their extent. Then only a tracked jump keeps the queued write.
            if ("offset" in target && (!android || fits(target.offset)) && controls.scrollWithin?.(target.offset))
                return true;
        }
        if (!controls.host?.current?.scrollTo) return false;
        if (!animated) {
            // Fabric can draw the destination rows before native applies the command. Keep the rows on screen until then.
            if (v.inputs.synchronous !== "macos") {
                const origin = controls.observed ?? v.scroll;
                v.jump = interrupted ?? {
                    origin,
                    sent: pending === undefined ? [] : [pending],
                    start: origin,
                    step: v.lastStep,
                };
                v.jump.glide = animating();
            }
            return false;
        }
        let since = timestamp();
        const short = () => extent < v.frame.total - 1;
        if (android && "end" in target && short()) {
            return waitFor(
                () => short() && timestamp() - since < 500,
                () => {
                    extent = Infinity;
                    drive(target, true);
                },
            );
        }
        target = "offset" in target ? followOffset(target.offset) : controls.follow(target);
        function destination() {
            return min(max(0, v.endOffset), max(v.minOffset, v.destination(target)));
        }
        // Native adds a correction it hasn't mounted yet to the next command.
        const stale = () => abs((controls.observed ?? v.scroll) - v.scroll) >= 1;
        let retries = 0;
        function issue(to: number) {
            v.fling = true;
            glide(to, (y = controls.observed ?? v.scroll) => {
                const next = destination();
                if (abs(y - next) < 1) return controls.finish();
                // A shift that stopped the glide doesn't count as a failed attempt.
                if (!moved && retries++ > 1) {
                    controls.finish();
                    // The end of a growing chat moves during every glide. Following it takes over from here,
                    // unless a callback of this scroll cancelled it.
                    if ("end" in target && !target.viewOffset && abs(next - to) >= 1 && v.intent !== false) toEnd();
                    return;
                }
                if (moved) begin();
                else issue(next);
            });
        }
        // Android restarts its animator on every scrollTo. Measure the route before moving,
        // including short jumps that start at the current scroll position.
        // An offset in a list of only fixed rows needs no measurements.
        const route = android && !("offset" in target && v.inputs.getFixedItemSize && !v.geometry.measured);
        let waits = 0;
        const prepareNextFrame = () => controls.nextFrame(prepare);
        function prepare() {
            const to = destination();
            const far = abs(to - v.scroll) > 4 * v.height;
            if ((far || route) && timestamp() - since < 500) {
                const step = Math.sign(to - v.scroll) * v.height;
                const start = far ? to - 3 * step : v.scroll;
                // Without the controller UIKit can move before JS receives the first scroll event.
                const ahead = route ? to : !android && !v.inputs.synchronous ? start + step : start;
                const margin = route ? 1.5 * v.distance : 0;
                const top = max(0, min(start, ahead) - margin);
                const bottom = max(start, ahead) + v.height;
                const prepared = v.approach;
                if (prepared?.start !== start || prepared.top! > top || prepared.bottom! < bottom) {
                    controls.publish(v.update({ approach: { bottom, start, to, top } }));
                    return prepareNextFrame();
                }
                if (mounted !== prepared || (route && waits++ < 12 && (stale() || v.needsRows(true))))
                    return prepareNextFrame();
                if (far) scrollTo(controls, start);
                if (v.approach !== prepared) return;
            }
            issue(to);
        }
        function begin() {
            const goal = destination();
            since = timestamp();
            waits = 0;
            moved = false;
            // A short animation can start immediately if the host has not supplied row sizes.
            const screens = route && v.geometry.revision ? 1 : 4;
            if ((android || ReactNative.Platform.OS === "ios") && abs(goal - v.scroll) > screens * v.height) {
                prepare();
            } else {
                if (v.inputs.getFixedItemSize) controls.publish(v.update({ approach: { to: goal } }));
                const go = () => issue("end" in target ? min(goal, destination()) : destination());
                // The commit can move the content, which would stop a glide sent with it.
                if (stale() || "index" in target || ("end" in target && !android)) controls.nextFrame(go);
                else go();
            }
        }
        begin();
        return true;
    }
    let begun = false;
    // Moving the anchor or correcting the offset cancels a native glide.
    function nudge(by: number) {
        v.scroll += by;
        v.shift += by;
        controls.publish(v.refresh());
    }
    let shift = 0;
    let moved = false;
    // Without a report from the host, a glide ends once its scroll events stop.
    function glide(to: number, done: (y?: number) => void, idle = 500) {
        v.glide = { done, to };
        // Android first reports the end of the glide that this one replaces.
        // iOS reports an end for every instant write, but never a beginning.
        begun = false;
        controls.active = false;
        // A correction still waiting for its content would stop the glide.
        clearWrite();
        scrollTo(controls, to, true);
        wait(idle);
    }
    // Follow the end without a tracked jump, so scroll callbacks keep running. The end can move before it lands.
    function follow() {
        if (v.glide) return;
        v.intent = true;
        const goal = v.destination(endTarget);
        function done(y = goal) {
            const again = moved;
            const next = v.destination(endTarget);
            moved = false;
            // Only a reader's touch can stop the glide early.
            if (!again && y < min(goal, next) - 1) v.intent = undefined;
            else if (v.scroll !== next && (again || goal !== next)) follow();
        }
        // Only Android reports a glide that stops early.
        glide(goal, done, android ? 500 : 100);
    }
    // Catch up with growth that a gesture or a host animation held back.
    function toEnd(confirm?: (offset: number, owner: Controls<T>) => void) {
        const mode = v.inputs.maintainScrollAtEnd;
        if (!mode || controls.moving) return;
        if (v.scroll === v.destination(endTarget)) confirm?.(v.scroll, controls);
        else if (getOptions(mode)?.animated) follow();
        else controls.publish(v.update({ target: endTarget }));
    }
    function clearTimers() {
        v.glide = undefined;
        clearTimeout(timer);
        cancelFrame(followFrame);
    }
    function reset() {
        clearTimers();
        controls.active = false;
        v.deferred = sample = undefined;
        delay = direction = 0;
    }
    function settle(y?: number) {
        const pending = v.deferred;
        const current = v.glide;
        reset();
        // No later scroll event confirms an end that a glide or a fling reached.
        if (android && v.atEnd) v.nativeEnd = true;
        if (current) return current.done(y);
        if (!pending || !controls.props.maintainScrollAtEnd) return;
        v.intent = v.nearEnd(pending.growth) || undefined;
        if (pending.growth && v.intent) {
            followFrame = requestAnimationFrame(() => {
                if (v.intent && !controls.active) toEnd();
            });
        }
    }
    function wait(ms: number) {
        clearTimeout(timer);
        delay = ms;
        timer = setTimeout(settle, ms);
    }
    const landed = (y?: number) => !!v.glide && abs(y! - v.glide.to) < 0.5;
    const motion = {
        cancel() {
            v.glide = undefined;
            clearWrite();
            reveal?.();
        },
        commit() {
            mounted = v.approach;
            // A glide sent with this commit starts after its write, but before Fabric mounts its shift.
            moved &&= !!v.glide;
            if (shift !== v.shift) {
                shift = v.shift;
                moved = true;
                // iOS stops the glide without reporting it.
                if (v.glide && !android) wait(100);
            }
        },
        drag() {
            // This drag began before the host started the last automatic glide.
            const late = android && !!v.inputs.nativeAnchor && !!v.glide && !begun && !controls.moving;
            reset();
            controls.gesture(false);
            controls.events.prepare();
            v.intent = undefined;
            v.nativeEnd = v.openedAtEnd = false;
            controls.active = true;
            v.deferred = { growth: 0, late };
            // Android stops the last glide before it reports a drag. A glide that arrives later runs against
            // the finger. Moving the anchor a point stops it. Move it back once Android reports the end.
            if (late) nudge(-1);
        },
        drive,
        follow,
        momentum() {
            // Android also reports momentum for its own animated commands.
            begun = true;
            if (v.deferred?.late || animating()) return;
            controls.active = true;
            wait(500);
        },
        mount() {
            // Suspense disconnects layout effects without discarding the reader's gesture.
            if (delay) wait(100);
            controls.motion = motion;
            let requested = true;
            const subscription = ReactNative.AccessibilityInfo.addEventListener("screenReaderChanged", (enabled) => {
                requested = false;
                reader = enabled;
                sample = undefined;
                direction = 0;
            });
            void ReactNative.AccessibilityInfo.isScreenReaderEnabled().then((enabled) => {
                if (requested) reader = enabled;
            });
            return () => {
                requested = v.nativeEnd = v.openedAtEnd = false;
                controls.motion = undefined;
                clearWrite();
                subscription.remove();
                clearTimers();
            };
        },
        mountedSize,
        release() {
            if (v.deferred) {
                v.deferred.late = false;
                wait(100);
            }
        },
        scroll(y: number, event: ScrollEvent) {
            const distance = abs(y - v.scroll);
            const e = event.nativeEvent;
            if (android && v.inputs?.nativeAnchor && v.intent && !v.glide && !controls.active && !controls.moving) {
                // Only shift an end position that actually reached the host. A receipt for an
                // earlier extent can arrive after the next streaming update has committed.
                if (distance < 1) v.nativeEnd = true;
                else if (v.nativeEnd && abs(y - v.endOffset) >= 1 && abs(y + v.height - e.contentSize?.[axis]) < 1)
                    return true;
            }
            const landing = v.landing && timestamp() < v.landing.expires;
            const atNativeEnd = distance >= 1 && abs(y + e.layoutMeasurement?.[axis] - e.contentSize?.[axis]) < 1;
            if (reveal) {
                // Undo the nudge first. A late event for the goal can arrive before that.
                if (nudged) return true;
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
                if (!v.filling) reveal();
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
            if (v.jump?.waiting) return true;
            // A report from before the waiting write must not replace its destination.
            const waiting = android && unmountedOffset !== undefined && !controls.active && !controls.moving;
            if (waiting && (abs(y - sent) < 1 || (v.endWrite && distance >= 1))) return true;
            if (distance < 1) clearWrite();
            if (delay) wait(landed(y) ? 16 : delay);
            if (!reader || controls.active || controls.moving || landing) {
                sample = undefined;
                return;
            }
            const prev = sample;
            const layout = [e.contentSize[axis], e.layoutMeasurement[axis], controls.adjustments];
            sample = { layout, y };
            if (!prev || !sameValues(prev.layout, layout) || abs(y - prev.y) <= 1) return;
            const now = timestamp();
            const sign = Math.sign(y - prev.y);
            if (sign !== direction || now - last > 250) controls.gesture(sign < 0);
            direction = sign;
            last = now;
        },
        settle(y?: number) {
            // Ignore the end of an instant write or of a glide that this drag or a newer command replaced.
            if (begun && v.scroll && v.deferred?.late) {
                v.deferred.late = false;
                nudge(1);
            }
            if (delay ? v.glide && !begun && !landed(y) : v.deferred) return;
            controls.observed = y ?? controls.observed;
            settle(y);
        },
        toEnd,
        toTop() {
            const reportedByReader = direction < 0 && !!sample && sample.y <= v.minOffset;
            reset();
            if (!reportedByReader) controls.gesture();
        },
        // AppKit can acknowledge the clamped end before a distant document supplies
        // wrapped heights. Let those updates correct the existing jump.
        waitForEndLayout: () => ReactNative.Platform.OS === "macos" && v.scroll >= 2 ** 22 && v.scroll === v.endOffset,
        waitForInitial,
        write,
    };
    return motion;
}
