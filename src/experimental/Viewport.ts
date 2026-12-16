import type { DataSource } from "@/data-source";
import type { CollectionChange } from "@/types.internal";
import { Geometry } from "./Geometry";

export interface ListInputs<T> {
    data?: readonly T[];
    dataSource?: DataSource<T>;
    dataVersion?: string | number;
    drawDistance?: number;
    synchronous?: boolean;
    estimatedItemSize: number;
    getFixedItemSize?: (item: T, index: number, type: string) => number | undefined;
    getItemType?: (item: T, index: number) => string;
    initialScrollAtEnd?: boolean;
    initialScrollIndex?: number | IndexTarget;
    initialScrollOffset?: number;
    keyExtractor?: (item: T, index: number) => string;
    maintainScrollAtEnd?: boolean;
    maintainVisibleContentPosition?: boolean;
    numColumns?: number;
    overrideItemLayout?: (layout: { span?: number }, item: T, index: number, maxColumns: number) => void;
}

export interface Row<T> {
    fixed: boolean;
    index: number;
    item: T | undefined;
    key: string;
    left: `${number}%`;
    width: `${number}%`;
    slot: number;
    version?: number;
    top: number;
}

export interface IndexTarget {
    index: number;
    viewPosition?: number;
    viewPositionFallback?: "start" | "end";
    viewOffset?: number;
}

export type Target = IndexTarget | { offset: number } | { end: true; viewOffset?: number };

export interface Frame<T> {
    generation: number;
    rows: Row<T>[];
    total: number;
}

type Update<T> =
    | { inputs: ListInputs<T>; height: number; edit?: CollectionChange }
    | { frame: Frame<T>; measurements: [Row<T>, number][] }
    | { target: Target }
    | { observed: number }
    | { generation: number; prepare: number | null; currentOffset?: number };

export class Viewport<T> {
    private inputs!: ListInputs<T>;
    private revision?: number;
    private initialTarget?: Target;
    private geometry = new Geometry<T>();
    private measured = new Map<string, number>();
    private height = 0;
    private pending?: { source: number; destination: number; landing?: number };
    private nextSlot = 0;
    generation = 0;
    scroll = 0;
    frame: Frame<T> = { generation: 0, rows: [], total: 0 };

    positionAtIndex = (index: number) => this.geometry.offset(index);

    mutate(source: DataSource<T>, edit: CollectionChange) {
        if (this.inputs?.dataSource !== source) return this.frame;
        if (this.revision !== edit.previousRevision) return this.update({ height: this.height, inputs: this.inputs });
        if (edit.content) {
            this.revision = edit.revision;
            let rows: Row<T>[] | undefined;
            const frame = this.frame;
            for (let i = 0; i < frame.rows.length; i++) {
                const row = frame.rows[i];
                if (!edit.content.has(row.index)) continue;
                rows ??= frame.rows.slice();
                rows[i] = { ...row, item: source.getItem(row.index), version: edit.revision };
            }
            if (rows) this.frame = { ...frame, rows };
            return this.frame;
        }
        return this.update({ edit, height: this.height, inputs: this.inputs });
    }

