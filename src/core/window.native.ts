import type * as React from "react";
import type { View as ReactNativeView } from "react-native";

import type { ListProps } from "@/hooks/useViewport";
import { isNative } from "@/platform/host";
import type { Pin } from "@/platform/nativeSticky";
import type { DataSourceMutationBatch } from "@/types.base";
import { timestamp } from "@/utils/clock";
import { getOptions } from "@/utils/getOptions";
import { abs, max, min } from "@/utils/math";
import type { Controls } from "./Controls";
import type { Row, Viewport } from "./Viewport";

export { recordNative as recordScroll } from "@/utils/getScrollVelocity";

export function markerTranslation(shift: number, scale: number, fabricIOS: boolean) {
    // Fabric ignores changes of half a point or less. Beyond 2^21 float32 rounds some 2/3pt steps to half a point.
    const step = fabricIOS ? (abs(shift) >= 2 ** 21 ? scale : Math.floor(scale / 2) + 1) : 1;
    return (Math.round((shift * scale) / step) * step) / scale;
}

type NativeView = React.ComponentRef<typeof ReactNativeView>;
type Measurable = Partial<Pick<NativeView, "measure" | "measureLayout">> | null | undefined;
type ReadSize = (width: number, height: number) => void;

// `measure` includes the scale of every ancestor. `measureLayout` ignores it, but cannot tell that the node is hidden.
export function measureSize(node: Measurable, read: ReadSize) {
    node?.measure?.((_x, _y, width, height) => {
        if (width || height)
            node.measureLayout?.(node as NativeView, (_left, _top, layoutWidth, layoutHeight) => {
                width = layoutWidth;
                height = layoutHeight;
            });
        read(width, height);
    });
}

// Fabric can supply the size at commit. Later changes belong to onLayout.
export function measureNow(node: Measurable, read: ReadSize) {
    let synchronous = true;
    measureSize(node, (width, height) => {
        if (synchronous) read(width, height);
    });
    synchronous = false;
}

export function nativeOffset<T>(controls: Controls<T>, value: number, width = controls.view.frame.total) {
    if (!controls.view.inputs?.inverted) return value;
    return controls.reversed ? -value : max(0, width - controls.view.height - value);
}

export function scrollTo<T>(controls: Controls<T>, offset: number, animated = false, width?: number) {
    const to = nativeOffset(controls, offset, width);
    // Only iOS Fabric sends momentum ends for instant corrections.
    if (controls.view.inputs?.ios && "onMomentumScrollEnd" in controls.props && controls.props.onMomentumScrollEnd) {
        const corrections = controls.corrections;
        if (animated || controls.moving) controls.corrections = undefined;
        else if (corrections && timestamp() < corrections.expires) corrections.offsets.push(to);
        else controls.corrections = { expires: timestamp() + 1000, offsets: [to] };
    }
    controls.host?.current?.scrollTo({ [controls.props.horizontal ? "x" : "y"]: to, animated });
}

export type WindowUpdate =
    | { generation: number; dragging: boolean }
    | { generation: number; window: NativeSample | undefined; confirm?: boolean }
    | {
          generation: number;
          prepare: number | null;
          currentOffset?: number;
          animated?: boolean;
          window?: NativeSample;
          confirm?: boolean;
      };

// Rows a native window needs around its confirmed offset, for a viewport of the given size.
export type NativeSample = {
    generation: number;
    offset: number;
    before: number;
    after: number;
    viewport: number;
    speed?: number;
};

function trackSeek<T>(view: Viewport<T>, offset: number) {
    if (!view.pin && view.seek !== undefined && abs(offset - view.seek) > 1) view.seek = undefined;
}

