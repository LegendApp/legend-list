import type { DataSourceMutationBatch } from "@/types.base";
import type { Controls } from "./Controls";
import { lengthOf } from "./Geometry";
import type { ListProps } from "./useViewport";
import type { Row, Target, Viewport } from "./Viewport";

export { recordNativeScroll as recordScroll } from "@/utils/getScrollVelocity";

export function markerTranslation(shift: number, scale: number, fabricIOS: boolean) {
    // Fabric ignores changes of half a point or less. Beyond 2^21 float32 rounds some 2/3pt steps to half a point.
    const step = fabricIOS ? (Math.abs(shift) >= 2 ** 21 ? scale : Math.floor(scale / 2) + 1) : 1;
    return (Math.round((shift * scale) / step) * step) / scale;
}

export function nativeOffset<T>(controls: Controls<T>, value: number, width = controls.view.frame.total) {
    if (!controls.view.inputs?.inverted) return value;
    return controls.negativeRTL ? -value : Math.max(0, width - controls.view.height - value);
}

export function scrollTo<T>(controls: Controls<T>, offset: number, animated = false) {
    controls.host?.current?.scrollTo({
        [controls.props.horizontal ? "x" : "y"]: nativeOffset(controls, offset),
        animated,
    });
}

export function followEnd<T>(controls: Controls<T>, target: Target) {
    const native = controls.host?.current;
    if (!("end" in target) || !native?.scrollTo || native.getRawScrollOffset) return false;
    scrollTo(controls, controls.view.destination(target), true);
    return true;
}

function trackSeek<T>(view: Viewport<T>, offset: number) {
    if (!view.pin && view.seek !== undefined && Math.abs(offset - view.seek) > 1) view.seek = undefined;
}

export type WindowUpdate =
    | { generation: number; dragging: boolean }
    | { generation: number; window: NativeSample; confirm?: boolean }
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

