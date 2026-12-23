import { append as recordSample } from "@/utils/getScrollVelocity";
import { abs, max, min } from "./math";
import type { Row } from "./Viewport";
import type * as Native from "./window.native";
export const recordScroll: typeof Native.recordScroll = (history, scroll, now) => {
    recordSample(history, scroll, now);
    return undefined;
};

export type { NativeSample, WindowUpdate } from "./window.native";

// A DOM scroll owner reports offsets directly and needs no native preparation or compensation.
const noop = () => undefined;
const disabled = () => false;
export const applyWindow: typeof Native.applyWindow = noop;
export const trimAfterJump: typeof Native.trimAfterJump = noop;
export const reserveSlots: typeof Native.reserveSlots = noop;
export const applyShift: typeof Native.applyShift = noop;
export const holdsPin: typeof Native.holdsPin = disabled;
export const reached: typeof Native.reached = disabled;
export const nativeOffset: typeof Native.nativeOffset = (_, value) => value;
export const followEnd: typeof Native.followEnd = disabled;
export const endHeld: typeof Native.endHeld = disabled;
export const observeMotion: typeof Native.observeMotion = (view, _offset, delta) => {
    if (abs(delta) >= 0.001) view.forward = delta > 0;
    return 0;
};
export const initialDelay: typeof Native.initialDelay = () => 100;
export const waitingForLayout: typeof Native.waitingForLayout = disabled;

// Preserve room for a compositor step even when the last wheel delta was small.
const compositorMargin = (requested: number, height: number, reserve = 0) =>
    max(requested, min(requested * 1.5, (height * 2) / 3) + reserve);
export const scrollLookahead: typeof Native.scrollLookahead = (view) =>
    view.inputs.horizontal ? 0 : compositorMargin(view.distance, view.height);

// Mounted rows usually keep their order. Finding each one beside the last is faster than mapping them all on every
// scroll step. Consecutive rows are found by position. The first new key maps the rest, so replacing them all stays linear.
export const previousRows: typeof Native.previousRows = <T>(
    before: Row<T>[],
    byIndex: boolean,
    forward: boolean,
    consecutive: boolean,
) => {
    const rows: (Row<T> | undefined)[] = [...before];
    const id = (row?: Row<T>) => (byIndex ? row?.index : row?.key);
    let last = 0;
    let positions: Map<number | string | undefined, number> | undefined;
    return {
        delete() {
            rows[last] = undefined;
            return true;
        },
        forEach(visit: (row: Row<T>) => void) {
            if (forward) rows.reverse();
            for (const row of rows) if (row) visit(row);
        },
        get(wanted: number | string) {
            let at: number | undefined = last;
            if (byIndex && consecutive) at = typeof wanted === "number" ? wanted - before[0]?.index : -1;
            else if (id(rows[at]) !== wanted && id(rows[++at]) !== wanted) {
                positions ??= new Map(before.map((row, i) => [id(row), i]));
                at = positions.get(wanted);
            }
            if (at === undefined) return;
            last = at;
            return rows[at];
        },
    };
};

export const releaseRows: typeof Native.releaseRows = (_view, available, discard) => {
    available.forEach(discard);
    return undefined;
};

// The browser host always has one contiguous window at the observed scroll offset.
export const windowOffsets: typeof Native.windowOffsets = (view) => [view.scroll];
export const windowBounds: typeof Native.windowBounds = (view, start, _scroll, end) =>
    drawBounds(view, max(0, min(start, end)) - view.leading);

export const measurementAnchor: typeof Native.measurementAnchor = (view, overlap, offset) =>
    overlap ?? view.geometry.at(offset - view.leading + (view.inputs.anchorOffset ?? 0));

export const drawBounds: typeof Native.drawBounds = (view, offset) => {
    const { inputs, height, drawLimit, geometry } = view;
    const requested = view.distance;
    const settled = drawLimit === Infinity && view.forward !== undefined && !view.request && !view.landing;
    // A vertical list without sticky headers keeps a reserve, so small steps can reuse the window.
    // The initial window stays small. A draw distance that already covers both margins is never exceeded.
    const buffer = settled
        ? compositorMargin(
              requested,
              height,
              inputs.horizontal || inputs.stickyHeaderIndices?.length ? 0 : min(requested / 3, height / 4),
          )
        : min(drawLimit ?? requested, requested);
    const bounds = settled ? { bottom: offset + height + buffer, top: offset - buffer } : view.bounds(offset, buffer);
    if (inputs.maintainScrollAtEnd && bounds.bottom > geometry.total)
        bounds.top = min(bounds.top, geometry.total - height - 2 * buffer);
    bounds.top = max(0, bounds.top);
    return bounds;
};