// A stale request leaves the frame untouched. A confirmation can replace the observed offset.
export function applyWindow<T>(view: Viewport<T>, change: WindowUpdate) {
    if (change.generation !== view.generation) return;
    let offset = view.scroll;
    if ("dragging" in change) {
        const { dragging } = change;
        if (dragging === (view.dragging === view.generation)) return;
        if (dragging) {
            view.seek = undefined;
            view.drawLimit = Infinity;
        }
        view.dragging = dragging ? view.generation : undefined;
        if (view.pin || dragging) return;
    } else if ("prepare" in change) {
        const { prepare, currentOffset } = change;
        const { pin, inputs } = view;
        if (prepare !== null) {
            // A native seek can arrive before the first post-paint buffer expansion.
            if (inputs.synchronous) view.drawLimit = Infinity;
            const source = currentOffset ?? offset;
            // A correction at the source would supersede the host's pending scroll command.
            const android = inputs.synchronous === true && !inputs.ios;
            const owns = !!change.animated || (android && abs(prepare - source) > view.height);
            view.seek = owns && !change.animated ? prepare : undefined;
            view.pin = { destination: prepare, owns, source };
        } else {
            if (!pin) return;
            if (currentOffset === undefined) view.seek = undefined;
            else if (endHeld(view) && currentOffset < pin.source - 1) view.queuedEnd = view.intent = false;
            // The controller can acknowledge a landing before the host reports its scroll.
            if (currentOffset !== undefined && !change.window && !reached(offset, pin.source, currentOffset))
                pin.landing = currentOffset;
            else view.pin = undefined;
        }
    } else if (view.pin || view.landing) {
        return;
    }
    if ("window" in change) {
        // Without scroll events the controller's confirmed position is the host's position.
        const sample = change.window;
        view.sample = sample;
        if (sample && change.confirm) {
            offset = sample.offset;
            trackSeek(view, offset);
            if (sample.speed && view.deferred) view.forward = sample.speed > 0;
        }
    }

    return offset;
}

export function observeMotion<T>(view: Viewport<T>, offset: number, delta: number, size?: number, speed?: number) {
    const { scroll, deferred, forward, inputs, height, headers, pin, fling, jump } = view;
    view.sample = undefined;
    trackSeek(view, offset);
    if (delta < -1 && !endHeld(view)) view.queuedEnd = false;
    if (fling) view.approach = undefined;
    if (inputs.synchronous && delta) view.drawLimit = Infinity;
    const step = abs(delta);
    // A resize or a delayed drag event can reverse the apparent direction.
    const resized = view.nativeSize !== undefined && size !== undefined && size !== view.nativeSize;
    view.lastStep = step < height && !fling && !jump && !pin ? step : 0;
    if (size !== undefined) view.nativeSize = size;
    if (
        (!resized || forward === undefined) &&
        step >= (isNative ? 1 : 0.001) &&
        delta * (offset - (deferred?.observed ?? scroll)) > 0
    )
        view.forward = delta > 0;
    if (deferred) deferred.observed = offset;
    const { ios, synchronous } = inputs;
    const drawDistance = view.distance;
    // On iOS without native preparation, use deceleration to fill ahead for the next swipe.
    if (ios && !synchronous && view.drawLimit === Infinity) {
        if (fling || step > 2 * height || forward !== delta > 0) view.lastFastFlingAt = -Infinity;
        else if (!resized && speed !== undefined && !view.landing) {
            const now = timestamp();
            const elapsed = now - view.lastFastFlingAt;
            if (speed > 8) view.lastFastFlingAt = now;
            else if (speed <= 5 && elapsed >= 125 && elapsed < 1000)
                return max(0, min(3 * drawDistance, 1.25 * height) - 1.5 * drawDistance);
        }
    }
    // Android can draw a second step before the first step's rows mount.
    const ahead =
        synchronous === true ||
        (isNative && !synchronous && !headers && !inputs.alwaysRender && step > drawDistance / 4);
    return ahead && !ios && !fling && !pin && !jump && step < drawDistance ? step : 0;
}

export function initialDelay<T>(props: ListProps<T>, ios?: boolean) {
    // An immediate iOS mount of fixed rows has already painted its estimated window.
    const painted =
        ios &&
        props.showImmediately &&
        !props.horizontal &&
        (props.numColumns ?? 1) === 1 &&
        props.getFixedItemSize &&
        !props.initialScrollAtEnd &&
        (props.initialScrollIndex ?? props.initialScrollOffset) == null;
    return painted ? 16 : 100;
}

export function waitingForLayout<T>({ view, props, placing }: Controls<T>, first: boolean) {
    if (!isNative) return false;
    // Estimated bounds can mount cells before the host reports a real layout.
    if (props.showImmediately && !view.inputs.cross) return true;
    if (!first || !(props.onLoad || props.onReady || props.experimental_adaptiveRender)) return false;
    view.awaitingRows = view.needsRows();
    return placing || view.awaitingRows;
}

