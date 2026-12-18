import * as React from "react";

import { type Frame, type Row, stickyTravel, type Viewport } from "./Viewport";

export type Signal<T> = {
    top?: number;
    move?: (top: number) => void;
    row?: Row<T>;
    epoch?: number;
    layout?: false | number;
    notify?: (row: Row<T> | undefined) => void;
    // The renderer that last showed this released row. Its host keeps the content mounted offscreen.
    parked?: Render<T>;
};
// The host moves a parked row here and hides it from layout callbacks, accessibility and touches.
export const PARKED = -1e6;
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
    if (!row || (signal.parked && signal.parked !== render)) return null;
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
    render?: Render<T>;
    private epoch = 0;
    private rows?: Row<T>[];
    private generation?: number;
    private parked = new Map<string, Signal<T>>();

    constructor(private view?: Viewport<T>) {}

    assign(frame: Frame<T>) {
        if (frame.rows === this.rows) return;
        this.rows = frame.rows;
        this.needsMeasurement = false;
        const signals = this.signals;
        const count = signals.length;
        const epoch = ++this.epoch;
        const origin = this.view?.inputs?.alignItemsAtEnd ? frame.total : 0;
        // A data reset can change what a parked row would show.
        const stale = frame.generation !== this.generation;
        this.generation = frame.generation;
        for (const row of frame.rows) {
            while (signals.length <= row.slot) signals.push({});
            const signal = signals[row.slot];
            if (signal.parked) {
                this.parked.delete(signal.row!.key);
                signal.parked = undefined;
            }
            // An item shows in one place. Its parked copy elsewhere would duplicate the key.
            const twin = this.parked.get(row.key);
            if (twin) this.clear(twin);
            const prior = signal.row;
            signal.epoch = epoch;
            signal.row = row;
            // A measurement can reveal this cell or move the point where the next
            // header pushes this one, even when its item and position are unchanged.
            const view = this.view;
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
        if (signals.length > count) this.grow?.(signals.length);
        for (const signal of signals) {
            const row = signal.row;
            if (!row || signal.epoch === epoch || (signal.parked && !stale)) continue;
            // Only an ordinary native row can rebind its released content in place.
            if (stale || !signal.move || !this.render || row.sticky) this.clear(signal);
            else {
                signal.parked = this.render;
                this.parked.set(row.key, signal);
                signal.top = PARKED;
                signal.move(PARKED);
            }
        }
    }

    private clear(signal: Signal<T>) {
        if (signal.parked) this.parked.delete(signal.row!.key);
        signal.parked = signal.row = undefined;
        signal.notify?.(undefined);
    }

    // Parked content belongs to the renderer that released it, including its hosts and sticky headers.
    discard() {
        for (const signal of this.parked.values()) this.clear(signal);
    }
}

// A larger pool mounts its new slots without rendering the list.
const Pool = React.memo(function RenderPool<T>({ slots, render }: { slots: Slots<T>; render: Render<T> }) {
    const [size, grow] = React.useState(slots.signals.length);
    React.useLayoutEffect(() => {
        slots.render = render;
        slots.discard();
    }, [slots, render]);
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