    update(change: Update<T>) {
        if (!this.inputs && !("inputs" in change)) {
            if ("target" in change) this.initialTarget = change.target;
            return this.frame;
        }
        const previous = this.geometry;
        const oldEnd = Math.max(0, previous.total - this.height);
        const following = this.inputs?.maintainScrollAtEnd && oldEnd - this.scroll <= this.height * 0.1;
        let offset = this.scroll;
        let target = this.initialTarget;
        this.initialTarget = undefined;

        if ("inputs" in change) {
            const next = change.inputs;
            const before = this.inputs;
            const repacked =
                next.numColumns !== before?.numColumns || next.overrideItemLayout !== before?.overrideItemLayout;
            const source = next.dataSource;
            const revision = source?.getRevision();
            const changed =
                source !== before?.dataSource ||
                this.revision !== revision ||
                repacked ||
                next.data !== before?.data ||
                next.dataVersion !== before.dataVersion ||
                next.keyExtractor !== before.keyExtractor ||
                next.getFixedItemSize !== before.getFixedItemSize ||
                next.getItemType !== before.getItemType ||
                (source?.getLength() ?? next.data?.length) !== previous.length;
            const reset = source !== before?.dataSource || (this.revision !== revision && !change.edit?.relocate);
            this.revision = revision;
            this.inputs = next;
            this.height = change.height;
            if (changed || next.estimatedItemSize !== previous.estimate) {
                this.generation++;
                this.pending = undefined;
                const store = new Geometry(next);
                const anchorIndex = previous.at(offset);
                const anchor =
                    next.maintainVisibleContentPosition && this.frame.rows.find((row) => row.index === anchorIndex);
                const retained = new Map<string, number>();
                function retain(key: string, prior: number, index: number) {
                    if (!repacked && (!next.getFixedItemSize || !store.resolve(index))) {
                        retained.set(key, index);
                        store.measure(index, previous.size(prior));
                    }
                }
                if (source) {
                    const relocate = change.edit?.relocate;
                    if (!reset && !repacked) {
                        for (const [key, prior] of this.measured) {
                            const index = relocate ? relocate(prior, true) : prior;
                            if (index >= 0) retain(key, prior, index);
                        }
                    }
                    if (anchor) {
                        const index = reset
                            ? source.getIndex(anchor.key)
                            : (relocate?.(anchor.index, false) ?? anchor.index);
                        if (
                            index !== undefined &&
                            index >= 0 &&
                            index < store.length &&
                            source.getKey(index) === anchor.key
                        ) {
                            offset += store.offset(index) - anchor.top;
                        }
                    }
                } else if ((!repacked && this.measured.size) || anchor) {
                    for (let i = 0; i < store.length; i++) {
                        const key = store.key(i, store.item(i));
                        const prior = this.measured.get(key);
                        if (prior !== undefined) retain(key, prior, i);
                        if (anchor && key === anchor.key) offset += store.offset(i) - anchor.top;
                    }
                }
                this.geometry = store;
                this.measured = retained;
                if (!target && !previous.length && store.length) {
                    const initial = next.initialScrollIndex;
                    if (next.initialScrollAtEnd) target = { end: true };
                    else if (initial !== undefined) target = typeof initial === "number" ? { index: initial } : initial;
                    else if (next.initialScrollOffset !== undefined) target = { offset: next.initialScrollOffset };
                }
            }
        } else if ("measurements" in change) {
            if (change.frame !== this.frame) return this.frame;
            const anchor = previous.at(offset);
            const oldTop = previous.offset(anchor);
            let changed = false;
            for (const [row, size] of change.measurements) {
                if (row.fixed) continue;
                this.measured.set(row.key, row.index);
                if (previous.measure(row.index, size)) changed = true;
            }
            if (!changed) return this.frame;
            if (anchor < previous.length && this.inputs.maintainVisibleContentPosition !== false) {
                offset += previous.offset(anchor) - oldTop;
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
                const { top, bottom } = this.bounds(offset, oldEnd);
                if (
                    last &&
                    offset >= 0 &&
                    offset <= oldEnd &&
                    bottom > last.top &&
                    (last.index === previous.length - 1 || bottom <= previous.offset(last.index + 1)) &&
                    rows[0]?.index === previous.at(top)
                ) {
                    this.scroll = offset;
                    return this.frame;
                }
            }
            if (pin?.landing !== undefined && reached(offset, pin.source, pin.landing)) this.pending = undefined;
        } else {
            if (change.generation !== this.generation || (change.prepare === null && !this.pending)) return this.frame;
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
        if (target && "index" in target && store.length) {
            const index = Math.max(0, Math.min(Math.trunc(target.index), store.length - 1));
            store.resolveThrough(index);
            const space = this.height - store.size(index);
            const alignment =
                space < 0 && target.viewPositionFallback
                    ? Number(target.viewPositionFallback === "end")
                    : (target.viewPosition ?? Number(index === store.length - 1));
            offset = store.offset(index) - alignment * space - (target.viewOffset ?? 0);
        } else if (target && "offset" in target) {
            offset = target.offset;
        }
        const follow = !target && following && !this.pending && ("inputs" in change || "measurements" in change);
        // A fixed-size callback can move the end while discovering rows in this window.
        for (;;) {
            const end = Math.max(0, store.total - this.height);
            if (target && "end" in target) offset = end - (target.viewOffset ?? 0);
            else if (follow) offset = end;
            this.scroll = Math.max(0, Math.min(offset, end));
            const revision = store.revision;
            const frame = this.publish(store.total, end);
            if (revision === store.revision) return frame;
        }
    }

    private bounds(offset: number, end: number) {
        const buffer = this.inputs.drawDistance ?? 250;
        let top = Math.max(0, offset - buffer);
        let bottom = offset + this.height + buffer;
        if (this.inputs.synchronous && buffer > 0) {
            // At an edge, give the controller the unused buffer plus one more row to coast into.
            const reserve = 2 * buffer + this.geometry.estimate;
            top = Math.max(0, Math.min(top, end - reserve));
            bottom = Math.max(bottom, this.height + reserve);
        }
        return { bottom, top };
    }

    private publish(total: number, end: number) {
        const { numColumns = 1 } = this.inputs;
        const rows: Row<T>[] = [];
        const available = new Map(this.frame.rows.map((row) => [row.key, row.slot]));
        const windows = this.pending
            ? [this.scroll, this.pending.source, this.pending.destination].sort((a, b) => a - b)
            : [this.scroll];
        let through = -1;
        for (const start of windows) {
            const { top, bottom } = this.bounds(Math.max(0, Math.min(start, end)), end);
            const startIndex = Math.max(through + 1, this.geometry.at(top));
            this.geometry.visit(startIndex, bottom, (index, y, column, span) => {
                const item = this.geometry.item(index);
                const key = this.geometry.key(index, item);
                const slot = available.get(key) ?? -1;
                available.delete(key);
                const left = (column * 100) / numColumns;
                const width = (span * 100) / numColumns;
                const fixed = this.geometry.resolve(index, item);
                rows.push({ fixed, index, item, key, left: `${left}%`, slot, top: y, width: `${width}%` });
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
        this.frame = { generation: this.generation, rows, total };
        return this.frame;
    }
}

function reached(offset: number, source: number, landing: number) {
    return (offset - landing) * Math.sign(landing - source) >= -1;
}