// UIKit can consume the normal draw margin while React measures a batch.
// Keep the first paint and controller-owned windows on their existing paths.
export function scrollLookahead<T>(view: Viewport<T>) {
    const { inputs, height, distance } = view;
    if (
        !inputs.ios ||
        !inputs.recycleItems ||
        inputs.synchronous ||
        inputs.horizontal ||
        inputs.getFixedItemSize ||
        inputs.alwaysRender ||
        view.headers ||
        view.geometry.columns > 1 ||
        distance <= 50 ||
        view.jump ||
        view.fling ||
        view.approach ||
        (view.forward === undefined && getOptions(inputs.initialScrollIndex)?.viewPosition)
    )
        return 0;
    // Keep the normal margin if it fits three rows. A tall first sample shouldn't
    // increase the render budget beyond the caller's estimate.
    const measured = view.geometry.estimate;
    const estimate = inputs.estimateFromRows === true ? measured : min(inputs.estimatedItemSize ?? measured, measured);
    if (distance >= 2 * estimate) return 0;
    const target = min(2 * height, 6 * estimate, 5 * distance);
    return target > 1.5 * distance ? target : 0;
}

export function drawBounds<T>(view: Viewport<T>, offset: number, native?: NativeSample) {
    const { inputs, height, drawLimit, pin } = view;
    if (native) return { bottom: offset + height + native.after, top: max(0, offset - native.before) };
    const compact =
        inputs.synchronous === "macos" &&
        (view.dragging === view.generation || (pin && abs(pin.destination - pin.source) > height));
    const requested = view.distance;
    const buffer = compact ? 0 : min(drawLimit ?? requested, requested);
    let { top, bottom } = view.bounds(offset, buffer);
    // A fast reversal can expose the trailing side before the next commit.
    // Opening in the middle, either side can become the leading edge.
    if (inputs.ios && inputs.synchronous && drawLimit === Infinity && buffer > 0) {
        const step = view.forward === undefined && inputs.initialScrollIndex != null ? buffer : view.lastStep;
        const cover = min(2 * buffer, 1.5 * step);
        top = min(top, offset - cover);
        bottom = max(bottom, offset + height + cover);
    }
    // Extend the existing lead, including the deceleration stride, without stacking them.
    // Limit the extra work when rows are much shorter than the estimate.
    const lead = drawLimit! > 50 && buffer ? min(scrollLookahead(view), 1.5 * drawLimit!) : 0;
    if (lead) {
        const store = view.geometry;
        if (offset + height >= store.total - 1 || (view.forward === false && offset > 0)) {
            if (offset - lead < top && top > 0) top = max(offset - lead, store.offset(max(0, store.at(top) - 4)));
        } else if (offset + height + lead > bottom && bottom < store.total) {
            // Keep fractional measurement noise from including the next row.
            const limit = store.offset(store.at(bottom - 0.001) + 5) - 0.001;
            bottom = max(bottom, min(offset + height + lead, limit));
        }
    }
    // Without a preparation adapter UIKit can advance a full screen before Fabric commits.
    if (view.fling && inputs.ios && !inputs.synchronous && buffer) {
        if (view.forward) bottom = max(bottom, offset + 2.5 * height);
        else top = min(top, offset - 1.5 * height);
    }
    // Known native rows at the viewport boundary can be committed without extra measurements.
    if (isNative && inputs.getFixedItemSize && !inputs.synchronous && !buffer) bottom += 0.001;
    return { bottom, top: max(0, top) };
}

export function endHeld<T>(view: Viewport<T>) {
    const p = view.pin;
    return (
        p && p.landing === undefined && p.destination < p.source - 1 && (p.owns || view.inputs?.synchronous === "macos")
    );
}

export function reached(offset: number, source: number, landing: number) {
    return (offset - landing) * Math.sign(landing - source) >= -1;
}

// The rows of the last frame that this one hasn't used, by index while scrolling and otherwise by key.
// Delete a row only right after getting it.
export type PreviousRows<T> = {
    delete(id: number | string): boolean;
    forEach(visit: (row: Row<T>) => void): void;
    get(id: number | string): Row<T> | undefined;
};
export function previousRows<T>(
    rows: Row<T>[],
    byIndex: boolean,
    forward: boolean,
    _consecutive: boolean,
): PreviousRows<T> {
    const available = new Map<number | string, Row<T>>();
    for (const row of forward ? [...rows].reverse() : rows) available.set(byIndex ? row.index : row.key, row);
    return available;
}

