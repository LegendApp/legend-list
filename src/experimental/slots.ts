import * as React from "react";

import type { Frame, Row } from "./Viewport";

type Signal<T> = {
    row?: Row<T>;
    epoch?: number;
    notify?: (row: Row<T> | undefined) => void;
};
type Render<T> = (row: Row<T>) => React.ReactElement;

function Slot<T>({ signal, render }: { signal: Signal<T>; render: Render<T> }) {
    const [row, setRow] = React.useState(signal.row);
    React.useLayoutEffect(() => {
        signal.notify = setRow;
        // A layout effect in another row can publish before this subscription attaches.
        if (signal.row !== row) setRow(signal.row);
        return () => {
            signal.notify = undefined;
        };
    }, [signal]);
    return row ? render(row) : null;
}

function unchanged<T>(a: Row<T>, b: Row<T>) {
    return (
        a.key === b.key &&
        a.index === b.index &&
        a.last === b.last &&
        a.lastRow === b.lastRow &&
        Object.is(a.item, b.item) &&
        a.top === b.top &&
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
    private epoch = 0;
    private rows?: Row<T>[];

    assign(frame: Frame<T>) {
        if (frame.rows === this.rows) return;
        this.rows = frame.rows;
        const signals = this.signals;
        const epoch = ++this.epoch;
        for (const row of frame.rows) {
            while (signals.length <= row.slot) signals.push({});
            const signal = signals[row.slot];
            const prior = signal.row;
            signal.epoch = epoch;
            signal.row = row;
            if (!prior || (prior !== row && !unchanged(prior, row))) signal.notify?.(row);
        }
        for (const signal of signals) {
            if (signal.row && signal.epoch !== epoch) {
                signal.row = undefined;
                signal.notify?.(undefined);
            }
        }
    }
}

// Individual slot updates and the list frame share React's update priority.
export function useRows<T>(slots: Slots<T> | undefined, frame: Frame<T>, render: Render<T>, reverse = false) {
    const direct = slots ? undefined : frame.rows;
    return React.useMemo(() => {
        if (slots) return slots.signals.map((signal, key) => React.createElement(Slot<T>, { key, render, signal }));
        const rows = reverse ? direct!.slice().sort((a, b) => a.slot - b.slot) : direct!;
        return rows.map(render);
    }, [slots, slots?.signals.length, render, direct, reverse]);
}
