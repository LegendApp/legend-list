import type { NativeScrollEvent, NativeSyntheticEvent } from "react-native";

import type { Controls } from "@/core/Controls";
import { endTarget, type IndexTarget, type Target } from "@/core/Viewport";
import { sameValues } from "@/core/validation";
import { endHeld, measureNow, previousJump, scrollTo } from "@/core/window.native";
import { cancelFrame, timestamp } from "@/utils/clock";
import { getOptions } from "@/utils/getOptions";
import { abs, finite, max, min } from "@/utils/math";
import { ReactNative } from "./nativeHost";

type Write<T> = (offset: number, owner: Controls<T>) => void;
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
    // Native rounds to physical pixels and reports nothing when this pixel already shows, unless it has yet to
    // run an earlier write.
    const pixel = (y: number) => Math.round(y * ReactNative.PixelRatio.get());
    if (pixel(offset) === pixel(c.observed!) && abs((sent?.at(-2) ?? offset) - offset) < 1) return arrived(c, offset);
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

export function nativeMotion<T>(
    controls: Controls<T>,
    horizontal: boolean,
    reservation?: { pending: boolean },
    correct?: Write<T>,
) {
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
    // Layout and timeout callbacks belong to one write. A replaced frame can still run.
    type Pending = { offset: number; frame?: number; timer?: ReturnType<typeof setTimeout> };
    let pendingWrite: Pending | undefined;
    let confirmation: ReturnType<typeof setTimeout> | undefined;
    let retriedEnd: number | undefined;
    let confirmUntil = 0;
    const followsEnd = () =>
        !controls.active && !controls.moving && v.intent && !endHeld(v) && controls.props.maintainScrollAtEnd;
    // Accept native motion, but keep following the requested end until its receipt.
    // If a delayed write undid an anchor shift, correct once after events stop.
    function confirmEnd(y: number) {
        if (v.confirmingEnd === undefined) return;
        if (pendingWrite && (android || !fits(pendingWrite.offset))) return;
        if (v.atEnd) v.confirmingEnd = v.endOffset;
        const goal = v.confirmingEnd;
        clearWrite(true);
        if (!followsEnd() || timestamp() > confirmUntil || abs(y - goal) < 1) {
            v.confirmingEnd = undefined;
            return;
        }
        confirmation = setTimeout(() => {
            v.confirmingEnd = undefined;
            if (followsEnd() && goal === v.endOffset) {
                retriedEnd = goal;
                toEnd((offset) => send(offset));
            }
        }, 100);
    }
    function clearWrite(keepConfirmation = false) {
        clearTimeout(confirmation);
        if (!keepConfirmation) v.confirmingEnd = undefined;
        clearTimeout(pendingWrite?.timer);
        cancelFrame(pendingWrite?.frame);
        pendingWrite = undefined;
        v.endWrite = false;
    }
    // Android runs a command before it mounts the width from the same commit. If the host then keeps its distance from
    // the right edge, a command needs the width of the commit before. Later resizes can mount before native reports any.
    let width = NaN;
    let previousWidth = NaN;
    let unconfirmed = false;
    let followDeadline = 0;
    function trackWidth() {
        const { total } = v.frame;
        if (abs(total - width) <= 1) return;
        previousWidth = finite(extent) ? width : total;
        unconfirmed = !!v.keepsRight && finite(extent);
        width = total;
    }
    const resizing = () =>
        v.keepsRight &&
        !controls.reversed &&
        finite(extent) &&
        max(abs(previousWidth - width), abs(extent - v.frame.total)) > 1;

    // The size event can precede the mount. Keep one bounded retry chain per destination.
    function hold(y: number, attempt: number) {
        const pending: Pending = { offset: y };
        clearWrite(true);
        pendingWrite = pending;
        pending.timer = setTimeout(
            () => {
                if (pendingWrite !== pending) return;
                previousWidth = width;
                clearWrite(true);
                if (!controls.active && y === v.scroll) send(y, attempt + 1);
            },
            attempt ? 500 : 100,
        );
    }
    function send(y: number, attempt = 0) {
        if (v.jump?.waiting) {
            v.jump.waiting = false;
            v.request = undefined;
        }
        const projected =
            ReactNative.Platform.OS === "ios" && !controls.active && v.jump && abs(y - v.jump.origin) >= v.height;
        sent = y;
        expectOffset(controls, y, projected ? send : undefined);
        let size: number | undefined;
        // This offset depends on the size of the host, which can change in the same commit as its rows.
        if (v.inputs.inverted && !controls.reversed) {
            trackWidth();
            let host = v.height;
            measureNow(controls.ref.getAnimatableRef(), (measured) => {
                host = measured || host;
            });
            size = (resizing() ? previousWidth : v.frame.total) - host + v.height;
            // An undone resize can leave one stale command even after the first retry.
            const waiting = resizing() || unconfirmed;
            if (waiting ? attempt < 5 : attempt === 1) hold(y, attempt);
            else unconfirmed = false;
        }
        scrollTo(controls, y, false, size);
    }
    // Keep a measured start hidden until the native scroll view reaches the corrected offset.
    let reveal: (() => void) | undefined;
    let nudged = false;
    // When an RTL content view first lays out, React Native moves the scroll view to its right edge
    // (adjustPositionForContentChangeRTL), so an offset sent before that never lands. The scroll
    // event of that move is the first sign that the content is mounted. Send the offset then.
    // Content that isn't wider than the host can't move, so it never reports.
    const startsAtRight = () => android && v.keepsRight && !controls.reversed;
    const awaitsReport = () => startsAtRight() && !reported && v.frame.total > v.height + 1;
    let reported = false;
    let reportedAt: number | undefined;
    let confirmed = false;
    let held = false;
    let reportFrame: number | undefined;
    function waitForReport() {
        if (reportFrame !== undefined) return;
        let frames = 0;
        const next = () => {
            reportFrame = undefined;
            if (reported) return;
            // Frames only run while JS is free, and a report already on its way is handled before the next
            // frame. So 30 frames without one means none is coming: send as before instead of waiting.
            if (++frames < 30) reportFrame = requestAnimationFrame(next);
            else {
                reported = true;
                reportedAt = timestamp();
                if (held) {
                    held = false;
                    send(v.scroll);
                }
            }
        };
        reportFrame = requestAnimationFrame(next);
    }
    function waitForInitial(show: () => void, seed?: number) {
        let deadline = timestamp() + 450;
        let goal = v.scroll;
        let ticks = 0;
        let waited = false;
        function check() {
            // Nothing can land before the first report, however long rendering the rows takes.
            if (awaitsReport()) {
                waitForReport();
                startup = requestAnimationFrame(check);
                return;
            }
            if (reportedAt !== undefined && !waited) {
                waited = true;
                deadline = reportedAt + 450;
            }
            ticks = goal === v.scroll ? ticks + 1 : 1;
            goal = v.scroll;
            const end = v.inputs.initialScrollAtEnd && v.intent;
            const missing = controls.observed === undefined;
            // Android can drop the end write while mounting the content view.
            if (android && end && goal > 0 && missing && fits(goal)) send(goal);
            // Refreshing data can clear the landing before Android confirms the opening.
            const landing =
                v.landing?.initial || (android ? !v.inputs.initialScrollAtEnd && !v.glide && !v.approach : end);
            const seeded = !android && missing && seed === goal && ticks >= 2;
            // The offset can land while rows still fill the viewport from its end.
            const landed = controls.observed !== undefined && abs(controls.observed - goal) < 1;
            const origin = !goal && (!android || !v.inputs.inverted || v.frame.total <= v.height + 1);
            const done = !(v.fillsFromEnd && v.needsRows()) && (!landing || origin || seeded || landed);
            if (nudged) {
                nudged = false;
                send(goal);
            } else if (done || timestamp() >= deadline) return reveal?.();
            else if (android && ticks === 3 && !confirmed) {
                // Move away first so Android reports a retry at the current offset.
                nudged = true;
                send(goal >= 2 ? goal - 2 : goal + 2);
            } else if (ticks === 4 && !confirmed) send(goal);
            startup = requestAnimationFrame(check);
        }
        let startup = requestAnimationFrame(check);
        function finish(cancelled = false) {
            cancelFrame(startup);
            nudged = false;
            reveal = undefined;
            if (!cancelled) show();
        }
        reveal = finish;
        return () => finish(true);
    }
    function fits(y: number) {
        // Android includes mounted keyboard padding in its measured extent.
        const owned = controls.props.anchoredEndSpaceOwnerInternal === "scroll" && controls.inset !== undefined;
        return y + v.height <= extent + (android ? (owned ? v.trailing : 0) : (v.inputs.outside ?? 0)) + 1;
    }
    function afterLayout(y: number, mode?: "sent" | "shrink") {
        pendingWrite ??= { offset: y };
        const pending = pendingWrite;
        pending.frame = requestAnimationFrame(() => {
            // Another callback in this frame can replace the write.
            if (pendingWrite !== pending) return;
            pending.frame = undefined;
            if (v.endWrite && v.atEnd) y = v.scroll;
            if (mode !== "shrink" && !fits(y)) return;
            clearWrite(true);
            // Totals with the same rows can differ by rounding.
            if (mode !== "sent" && abs(v.scroll - y) < 0.01) send(y);
        });
    }
    function write(y: number) {
        // React Native's first layout lands on offset zero. The first report sends any other offset.
        if (awaitsReport()) {
            held = abs(y) >= 1;
            waitForReport();
            return;
        }
        moved = true;
        const { total } = v.frame;
        // The command for this width has already run.
        if (pendingWrite?.offset === y && (v.jump?.waiting || (resizing() && abs(total - width) <= 1))) return;
        clearWrite();
        if (v.fling) return;
        if (retriedEnd !== y) retriedEnd = undefined;
        if (retriedEnd === undefined && !controls.placing && (android || v.inputs.ios) && v.atEnd && followsEnd()) {
            v.confirmingEnd = v.endOffset;
            confirmUntil = timestamp() + (android ? 4000 : 500);
        }
        if (android) lowest = min(lowest, v.frame.total);
        if (!fits(y)) {
            const pending: Pending = { offset: y };
            pendingWrite = pending;
            trackWidth();
            v.endWrite = !!(v.inputs.maintainScrollAtEnd && v.intent);
            pending.timer = setTimeout(() => {
                if (pendingWrite !== pending) return;
                clearWrite();
                if (android && y === v.scroll) send(y);
            }, 450);
            if (android) {
                if (v.jump) v.jump.waiting = true;
                return;
            }
            // iOS applies the first write when the extent arrives in this same frame.
            if (v.endWrite) afterLayout(y, "sent");
        } else if (android && y + v.height > lowest + 1) {
            // Android runs commands before commits. An intervening shrink would clamp this write.
            return afterLayout(y, "shrink");
        }
        send(y);
    }
    function mountedSize(size: number) {
        extent = v.nativeSize = size;
        if (abs(size - v.frame.total) <= 1) width = previousWidth = v.frame.total;
        lowest = v.frame.total;
        if (pendingWrite && pendingWrite.frame === undefined && fits(pendingWrite.offset))
            afterLayout(pendingWrite.offset);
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
            // A scroll requested from onReady must follow the opening contentOffset commit.
            const busy = () => reservation?.pending || animating() || (v.beforeShift !== undefined && waits++ < 12);
            if (android && busy()) return waitFor(busy, () => controls.land(target));
            if ("offset" in target && (!android || fits(target.offset)) && controls.scrollWithin?.(target.offset))
                return true;
        }
        if (!controls.host?.current?.scrollTo) return false;
        if (!animated) {
            // Fabric can draw the destination rows before native applies the command. Keep the rows on screen until then.
            if (ReactNative.Platform.OS !== "macos" || !v.inputs.synchronous) {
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
                // A shift that stopped the glide doesn't count as a failed attempt.
                if (abs(y - next) < 1) return controls.finish();
                if (!moved && retries++ > 1) {
                    controls.finish();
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
        // An inverted host is already at the native offset of the new end until the new width mounts.
        trackWidth();
        if (resizing() || unconfirmed) {
            followDeadline ||= timestamp() + 450;
            if (timestamp() < followDeadline) return queueEnd(true);
        }
        followDeadline = 0;
        unconfirmed = false;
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
    function toEnd(confirm?: Write<T>) {
        const mode = v.inputs.maintainScrollAtEnd;
        if (!mode || controls.moving) return;
        if (v.scroll === v.destination(endTarget)) confirm?.(v.scroll, controls);
        else if (getOptions(mode)?.animated) follow();
        else controls.publish(v.update({ target: endTarget }));
    }
    // A gesture and a native window can both defer growth. Resolve the destination
    // after the latest layout and let a reversal cancel the queued follow.
    function queueEnd(afterGesture = false) {
        if (followFrame !== undefined || endHeld(v)) return;
        followFrame = requestAnimationFrame(() => {
            followFrame = undefined;
            if (endHeld(v) || controls.active) return;
            if (v.queuedEnd) {
                v.queuedEnd = false;
                toEnd(correct);
            } else if (afterGesture && v.intent) toEnd();
        });
    }
    function clearTimers() {
        followDeadline = 0;
        v.glide = undefined;
        clearTimeout(timer);
        cancelFrame(followFrame);
        followFrame = undefined;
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
        if (pending.growth && v.intent) queueEnd(true);
    }
    function wait(ms: number) {
        clearTimeout(timer);
        delay = ms;
        timer = setTimeout(settle, ms);
    }
    const landed = (y?: number) => !!v.glide && abs(y! - v.glide.to) < 0.5;
    const motion = {
        cancel() {
            retriedEnd = undefined;
            v.glide = undefined;
            // A jump can finish before native reports the width that its last write waits for.
            if (v.keepsRight && pendingWrite?.offset === v.scroll) v.confirmingEnd = undefined;
            else clearWrite();
            reveal?.();
        },
        commit() {
            if (v.queuedEnd) queueEnd();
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
        confirmEnd,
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
            if (v.queuedEnd) queueEnd();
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
                cancelFrame(reportFrame);
                reportFrame = undefined;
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
            if (startsAtRight() && !reported) {
                reported = confirmed = true;
                reportedAt = timestamp();
                // Without an offset to deliver, this event is the reader's own scroll.
                if ((held || reveal) && abs(y - v.scroll) >= 1) {
                    held = false;
                    send(v.scroll);
                    return true;
                }
                held = false;
            }
            // A late receipt must not cancel the return from the opening nudge.
            if (nudged) return true;
            if (!reveal) confirmEnd(y);
            const distance = abs(y - v.scroll);
            const e = event.nativeEvent;
            const idle = !controls.active && !controls.moving;
            const following = android && idle && v.inputs?.nativeAnchor && v.intent && !v.glide;
            const landing = v.landing && timestamp() < v.landing.expires;
            if (distance < 1) {
                if (following) v.nativeEnd = true;
                if (!(v.fillsFromEnd && v.needsRows())) reveal?.();
            } else {
                const content = e.contentSize?.[axis];
                // Ignore end receipts for an earlier content size while following.
                if (following && v.nativeEnd && abs(y - v.endOffset) >= 1 && abs(y + v.height - content) < 1)
                    return true;
                const atEnd = abs(y + e.layoutMeasurement?.[axis] - content) < 1;
                if (reveal) {
                    // Above 2^24 Fabric rounds to two-point steps. Keep the logical offset.
                    if (atEnd && v.inputs.ios && v.inputs.initialScrollAtEnd && v.scroll >= 2 ** 24 && distance < 2) {
                        clearWrite();
                        reveal();
                    }
                    return true;
                }
                const aligning = idle && landing && v.landing?.initial && v.atEnd;
                if (aligning && atEnd && v.inputs?.ios && !horizontal && abs(content - v.frame.total) >= 1) return true;
            }
            // No write is waiting here, so the first event with the new width is enough for a follow of the end.
            if (!pendingWrite && abs(e.contentSize?.[axis] - v.frame.total) <= 1) unconfirmed = false;
            // Mounting a new width moves the host. Only a drag is the reader's scroll until the last write lands.
            if (v.keepsRight && pendingWrite) {
                if (controls.active || (distance < 1 && !resizing())) unconfirmed = false;
                if (distance >= 1) {
                    if (!controls.active) {
                        if (pendingWrite.frame === undefined && !resizing()) afterLayout(pendingWrite.offset);
                        return true;
                    }
                    clearWrite(true);
                }
            }
            if (v.jump?.waiting) return true;
            // A receipt for the write before the waiting one must not replace its destination. Neither must Android
            // clamping to the end of the content that is still mounted.
            const content = e.contentSize?.[axis];
            if (
                android &&
                pendingWrite &&
                (abs(y - sent) < 1 ||
                    (v.endWrite && distance >= 1) ||
                    (abs(y + e.layoutMeasurement?.[axis] - content) < 1 &&
                        content < pendingWrite.offset + v.height - 1)) &&
                idle
            )
                return true;
            if (distance < 1) clearWrite();
            if (delay) wait(landed(y) ? 16 : delay);
            if (!reader || !idle || landing) {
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
            // A late completion must not cancel a follow queued by an append or a settled gesture.
            if (!delay && followFrame !== undefined) return;
            settle(y);
        },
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