export function releaseRows<T>(
    view: Viewport<T>,
    available: PreviousRows<T>,
    discard: (row: Row<T>) => void,
    reuse: boolean,
    edit: DataSourceMutationBatch | undefined,
): ((type: string | undefined, fallback?: boolean) => number | undefined) | undefined {
    const { inputs, released } = view;
    const android = inputs.synchronous === true && !inputs.ios;
    // Native vertical rows keep their content where it was until another row claims the slot.
    const keep = isNative && !!inputs.recycleItems && !inputs.horizontal && !inputs.positionComponentInternal;

    available.forEach((row) => (keep && !row.sticky ? released.set(row.key, row) : discard(row)));
    if (!reuse) revalidate(view, edit, keep);
    // Reclaim a row of the same type first. Only rows released before this pass may change type.
    let candidates: Row<T>[] | undefined;
    function take(type?: string, older?: boolean) {
        const middle = (view.startBuffered + view.endBuffered) / 2;
        candidates ??= [...released.values()].sort((a, b) => abs(b.index - middle) - abs(a.index - middle));
        const row = candidates.find((entry) =>
            older ? !available.get(reuse ? entry.index : entry.key) : entry.type === type,
        );
        if (!row) return;
        candidates.splice(candidates.indexOf(row), 1);
        released.delete(row.key);
        return row.slot;
    }
    return (type, fallback) => {
        if (fallback) return take(type, true);
        return (
            (android ? undefined : view.take(type)) ??
            take(type) ??
            view.take(type, true) ??
            (reuse ? undefined : take(type, true))
        );
    };
}

// Follow each released row into new data and inputs. A row that cannot be followed empties its slot.
function revalidate<T>(view: Viewport<T>, edit: DataSourceMutationBatch | undefined, keep: boolean) {
    const store = view.geometry;
    // Array changes usually append or prepend. Other keys are not searched.
    const shift = store.length - view.dataLength;
    view.dataLength = store.length;
    for (const prior of [...view.released.values()]) {
        view.released.delete(prior.key);
        // A new key extractor can change identity without changing data or generation.
        const next = (edit ? store.relocate?.(prior.index) : prior.index) ?? -1;
        const index = keep ? store.matchIndex(prior.key, next, edit ? 0 : shift) : undefined;
        const row =
            index !== undefined && view.describe(index, store.offset(index), store.item(index), prior.key, prior);
        if (row && row.slot >= 0) view.released.set(prior.key, row);
        else view.discard(prior.slot, prior.type);
    }
}

// While React commits the newest target, native can still display the preceding write.
export function previousJump<T>(view: Viewport<T>) {
    const sent = view.jump?.sent;
    return sent?.at(sent.at(-1) === view.scroll ? -2 : -1);
}

export function windowOffsets<T>(view: Viewport<T>) {
    let native = view.sample;
    if (native && (native.generation !== view.generation || abs(native.viewport - view.height) >= 1))
        native = view.sample = undefined;
    // Rows follow the native window. Observed motion and callbacks still use view.scroll.
    const scroll = native?.offset ?? view.scroll;

    const { approach, geometry, jump, late, pin } = view;
    // Three writes can be pending at once: a jump, its replacement and the replacement's correction.
    const windows = [scroll];
    if (approach) {
        const { start = scroll, to } = approach;
        if (to !== undefined) {
            // Reading a fixed size above the first visible row during the glide would move the content and stop it.
            // Read those rows and the ones iOS adds as it slows, once and with a limit for tiny rows.
            approach.to = undefined;
            const first = geometry.at(to - 3 * view.distance);
            const last = min(first + 300, geometry.at(start));
            for (let i = first; i < last; i++) geometry.resolve(i);
        }
        windows.push(start);
    } else if (pin) windows.push(pin.source, pin.destination);
    else if (jump) windows.push(jump.origin, ...jump.sent.slice(-3));
    else if (late) windows.push(...late.sent.slice(-3));
    return windows;
}

export function windowBounds<T>(
    view: Viewport<T>,
    start: number,
    scroll: number,
    end: number,
    measured: boolean,
    pool: number,
) {
    const { inputs, jump, approach, leading, height, sample: native, geometry: store, frame: previous } = view;
    // Android protects both ends of a raw scrollTo until native confirms the move.
    const command = inputs.synchronous === true && !inputs.ios && view.pin?.owns;
    if (command) view.reserve ??= pool;
    // Resolve the end buffer before iOS acknowledges the jump. Discovering a shorter
    // prefix on the next commit can otherwise move the native scroll away from the end.
    const at = max(0, min(start, end)) - leading;
    // A fling can still draw its next step before the jump lands.
    const lead = start === jump?.origin ? jump.step : 0;
    const bounds =
        start === approach?.start
            ? { bottom: approach.bottom! - leading, top: approach.top! - leading }
            : (command && native) ||
                ((jump || view.late) && start !== scroll) ||
                (jump && inputs.ios && start !== end && abs(start - jump.origin) > height)
              ? { bottom: at + height + lead, top: at - (start !== scroll || !inputs.ios ? lead : 1.5 * view.distance) }
              : drawBounds(view, at, start === scroll ? native : undefined);

    // A taller measured row can push its neighbour just past the buffer.
    // Keep it for the next forward step without growing the window unboundedly.
    if (
        isNative &&
        measured &&
        view.forward &&
        !view.split &&
        !inputs.alwaysRender &&
        !view.headers &&
        previous.rows.length
    ) {
        const extra = store.offset(previous.rows.at(-1)!.index) - bounds.bottom;
        if (extra >= 0 && extra < view.distance / 2) bounds.bottom += extra + 0.001;
    }

    return bounds;
}