// A stale request leaves the frame untouched. A confirmation can replace the observed offset.
export function applyWindow<T>(view: Viewport<T>, change: WindowUpdate) {
    if (change.generation !== view.generation) return;
    let offset = view.scroll;
    if ("dragging" in change) {
        if (change.dragging === (view.dragGeneration === view.generation)) return;
        if (change.dragging) {
            view.seek = undefined;
            view.drawLimit = Infinity;
        }
        view.dragGeneration = change.dragging ? view.generation : undefined;
        if (view.pin || change.dragging) return;
    } else if ("prepare" in change) {
        const { prepare, currentOffset } = change;
        const { pin, inputs } = view;
        if (prepare !== null) {
            // A native seek can arrive before the first post-paint buffer expansion.
            if (inputs.synchronous) view.drawLimit = Infinity;
            const source = currentOffset ?? offset;
            // A correction at the source would supersede the host's pending scroll command.
            const android = inputs.synchronous === true && !inputs.ios;
            const ownsOffset = !!change.animated || (android && Math.abs(prepare - source) > view.height);
            view.seek = ownsOffset && !change.animated ? prepare : undefined;
            view.pin = { destination: prepare, ownsOffset, source };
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
    const { scroll, deferred } = view;
    trackSeek(view, offset);
    if (delta < -1 && !endHeld(view)) view.queuedEnd = false;
    if (view.fling) view.approach = undefined;
    view.sample = undefined;
    if (view.inputs.synchronous && delta) view.drawLimit = Infinity;
    const step = Math.abs(delta);
    // A resize or a delayed drag event can reverse the apparent direction.
    const previousOffset = deferred?.observed ?? scroll;
    const resized = size !== undefined && view.nativeSize !== undefined && size !== view.nativeSize;
    const stride = scrollStride(view, delta, resized, speed);
    if (size !== undefined) view.nativeSize = size;
    if ((!resized || view.forward === undefined) && step >= 1 && delta * (offset - previousOffset) > 0)
        view.forward = delta > 0;
    if (deferred) deferred.observed = offset;
    return stride;
}

function scrollStride<T>(view: Viewport<T>, delta: number, resized: boolean, speed?: number) {
    const { inputs, height, headers, pin } = view;
    const { ios, synchronous, drawDistance = 250 } = inputs;
    const step = Math.abs(delta);
    // On iOS without native preparation, use deceleration to fill ahead for the next swipe.
    if (ios && !synchronous && view.drawLimit === Infinity) {
        if (view.fling || step > 2 * height || view.forward !== delta > 0) view.lastFastFlingAt = -Infinity;
        else if (!resized && speed !== undefined && !view.landing) {
            const now = performance.now();
            if (speed > 8) view.lastFastFlingAt = now;
            else if (speed <= 5) {
                const elapsed = now - view.lastFastFlingAt;
                if (elapsed >= 125 && elapsed < 1000)
                    return Math.max(0, Math.min(3 * drawDistance, 1.25 * height) - 1.5 * drawDistance);
            }
        }
    }
    // Android can draw a second step before the first step's rows mount.
    const ahead = synchronous === true || (!synchronous && !headers && !inputs.alwaysRender && step > drawDistance / 4);
    return ahead && !ios && !view.fling && !pin && !view.jump && step < drawDistance ? step : 0;
}

export function initialDelay<T>(props: ListProps<T>, ios?: boolean) {
    // An immediate iOS mount of fixed rows has already painted its estimated window.
    const painted =
        ios &&
        props.showImmediately &&
        !props.horizontal &&
        (props.numColumns ?? 1) === 1 &&
        props.getFixedItemSize &&
        !props.dataSource &&
        !props.initialScrollAtEnd &&
        props.initialScrollIndex == null &&
        props.initialScrollOffset == null;
    return painted ? 16 : 100;
}

export function seedHeight<T>(props: ListProps<T>, estimated?: number, windowSize?: () => number, ios?: boolean) {
    if (!props.initialScrollAtEnd && props.initialScrollIndex == null) return;
    return estimated ?? (ios && !props.horizontal ? windowSize?.() : undefined);
}

export function initialDrawLimit<T>(props: ListProps<T>, data: readonly T[] | undefined, ios?: boolean) {
    const { initialScrollIndex: initial, dataSource, drawDistance } = props;
    // Android can still be settling an interior target when the first scroll starts.
    const keepBuffer =
        ios === false &&
        typeof initial === "object" &&
        initial?.viewPosition &&
        initial.index !== lengthOf({ data, dataSource }) - 1;
    // Apps that start with a small buffer can widen it themselves without a second delay.
    return keepBuffer || (drawDistance ?? 250) <= 50 ? Infinity : 50;
}

export function needsInitialRows<T>(view: Viewport<T>) {
    const { start, end, geometry } = view;
    return view.frame.rows.some((row) => row.index >= start && row.index <= end && geometry.needsSize(row));
}

export function waitingForLayout<T>({ view, props, placing }: Controls<T>, first: boolean) {
    // Estimated bounds can mount cells before the host reports a real layout.
    if (props.showImmediately && !view.inputs.cross) return true;
    if (!first || !(props.onLoad || props.onReady || props.experimental_adaptiveRender)) return false;
    view.awaitingRows = needsInitialRows(view);
    return placing || view.awaitingRows;
}

// UIKit can consume the normal draw margin while React measures a batch.
// Keep the first paint and controller-owned windows on their existing paths.
export function iosLookahead<T>(view: Viewport<T>) {
    const { inputs, height } = view;
    const distance = inputs.drawDistance ?? 250;
    const initial = inputs.initialScrollIndex;
    if (
        !inputs.ios ||
        inputs.synchronous ||
        inputs.horizontal ||
        !inputs.recycleItems ||
        inputs.getFixedItemSize ||
        inputs.alwaysRender ||
        inputs.stickyHeaderIndices?.length ||
        view.geometry.columns > 1 ||
        distance <= 50 ||
        view.jump ||
        view.fling ||
        view.approach ||
        (view.forward === undefined && typeof initial === "object" && initial?.viewPosition)
    )
        return 0;
    // Keep the normal margin if it fits three rows. A tall first sample shouldn't
    // increase the render budget beyond the caller's estimate.
    const measured = view.geometry.estimate;
    const estimate =
        inputs.estimateFromRows === true ? measured : Math.min(inputs.estimatedItemSize ?? measured, measured);
    if (distance >= 2 * estimate) return 0;
    const target = Math.min(2 * height, 6 * estimate, 5 * distance);
    return target > 1.5 * distance ? target : 0;
}

export function drawBounds<T>(view: Viewport<T>, offset: number, native?: NativeSample) {
    if (native) return { bottom: offset + view.height + native.after, top: Math.max(0, offset - native.before) };
    const { inputs, height, drawLimit, pin } = view;
    const compact =
        inputs.synchronous === "macos" &&
        (view.dragGeneration === view.generation || (pin && Math.abs(pin.destination - pin.source) > height));
    const requested = inputs.drawDistance ?? 250;
    const buffer = compact ? 0 : Math.min(drawLimit ?? requested, requested);
    let { top, bottom } = view.bufferedBounds(offset, buffer);
    // Extend the existing lead, including the deceleration stride, without stacking them.
    // Limit the extra work when rows are much shorter than the estimate.
    const lead =
        drawLimit !== undefined && drawLimit > 50 && buffer ? Math.min(iosLookahead(view), 1.5 * drawLimit) : 0;
    if (lead) {
        const store = view.geometry;
        if (offset + height >= store.total - 1 || (view.forward === false && offset > 0)) {
            if (offset - lead < top && top > 0)
                top = Math.max(offset - lead, store.offset(Math.max(0, store.at(top) - 4)));
        } else if (offset + height + lead > bottom && bottom < store.total) {
            // Keep fractional measurement noise from including the next row.
            const limit = store.offset(store.at(bottom - 0.001) + 5) - 0.001;
            bottom = Math.max(bottom, Math.min(offset + height + lead, limit));
        }
    }
    // Without a preparation adapter UIKit can advance a full screen before Fabric commits.
    if (view.fling && inputs.ios && !inputs.synchronous && buffer) {
        if (view.forward) bottom = Math.max(bottom, offset + 2.5 * height);
        else top = Math.min(top, offset - 1.5 * height);
    }
    // Known native rows at the viewport boundary can be committed without extra measurements.
    if (inputs.native && inputs.getFixedItemSize && !inputs.synchronous && !buffer) bottom += 0.001;
    return { bottom, top: Math.max(0, top) };
}

export function endHeld<T>(view: Viewport<T>) {
    const p = view.pin;
    return (
        p &&
        (p.ownsOffset || view.inputs.synchronous === "macos") &&
        p.landing === undefined &&
        p.destination < p.source - 1
    );
}

type HostPosition = { extent: number; offset: number; restore: boolean; shift: number };

// Where the host should already be, and whether it needs a write even if that matches.
export function hostOffset<T>(controls: Controls<T>, host: HostPosition, end: number, seeded: boolean) {
    const { view, active } = controls;
    let expected = host.offset + view.shift - host.shift;
    // Fabric applies the seeded end via contentOffset in this mount. A queued scrollTo
    // can arrive after UIKit has already followed a smaller viewport.
    if (seeded && !controls.moving && !active && !host.restore && Math.abs(view.scroll - view.endOffset) < 1)
        expected = view.scroll;
    if (endHeld(view) && expected > end) expected = Math.max(view.minOffset, end);
    const writes =
        (host.restore && !active && !!view.inputs.maintainScrollAtEnd && (view.intent ?? view.nearEnd())) ||
        (!!view.inputs.inverted && host.extent !== end);
    return { expected, writes };
}

// Without a native driver the active header follows each scroll until the next one pushes it.
export function stickyTop<T>({ geometry, headers, inputs, leading }: Viewport<T>, { index }: Row<T>, scroll: number) {
    const line = scroll + (inputs.stickyHeaderConfig?.offset ?? 0) - leading;
    const following = headers!.next.get(index)!;
    return following === Infinity ? line : Math.min(line, geometry.offset(following) - geometry.size(index));
}

// The native host reports its own offset. Only the web list can scroll with a window or another element.
export function externalOffset<T>(_props: ListProps<T>, _host?: { getRawScrollOffset?(): number }): number | undefined {
    return undefined;
}

export function reached(offset: number, source: number, landing: number) {
    return (offset - landing) * Math.sign(landing - source) >= -1;
}

export function releaseRows<T>(
    view: Viewport<T>,
    available: Map<number | string, Row<T>>,
    discard: (row: Row<T>) => void,
    reuse: boolean,
    edit: DataSourceMutationBatch | undefined,
    android: boolean,
) {
    const { inputs, released } = view;
    // Native vertical rows keep their content where it was until another row claims the slot.
    const keep = !!inputs.native && !!inputs.recycleItems && !inputs.horizontal && !inputs.positionComponentInternal;

    for (const row of available.values()) {
        if (keep && !row.sticky) {
            released.set(row.key, row);
        } else {
            discard(row);
        }
    }
    if (!reuse) revalidate(view, edit, keep);
    if (!released.size) return;
    let candidates: Row<T>[] | undefined;
    // On Android, reuse a warm row before touching empty slots left by a jump.
    // Other types can only reuse rows released before this update.
    return (type: string | undefined) => {
        if (!android) {
            const spare = view.take(type);
            if (spare !== undefined) return spare;
        }
        if (!candidates) {
            const distance = (entry: Row<T>) =>
                Math.max(view.startBuffered - entry.index, entry.index - view.endBuffered);
            candidates = [...released.values()].sort((a, b) => distance(b) - distance(a));
        }
        let i = candidates.findIndex((entry) => entry.type === type);
        if (i < 0) {
            const other = view.take(type, true);
            if (other !== undefined) return other;
            i = candidates.findIndex((entry) => !available.has(reuse ? entry.index : entry.key));
            if (i < 0) return;
        }
        const [taken] = candidates.splice(i, 1);
        released.delete(taken.key);
        return taken.slot;
    };
}

// Follow each released row into new data and inputs. A row that cannot be followed empties its slot.
function revalidate<T>(view: Viewport<T>, edit: DataSourceMutationBatch | undefined, keep: boolean) {
    const store = view.geometry;
    // Array changes usually append or prepend. Other keys are not searched.
    const shift = store.length - view.dataLength;
    view.dataLength = store.length;
    for (const prior of view.released.values()) {
        // A new key extractor can change identity without changing data or generation.
        const next = (edit ? store.relocate?.(prior.index) : prior.index) ?? -1;
        const index = keep ? store.matchIndex(prior.key, next, edit ? 0 : shift) : undefined;
        const row =
            index === undefined
                ? undefined
                : view.describe(index, store.offset(index), store.item(index), prior.key, prior);
        if (row && row.slot >= 0) view.released.set(row.key, row);
        else {
            view.released.delete(prior.key);
            view.discard(prior.slot, prior.type);
        }
    }
}

// While React commits the newest target, native can still display the preceding write.
export function previousJump<T>(view: Viewport<T>) {
    const sent = view.jump?.sent;
    return sent?.at(sent.at(-1) === view.scroll ? -2 : -1);
}

export function windowOffsets<T>(view: Viewport<T>) {
    let native = view.sample;
    if (native && (native.generation !== view.generation || Math.abs(native.viewport - view.height) >= 1))
        native = view.sample = undefined;
    // Rows follow the native window. Observed motion and callbacks still use view.scroll.
    const scroll = native?.offset ?? view.scroll;

    const { approach, jump, pin } = view;
    const windows = [scroll];
    if (approach) windows.push(approach.start);
    else if (pin) windows.push(pin.source, pin.destination);
    else if (jump) {
        const last = previousJump(view);
        windows.push(jump.origin);
        if (last !== undefined && last !== jump.origin && last !== scroll) windows.push(last);
    }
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
    const command = inputs.synchronous === true && !inputs.ios && view.pin?.ownsOffset;
    if (command) view.commandPool ??= pool;
    // Resolve the end buffer before iOS acknowledges the jump. Discovering a shorter
    // prefix on the next commit can otherwise move the native scroll away from the end.
    const projected =
        (command && native) ||
        (jump && (start !== scroll || (inputs.ios && start !== end && Math.abs(start - jump.origin) > height)));
    const at = Math.max(0, Math.min(start, end)) - leading;
    const bounds =
        start === approach?.start
            ? { bottom: approach.bottom - leading, top: approach.top - leading }
            : projected
              ? { bottom: at + height, top: at }
              : drawBounds(view, at, start === scroll ? native : undefined);

    // A taller measured row can push its neighbour just past the buffer.
    // Keep it for the next forward step without growing the window unboundedly.
    if (measured && view.forward && !view.split && !inputs.alwaysRender && !view.headers && previous.rows.length) {
        const last = store.offset(previous.rows.at(-1)!.index);
        if (last >= bounds.bottom && last - bounds.bottom < (inputs.drawDistance ?? 250) / 2)
            bounds.bottom = last + 0.001;
    }

    return bounds;
}

export function measurementAnchor<T>(view: Viewport<T>, overlap: number | undefined, offset: number) {
    const { inputs, geometry: previous, leading } = view;
    const anchor = overlap ?? previous.at(offset - leading + (inputs.anchorOffset ?? 0));
    // During a reverse fling the leading row can be a new estimate. Its own
    // height change must not displace a measured row already on screen.
    if (
        inputs.nativeAnchor === "gesture" &&
        view.deferred &&
        view.forward === false &&
        previous.columns === 1 &&
        previous.known(anchor) === undefined
    ) {
        const bottom = offset + view.height - leading;
        for (let i = anchor + 1; i < previous.length && previous.offset(i) < bottom; i++) {
            if (previous.known(i) !== undefined) {
                return i;
            }
        }
    }
    return anchor;
}

export function trimAfterJump<T>(view: Viewport<T>, count: number) {
    if (view.commandPool === undefined) return;
    const { released } = view;
    // Keep the destination and its usual recycling pool. Extra slots can stay empty.
    for (const row of released.values()) {
        if (count + released.size <= view.commandPool) break;
        released.delete(row.key);
        view.discard(row.slot, row.type);
    }
    view.commandPool = undefined;
}

// A released row stays mounted at its own position until the viewport reclaims its slot.
// Only an ordinary row moves without rendering. Every other one empties its slot.
export function releasedRow<T>(
    view: Viewport<T>,
    signal: import("./slots").Signal<T>,
    slot: number,
    dirtyFrom: number,
): Row<T> | undefined {
    const row = signal.move && view.released.get(signal.row!.key);
    if (!row || row.slot !== slot) return;
    // A measurement above a released row moves it with the content.
    if (row.index <= dirtyFrom) return row;
    const top = view.geometry.offset(row.index);
    if (Math.abs(top - row.top) < 1e-7) return row;
    const next = { ...row, top };
    view.released.set(row.key, next);
    return next;
}

export function prepareSlots<T>(view: Viewport<T>, signals: import("./slots").Signal<T>[], count: number) {
    // Reserve empty iOS slots before the first draw-distance expansion. No item renders until assigned.
    const { ios, drawDistance = 250, estimatedItemSize = 0 } = view.inputs;
    if (!count && signals.length && ios && view.drawLimit === 50 && drawDistance > 50) {
        const used = signals.length;
        const { estimate, columns, gap, length } = view.geometry;
        const extent = view.height + 2 * drawDistance + estimatedItemSize;
        const window = (Math.floor(extent / (estimate + gap)) + 1) * columns;
        const capacity = Math.min(length, used + 64, Math.max(32, 3 * used, window));
        while (signals.length < capacity) signals.push({});
    }
    const store = view.geometry;
    const first = store.dirtyFrom;
    store.dirtyFrom = Infinity;
    return first;
}

export function applyShift<T>(
    view: Viewport<T>,
    incoming: number,
    beforePrepend: number | undefined,
    extent: number,
    anchorEnd: boolean,
    restored: boolean,
    corrected: boolean,
) {
    const { inputs } = view;
    if (inputs.ios && corrected && view.scroll !== incoming) view.frame.measurementCorrection = view.scroll;
    if (
        inputs.nativeAnchor &&
        (inputs.nativeAnchor === true || view.deferred) &&
        (anchorEnd || ((view.overlap !== undefined || view.deferred || inputs.dataSource) && restored))
    ) {
        if (inputs.ios && !inputs.synchronous && beforePrepend! < extent && view.scroll > incoming)
            view.beforePrepend = beforePrepend;
        view.shift += view.scroll - incoming;
    }
}
