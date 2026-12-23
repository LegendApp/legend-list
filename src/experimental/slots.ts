import type * as React from "react";

import { isNative } from "./host";
import { abs } from "./math";
import { createElement, memo, useLayoutEffect, useMemo, useReducer, useRef, useState } from "./reactHooks";
import { type Frame, type Row, stickyTravel, type Viewport } from "./Viewport";
import { differs } from "./validation";
import { holdsPin, reserveSlots } from "./window";

export type Signal<T> = {
    // On native, a negative value counts from the end of the content.
    top?: number;
    pin?: import("./nativeSticky").Pin;
    move?: (top: number) => void;
    row?: Row<T>;
    epoch?: number;
    // Where the next header stops this one, or -1 while the cell is hidden.
    layout?: number;
    notify?: (row: Row<T> | undefined) => void;
};
type Render<T> = (row: Row<T>) => React.ReactElement;

// Lets a store outside React update one mounted component.
export function useListener<K extends string, V>(
    target: { [P in K]?: V },
    name: K,
    set: V & {},
    mounted?: () => unknown,
) {
    useLayoutEffect(() => {
        target[name] = set;
        mounted?.();
        return () => {
            target[name] = undefined;
        };
    }, [target]);
}

type SlotProps<T> = { signal: Signal<T>; render: Render<T> };

const Slot = memo(function RenderSlot<T>({ signal, render }: SlotProps<T>) {
    const [row, setRow] = useState(signal.row);
    // A layout effect in another row can publish before this subscription attaches.
    useListener(signal, "notify", setRow, () => signal.row !== row && setRow(signal.row));
    if (!row) return null;
    // If the renderer changes, include moves delivered directly to the host or its origin.
    const current = signal.row;
    return render(current && unchanged(row, current) ? current : row);
}) as <T>(props: SlotProps<T>) => React.ReactElement | null;

const rowKeys = [
    "key",
    "index",
    "last",
    "lastRow",
    "item",
    "left",
    "width",
    "fixed",
    "type",
    "version",
    "sticky",
] as const;
function unchanged<T>(a: Row<T>, b: Row<T>) {
    return !differs(a, b, rowKeys);
}

function place<T>(signal: Signal<T>, row: Row<T>, origin: number, layoutChanged: boolean) {
    const prior = signal.row;
    signal.row = row;
    // A change above a message can leave its distance from the end unchanged.
    // When only the end moved, keep the message at its distance from the start.
    const last = signal.top;
    let top = row.top - origin;
    if (isNative && (top >= 0 || (prior?.top === row.top && last !== top))) top = row.top;
    const moved = last === undefined || abs(last - top) > 1e-7;
    if (moved) {
        signal.top = top;
        signal.move?.(top);
    }
    // A native header is placed from the start even when its list is aligned to the end.
    if (
        layoutChanged ||
        !prior ||
        (!signal.move && (moved || (isNative && prior.top !== row.top))) ||
        (prior !== row && !unchanged(prior, row))
    )
        signal.notify?.(prior === row ? { ...row } : row);
}

export class Slots<T> {
    readonly signals: Signal<T>[] = [];
    needsMeasurement?: boolean;
    grow?: (size: number) => void;
    private epoch = 0;
    private rows?: Row<T>[];

    constructor(private view?: Viewport<T>) {}