export function measurementAnchor<T>(view: Viewport<T>, anchor: number) {
    const { geometry } = view;
    // Scrolling back, the leading row can be a new estimate. Its own height
    // change must not displace a measured row already on screen.
    if (view.forward === false && geometry.columns === 1 && geometry.known(anchor) === undefined) {
        const bottom = view.scroll + view.height - view.leading;
        for (let i = anchor + 1; i < geometry.length && geometry.offset(i) < bottom; i++) {
            if (geometry.known(i) !== undefined) return i;
        }
    }
    return anchor;
}

export function trimAfterJump<T>(view: Viewport<T>, count: number) {
    const { released } = view;
    if (view.reserve === undefined) return;
    // Keep the destination and its usual recycling pool. Extra slots can stay empty.
    for (const row of released.values()) {
        if (count + released.size <= view.reserve!) break;
        released.delete(row.key);
        view.discard(row.slot, row.type);
    }
    view.reserve = undefined;
}

export function reserveSlots<T>(view: Viewport<T>, signals: import("./slots").Signal<T>[]) {
    // Reserve empty iOS slots before the first draw-distance expansion. No item renders until assigned.
    const { ios, getFixedItemSize } = view.inputs;
    const drawDistance = view.distance;
    if (ios && view.drawLimit === 50 && drawDistance > 50) {
        const used = signals.length;
        const { columns, length } = view.geometry;
        // The first rows show how many fill the window.
        const window = Math.ceil((used * (view.height + 2 * drawDistance)) / view.height) + columns;
        // Rows can turn out shorter than their estimate, so reserve more for those.
        const capacity = min(length, used + 64, getFixedItemSize ? window : max(32, 3 * used, window));
        while (signals.length < capacity) signals.push({});
    }
}

// Estimates move a header's inline position on most commits. Its last curve still draws it in the same place
// while every edge that moved is outside the mounted rows, where the header is pinned or out of sight.
export function holdsPin<T>(view: Viewport<T>, row: Row<T>, end: number, pin: Pin) {
    const { geometry, leading, scroll } = view;
    const inset = view.inputs.stickyHeaderConfig?.offset ?? 0;
    const size = geometry.size(row.index);
    // The rows can still surround an offset the host has yet to leave.
    const top = min(scroll, leading + geometry.offset(view.startBuffered)) - size - max(0, inset);
    const bottom = max(scroll + view.height, leading + geometry.offset(view.endBuffered + 1)) - min(0, inset);
    const far = (edge: number, next: number) => {
        next += leading - inset;
        return edge === next || max(edge, next) < top || min(edge, next) > bottom;
    };
    return (
        !view.split &&
        far(pin.start, row.top) &&
        far(pin.start + pin.distance, end) &&
        far(pin.start + pin.release!, end + size + max(0, inset))
    );
}

export function applyShift<T>(
    view: Viewport<T>,
    incoming: number,
    anchorEnd: boolean,
    restored: boolean,
    data: boolean,
) {
    const { inputs } = view;
    // Android would show new rows or sizes in a chat at its end before a separate write could correct them.
    const following = view.fling || view.deferred || view.nativeEnd;
    if (
        anchorEnd ||
        ((inputs.nativeAnchor === true || following) &&
            (view.overlap !== undefined || inputs.dataSource || following) &&
            restored)
    ) {
        // The host can stop forwarding position changes during the gesture.
        if (typeof inputs.nativeAnchor === "function" && !inputs.nativeAnchor()) return;
        view.shift += view.scroll - incoming;
        // Events already queued at rest still have the old offset. Taking one as motion would render its rows.
        if (view.nativeSize) {
            view.shiftFrom = view.deferred && data ? undefined : view.beforeShift ? view.shiftFrom : incoming;
            view.beforeShift = view.nativeSize;
        }
    }
}
