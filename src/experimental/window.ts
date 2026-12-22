import { recordScroll as recordSample } from "@/utils/getScrollVelocity";
import type * as Native from "./window.native";
export const recordScroll: typeof Native.recordScroll = recordSample;

export type { NativeSample, WindowUpdate } from "./window.native";

// A DOM scroll owner reports offsets directly and needs no native preparation or compensation.
const noop = () => undefined;
const disabled = () => false;
export const applyWindow: typeof Native.applyWindow = noop;
export const trimAfterJump: typeof Native.trimAfterJump = noop;
export const reserveSlots: typeof Native.reserveSlots = noop;
export const applyShift: typeof Native.applyShift = noop;
export const reached: typeof Native.reached = disabled;
export const reposition: typeof Native.reposition = disabled;
export const nativeOffset: typeof Native.nativeOffset = (_, value) => value;
export const followEnd: typeof Native.followEnd = disabled;
export const endHeld: typeof Native.endHeld = disabled;
export const observeMotion: typeof Native.observeMotion = (view, _offset, delta) => {
    if (Math.abs(delta) >= 0.001) view.forward = delta > 0;
    return 0;
};
export const initialDelay: typeof Native.initialDelay = () => 100;
export const waitingForLayout: typeof Native.waitingForLayout = disabled;

// Preserve room for a compositor step even when the last wheel delta was small.
const compositorMargin = (requested: number, height: number) =>
    Math.max(requested, Math.min(requested * 1.5, (height * 2) / 3));
export const scrollLookahead: typeof Native.scrollLookahead = (view) =>
    view.inputs.horizontal ? 0 : compositorMargin(view.inputs.drawDistance ?? 250, view.height);

export const releaseRows: typeof Native.releaseRows = (_view, available, discard) => {
    available.forEach(discard);
    return undefined;
};

// The browser host always has one contiguous window at the observed scroll offset.
export const windowOffsets: typeof Native.windowOffsets = (view) => [view.scroll];
export const windowBounds: typeof Native.windowBounds = (view, start, _scroll, end) =>
    drawBounds(view, Math.max(0, Math.min(start, end)) - view.leading);

export const measurementAnchor: typeof Native.measurementAnchor = (view, overlap, offset) =>
    overlap ?? view.geometry.at(offset - view.leading + (view.inputs.anchorOffset ?? 0));

export const drawBounds: typeof Native.drawBounds = (view, offset) => {
    const { inputs, height, drawLimit, geometry } = view;
    const requested = inputs.drawDistance ?? 250;
    const settled = drawLimit === Infinity && view.forward !== undefined && !view.request && !view.landing;
    // Only a vertical list without sticky headers reuses this extra space.
    // Keep the initial window small and bound extra rows on lists with a large draw distance.
    const buffer = settled
        ? compositorMargin(requested, height) +
          (inputs.horizontal || inputs.stickyHeaderIndices?.length ? 0 : Math.min(requested / 3, height / 4))
        : Math.min(drawLimit ?? requested, requested);
    const bounds = settled
        ? { bottom: offset + height + buffer, top: offset - buffer }
        : view.bufferedBounds(offset, buffer);
    if (inputs.maintainScrollAtEnd && bounds.bottom > geometry.total)
        bounds.top = Math.min(bounds.top, geometry.total - height - 2 * buffer);
    bounds.top = Math.max(0, bounds.top);
    return bounds;
};