    assign(frame: Frame<T>, origin = this.view?.inputs?.alignItemsAtEnd ? frame.total : 0) {
        if (frame.rows === this.rows) return;
        this.rows = frame.rows;
        this.needsMeasurement = false;
        const { signals, view } = this;
        const count = signals.length;
        const epoch = ++this.epoch;
        for (const row of frame.rows) {
            while (signals.length <= row.slot) signals.push({});
            const signal = signals[row.slot];
            signal.epoch = epoch;
            // A measurement can reveal this cell or move the point where the next
            // header pushes this one, even when its item and position are unchanged.
            const unknown = view?.geometry.needsSize(row);
            if (unknown) this.needsMeasurement = true;
            // Web headers pin with CSS. Only native rows need their push boundary.
            const following = isNative ? view?.headers?.next.get(row.index) : undefined;
            const layout =
                unknown && view?.inputs.experimental_hideItemsUntilMeasured
                    ? -1
                    : following !== undefined
                      ? stickyTravel(view!.geometry, row.index, following, 0)
                      : undefined;
            const prior = signal.row;
            const pin = signal.pin;
            // A header reads the live geometry as it renders, so only the committed curve can be out of date.
            if (
                isNative &&
                pin &&
                prior &&
                layout! > 0 &&
                signal.layout !== -1 &&
                unchanged(prior, row) &&
                holdsPin(view!, row, layout!, pin)
            )
                continue;
            const changed = !!pin || layout !== signal.layout;
            signal.layout = layout;
            place(signal, row, origin, changed);
        }
        let dirtyFrom = 0;
        if (isNative && view) {
            dirtyFrom = view.geometry.dirtyFrom;
            view.geometry.dirtyFrom = Infinity;
        }
        if (!count && view && signals.length) reserveSlots(view, signals);
        if (signals.length > count) this.grow?.(signals.length);
        // A released native row stays mounted at its own position until the viewport reclaims its slot.
        // Only an ordinary native row moves without rendering. Every other one empties its slot.

        for (let slot = 0; slot < count; slot++) {
            const signal = signals[slot];
            const row = signal.row;
            if (!row || signal.epoch === epoch) continue;
            let kept = isNative && signal.move ? view?.released.get(row.key) : undefined;
            if (isNative && view && kept?.slot === slot) {
                // A released row still on screen moves with measurements above it.
                const top = kept.index > dirtyFrom ? view.geometry.offset(kept.index) : kept.top;
                if (abs(top - kept.top) > 1e-7) {
                    kept = { ...kept, top };
                    view.released.set(kept.key, kept);
                }
                place(signal, kept, origin, false);
            } else {
                signal.row = undefined;
                signal.notify?.(undefined);
            }
        }
    }
}

// A larger pool mounts its new slots without rendering the list.
export const Pool = memo(function RenderPool<T>({ slots, render }: { slots: Slots<T>; render: Render<T> }) {
    // Counts changes. A replaced pool can return to the same size within one batch.
    const [grown, grow] = useReducer((count: number) => count + 1, 0);
    const cells = useMemo(
        () => slots.signals.map((signal, key) => createElement(Slot<T>, { key, render, signal })),
        [slots, grown, render],
    );
    useListener(slots, "grow", grow, () => slots.signals.length !== cells.length && grow());
    return cells;
}) as <T>(props: { slots: Slots<T>; render: Render<T> }) => React.ReactElement;

type LineProps<T> = { render: Render<T>; row: Row<T>; state: unknown };
// A retained row object has not changed. Its element stays until the renderer or the other state it reads does.
export const Line = memo(function RenderLine<T>({ render, row }: LineProps<T>) {
    return render(row);
}) as <T>(props: LineProps<T>) => React.ReactElement;

// The latest published frame, read by the list and its commits as they render.
export type Stream<T> = {
    frame: Frame<T>;
    // The frame a native child last committed. A later list render must not run it again.
    ran?: Frame<T>;
    // Web rows are placed from an origin, so a size change before them moves one element.
    place?: (view: Viewport<T>, next: Frame<T>) => number;
    notify?: (next: Frame<T>) => void;
    // The list has a render queued, which also commits any newer frame.
    queued?: boolean;
    same?: (next: Frame<T>) => boolean;
};

// Commits frames that leave the list's own render unchanged, so the list and its
// scroll wrapper only render when their props or shape change.
export function Commit<T>({
    stream,
    frame,
    same,
    run,
    outdated,
    children,
}: {
    stream: Stream<T>;
    frame: Frame<T>;
    same: (next: Frame<T>) => boolean;
    run: (frame: Frame<T>) => (() => void) | undefined | void;
    // Omitted while the frame previews data that no published frame shows yet.
    outdated?: () => boolean;
    children: (frame: Frame<T>, hold: (rows: () => React.ReactNode) => React.ReactNode) => React.ReactNode;
}) {
    const [own, setOwn] = useState<Frame<T>>();
    const shown = own === stream.frame && outdated ? own : frame;
    useListener(stream, "notify", setOwn);
    useLayoutEffect(() => {
        stream.same = same;
        stream.queued = false;
    }, [same]);
    // A newer frame commits on its own. The list commits frames it renders.
    useLayoutEffect(() => {
        if (shown === frame) return;
        stream.ran = shown;
        const cancel = run(shown);
        return () => {
            // Revealing a hidden list runs its frame again.
            stream.ran = undefined;
            cancel?.();
        };
    }, [shown]);
    // New props render before the layout effect places their rows. The committed rows stay until then,
    // with the renderer that made them.
    const committed = useRef<React.ReactNode>(undefined);
    let rows: React.ReactNode;
    useLayoutEffect(() => {
        committed.current = rows;
    });
    return children(shown, (next) => {
        rows = committed.current && outdated?.() ? committed.current : next();
        return rows;
    });
}
