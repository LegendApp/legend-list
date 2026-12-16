import { PrefixLayoutStore } from "@/core/PrefixLayoutStore";

export interface ListInputs<T> {
    data: readonly T[];
    dataVersion?: string | number;
    drawDistance: number;
    estimatedItemSize: number;
    initialScrollIndex?: number;
    keyExtractor: (item: T, index: number) => string;
    maintainScrollAtEnd?: boolean;
    maintainVisibleContentPosition?: boolean;
}

export interface Row<T> {
    index: number;
    item: T;
    key: string;
    slot: number;
    top: number;
}

export type Target = { index: number } | { offset: number } | { end: true };

interface Frame<T> {
    rows: Row<T>[];
    total: number;
}

type Update<T> =
    | { inputs: ListInputs<T>; height: number }
    | { frame: Frame<T>; measurements: [Row<T>, number][] }
    | { target: Target }
    | { observed: number }
    | { generation: number; prepare: number | null; currentOffset?: number };

export class Viewport<T> {
    private inputs!: ListInputs<T>;
    private geometry = new PrefixLayoutStore(0, 0);
    private measured = new Map<string, number>();
    private height = 0;
    private pending?: { source: number; destination: number; landing?: number };
    private nextSlot = 0;
    generation = 0;
    scroll = 0;
    frame: Frame<T> = { rows: [], total: 0 };

    positionAtIndex = (index: number) => this.geometry.getOffset(index);

    update(change: Update<T>) {
        const previous = this.geometry;
        const oldEnd = Math.max(0, previous.getTotalSize() - this.height);
        const following = this.inputs?.maintainScrollAtEnd && oldEnd - this.scroll <= this.height * 0.1;
        let offset = this.scroll;
        let target: Target | undefined;

        if ("inputs" in change) {
            const next = change.inputs;
            const before = this.inputs;
            const changed =
                next.data !== before?.data ||
                next.dataVersion !== before.dataVersion ||
                next.keyExtractor !== before.keyExtractor ||
                next.data.length !== previous.length;
            this.inputs = next;
            this.height = change.height;
            if (changed || next.estimatedItemSize !== previous.getEstimatedSize()) {
                this.generation++;
                this.pending = undefined;
                const store = new PrefixLayoutStore(next.data.length, next.estimatedItemSize);
                const anchorIndex = previous.findIndexAtOffset(offset);
                const anchor =
                    next.maintainVisibleContentPosition && this.frame.rows.find((row) => row.index === anchorIndex);
                const retained = new Map<string, number>();
                if (this.measured.size || anchor) {
                    for (let i = 0; i < next.data.length; i++) {
                        const key = next.keyExtractor(next.data[i]!, i);
                        const prior = this.measured.get(key);
                        if (prior !== undefined) {
                            retained.set(key, i);
                            store.setMeasuredSize(i, previous.getSize(prior));
                        }
                        if (anchor && key === anchor.key) offset = store.getOffset(i) + this.scroll - anchor.top;
                    }
                }
                this.geometry = store;
                this.measured = retained;
                if (!previous.length && next.initialScrollIndex !== undefined) {
                    target = { index: next.initialScrollIndex };
                }
            }
        } else if ("measurements" in change) {
            if (change.frame !== this.frame) return this.frame;
            const anchor = previous.findIndexAtOffset(offset);
            const oldTop = anchor === undefined ? 0 : previous.getOffset(anchor);
            let changed = false;
            for (const [row, size] of change.measurements) {
                this.measured.set(row.key, row.index);
                if (previous.setMeasuredSize(row.index, size)) changed = true;
            }
            if (!changed) return this.frame;
            if (anchor !== undefined && this.inputs.maintainVisibleContentPosition !== false) {
                offset += previous.getOffset(anchor) - oldTop;
            }
        } else if ("target" in change) {
            this.pending = undefined;
            target = change.target;
        } else if ("observed" in change) {
            offset = change.observed;
            const pin = this.pending;
            if (!pin) {
                const rows = this.frame.rows;
                const last = rows[rows.length - 1];
                const buffer = this.inputs.drawDistance;
                const bottom = offset + this.height + buffer;
                if (
                    last &&
                    offset >= 0 &&
                    offset <= oldEnd &&
                    bottom > last.top &&
                    (last.index === previous.length - 1 || bottom <= last.top + previous.getSize(last.index)) &&
                    rows[0]?.index === previous.findIndexAtOffset(Math.max(0, offset - buffer))
                ) {
                    this.scroll = offset;
                    return this.frame;
                }
            }
            if (pin?.landing !== undefined && reached(offset, pin.source, pin.landing)) this.pending = undefined;
        } else {
            if (change.generation !== this.generation) return this.frame;
            const { prepare, currentOffset } = change;
            const pin = this.pending;
            if (prepare !== null) {
                this.pending = { destination: prepare, source: currentOffset ?? offset };
            } else if (pin && currentOffset !== undefined && !reached(offset, pin.source, currentOffset)) {
                // The controller can acknowledge a landing before the host reports its scroll.
                pin.landing = currentOffset;
            } else {
                this.pending = undefined;
            }
        }

        const store = this.geometry;
        const total = store.getTotalSize();
        const end = Math.max(0, total - this.height);
        if (target) {
            offset =
                "end" in target
                    ? end
                    : "offset" in target
                      ? target.offset
                      : store.length
                        ? store.getOffset(Math.max(0, Math.min(target.index, store.length - 1)))
                        : 0;
        } else if (following && !this.pending && ("inputs" in change || "measurements" in change)) {
            offset = end;
        }
        this.scroll = Math.max(0, Math.min(offset, end));
        return this.publish(total, end);
    }

    private publish(total: number, end: number) {
        const { data, drawDistance, keyExtractor } = this.inputs;
        const rows: Row<T>[] = [];
        const available = new Map(this.frame.rows.map((row) => [row.key, row.slot]));
        const windows = this.pending
            ? [this.scroll, this.pending.source, this.pending.destination].sort((a, b) => a - b)
            : [this.scroll];
        let through = -1;
        for (const start of windows) {
            const top = Math.max(0, Math.min(start, end));
            const bottom = top + this.height + drawDistance;
            const range = this.geometry.findIndexRangeAtOffsets(Math.max(0, top - drawDistance), bottom);
            if (!range || range.end <= through) continue;
            this.geometry.forEachLayout(Math.max(through + 1, range.start), range.end, (index, y) => {
                if (y >= bottom) return;
                const item = data[index]!;
                const key = keyExtractor(item, index);
                const slot = available.get(key) ?? -1;
                available.delete(key);
                rows.push({ index, item, key, slot, top: y });
            });
            through = rows[rows.length - 1]?.index ?? through;
        }
        const free = available.values();
        let next = this.nextSlot;
        for (const row of rows) {
            if (row.slot !== -1) continue;
            row.slot = free.next().value ?? next++;
        }
        this.nextSlot = next;
        this.frame = { rows, total };
        return this.frame;
    }
}

function reached(offset: number, source: number, landing: number) {
    return (offset - landing) * Math.sign(landing - source) >= -1;
}
