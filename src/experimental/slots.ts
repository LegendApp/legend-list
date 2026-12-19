import * as React from "react";

import { type Frame, type Row, stickyTravel, type Viewport } from "./Viewport";

export type Signal<T> = {
    top?: number;
    move?: (top: number) => void;
    row?: Row<T>;
    epoch?: number;
    layout?: false | number;
    notify?: (row: Row<T> | undefined) => void;
};
type Render<T> = (row: Row<T>) => React.ReactElement;

type SlotProps<T> = { signal: Signal<T>; render: Render<T> };

const Slot = React.memo(function RenderSlot<T>({ signal, render }: SlotProps<T>) {
    const [row, setRow] = React.useState(signal.row);
    React.useLayoutEffect(() => {
        signal.notify = setRow;
        // A layout effect in another row can publish before this subscription attaches.
        if (signal.row !== row) setRow(signal.row);
        return () => {
            signal.notify = undefined;
        };
    }, [signal]);
    if (!row) return null;
    // If the renderer changes, include moves delivered directly to the host.
    const current = signal.row;
    return render(signal.move && current && unchanged(row, current) ? current : row);
}) as <T>(props: SlotProps<T>) => React.ReactElement | null;

function unchanged<T>(a: Row<T>, b: Row<T>) {
    return (
        a.key === b.key &&
        a.index === b.index &&
        a.last === b.last &&
        a.lastRow === b.lastRow &&
        Object.is(a.item, b.item) &&
        a.left === b.left &&
        a.width === b.width &&
        a.fixed === b.fixed &&
        a.type === b.type &&
        a.version === b.version &&
        a.sticky === b.sticky
    );
}

export class Slots<T> {
    readonly signals: Signal<T>[] = [];
    needsMeasurement = false;
    grow?: (size: number) => void;
    private epoch = 0;
    private rows?: Row<T>[];

    constructor(private view?: Viewport<T>) {}

    assign(frame: Frame<T>) {
        if (frame.rows === this.rows) return;
        this.rows = frame.rows;
        this.needsMeasurement = false;
        const signals = this.signals;
        const count = signals.length;
        const epoch = ++this.epoch;
        const view = this.view;
        const origin = view?.inputs?.alignItemsAtEnd ? frame.total : 0;
        for (const row of frame.rows) {
            while (signals.length <= row.slot) signals.push({});
            const signal = signals[row.slot];
            const prior = signal.row;
            signal.epoch = epoch;
            signal.row = row;
            // A measurement can reveal this cell or move the point where the next
            // header pushes this one, even when its item and position are unchanged.
            const unknown = view && !row.fixed && view.geometry.known(row.index) === undefined;
            if (unknown) this.needsMeasurement = true;
            // Web headers pin with CSS. Only native rows need their push boundary.
            const following = view?.inputs.native ? view.headers?.next.get(row.index) : undefined;
            const layout =
                unknown && view.inputs.experimental_hideItemsUntilMeasured
                    ? false
                    : following !== undefined
                      ? stickyTravel(view!.geometry, row.index, following, 0)
                      : undefined;
            const previous = signal.layout;
            const changed =
                typeof layout === "number" && typeof previous === "number"
                    ? Math.abs(layout - previous) > 1e-7
                    : layout !== previous;
            if (changed) signal.layout = layout;
            // A taller message moves the end and all later rows together.
            const top = row.top - origin;
            if (signal.top === undefined || Math.abs(signal.top - top) > 1e-7) {
                signal.top = top;
                signal.move?.(top);
            }
            if (prior === row && !changed) continue;
            const moved = prior?.top !== row.top;
            if (changed || !prior || (moved && !signal.move) || !unchanged(prior, row))
                signal.notify?.(prior === row ? { ...row } : row);
        }
        // Reserve empty iOS slots before the first draw-distance expansion. No item renders until assigned.
        if (
            !count &&
            signals.length &&
            view?.inputs.ios &&
            view.drawLimit === 50 &&
            (view.inputs.drawDistance ?? 250) > 50
        ) {
            const used = signals.length;
            const capacity = Math.min(view.geometry.length, Math.max(32, Math.min(3 * used, used + 64)));
            while (signals.length < capacity) signals.push({});
        }
        if (signals.length > count) this.grow?.(signals.length);
        // A released native row stays mounted at its own position until the viewport reclaims its slot.
        // Only an ordinary native row moves without rendering. Every other one empties its slot.
        const released = view?.released;
        for (let slot = 0; slot < signals.length; slot++) {
            const signal = signals[slot];
            const row = signal.row;
            if (!row || signal.epoch === epoch) continue;
            const kept = signal.move && released?.get(row.key);
            if (!kept || kept.slot !== slot) {
                signal.row = undefined;
                signal.notify?.(undefined);
                continue;
            }
            signal.row = kept;
            const top = kept.top - origin;
            if (signal.top === undefined || Math.abs(signal.top - top) > 1e-7) {
                signal.top = top;
                signal.move!(top);
            }
            if (kept !== row && !unchanged(row, kept)) signal.notify?.(kept);
        }
    }
}

// A larger pool mounts its new slots without rendering the list.
const Pool = React.memo(function RenderPool<T>({ slots, render }: { slots: Slots<T>; render: Render<T> }) {
    const [size, grow] = React.useState(slots.signals.length);
    React.useLayoutEffect(() => {
        slots.grow = grow;
        grow(slots.signals.length);
        return () => {
            slots.grow = undefined;
        };
    }, [slots]);
    return React.useMemo(
        () => slots.signals.slice(0, size).map((signal, key) => React.createElement(Slot<T>, { key, render, signal })),
        [slots, size, render],
    );
}) as <T>(props: { slots: Slots<T>; render: Render<T> }) => React.ReactElement;

// Individual slot updates and the list frame share React's update priority.
export function useRows<T>(slots: Slots<T> | undefined, frame: Frame<T>, render: Render<T>, reverse = false) {
    const direct = slots ? undefined : frame.rows;
    return React.useMemo(() => {
        if (slots) return React.createElement(Pool<T>, { render, slots });
        const rows = reverse ? direct!.slice().sort((a, b) => a.slot - b.slot) : direct!;
        return rows.map(render);
    }, [slots, render, direct, reverse]);
}
