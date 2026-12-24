import { recordScroll as recordSample } from "@/utils/getScrollVelocity";
import { abs, max, min } from "./math";
import type * as Native from "./window.native";
export const recordScroll: typeof Native.recordScroll = recordSample;

export type { NativeSample, WindowUpdate } from "./window.native";

// A DOM scroll owner reports offsets directly and needs no native preparation or compensation.
const noop = () => undefined;
const disabled = () => false;
const zero = () => 0;
export const applyWindow: typeof Native.applyWindow = noop;
export const trimAfterJump: typeof Native.trimAfterJump = noop;
export const releasedRow: typeof Native.releasedRow = noop;
export const prepareSlots: typeof Native.prepareSlots = zero;
export const applyShift: typeof Native.applyShift = noop;
export const stickyTop: typeof Native.stickyTop = (_view, row) => row.top;
// A window or an external element can scroll past either end of the list.
export const externalOffset: typeof Native.externalOffset = (props, host) =>
    props.useWindowScroll || ("scrollElement" in props && props.scrollElement)
        ? host?.getRawScrollOffset?.()
        : undefined;
export const endHeld: typeof Native.endHeld = disabled;
export const reached: typeof Native.reached = disabled;
export const nativeOffset: typeof Native.nativeOffset = (_, value) => value;
export const followEnd: typeof Native.followEnd = disabled;
export const hostOffset: typeof Native.hostOffset = (_, host) => ({ expected: host.offset, writes: false });
export const seedHeight: typeof Native.seedHeight = noop;
export const observeMotion: typeof Native.observeMotion = (view, _offset, delta) => {
    if (abs(delta) >= 0.001) view.forward = delta > 0;
    return 0;
};
export const initialDelay: typeof Native.initialDelay = () => 100;
// Apps that start with a small buffer can widen it themselves without a second delay.
export const initialDrawLimit: typeof Native.initialDrawLimit = ({ drawDistance }) =>
    (drawDistance ?? 250) <= 50 ? Infinity : 50;
export const waitingForLayout: typeof Native.waitingForLayout = disabled;
export const iosLookahead: typeof Native.iosLookahead = zero;

export const releaseRows: typeof Native.releaseRows = (_view, available, discard) => {
    available.forEach(discard);
    return undefined;
};

// The browser has one window at the scroll offset already clamped by Viewport.
export const windowOffsets: typeof Native.windowOffsets = (view) => [view.scroll];
export const windowBounds: typeof Native.windowBounds = (view, start) => drawBounds(view, start - view.leading);

export const measurementAnchor: typeof Native.measurementAnchor = (view, overlap, offset) =>
    overlap ?? view.geometry.at(offset - view.leading + (view.inputs.anchorOffset ?? 0));

export const drawBounds: typeof Native.drawBounds = (view, offset) => {
    const { inputs, height, drawLimit, geometry } = view;
    const requested = inputs.drawDistance ?? 250;
    const settled = drawLimit === Infinity && view.forward !== undefined && !view.request && !view.landing;
    // The compositor can reverse one step before JS sees it. Cover that step on either side.
    const buffer = settled
        ? max(requested, min(requested * 1.5, (height * 2) / 3))
        : min(drawLimit ?? requested, requested);
    const bounds = view.bufferedBounds(offset, buffer, settled);
    if (inputs.maintainScrollAtEnd && bounds.bottom > geometry.total)
        bounds.top = min(bounds.top, geometry.total - height - 2 * buffer);
    bounds.top = max(0, bounds.top);
    return bounds;
};
