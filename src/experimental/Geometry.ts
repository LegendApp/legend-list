import { PackedRows } from "@/core/packRows";
import type { ListInputs } from "./Viewport";
import { layoutSize } from "./validation";

type SavedRow = { item: unknown; index: number; last: boolean; size: number; inputs: unknown[] };
const saved = new WeakMap<object, Map<string, SavedRow>>();
const limit = 1000;

// A Fenwick tree stores only deviations from the estimate. Its indexes are one-based rows.
// Plain lists and uniform grids need no per-item storage until an item is measured.
export class Geometry<T> {
    private readonly deltas = new Map<number, number>();
    private readonly sizes = new Map<number, number>();
    private readonly packing?: PackedRows;
    private readonly gap: number;
    private count: number;
    private readonly capacity: number;
    private readonly columns: number;
    estimate: number;
    private readonly counts?: Map<number, number>;
    private sum = 0;
    private positive = 0;
    sampled = false;
    length: number;
    total: number;

    // Only mixed layouts need to remember which callbacks declined a fixed size.
    private variable?: Set<number>;
    private hints?: Set<number>;
    private prefix = 0;
    revision = 0;

    constructor(private inputs?: ListInputs<T>) {
        const columns = inputs?.numColumns ?? 1;
        this.columns = columns;
        if (columns === 1 && inputs?.estimateFromRows) this.counts = new Map();
        const length = inputs?.dataSource?.getLength() ?? inputs?.data?.length ?? 0;
        if (!Number.isInteger(length) || length < 0 || length > 0xffffffff) throw new RangeError("Invalid length");
        this.length = length;
        this.estimate = inputs ? (inputs.estimatedItemSize ?? 100) : 0;
        this.gap = inputs?.columnWrapperStyle?.rowGap ?? inputs?.columnWrapperStyle?.gap ?? 0;
        if (inputs && !(this.estimate >= 0 && Number.isFinite(this.estimate))) throw new RangeError("Invalid estimate");
        if (columns < 1 || !Number.isInteger(columns)) throw new RangeError("Invalid column count");
        if (columns > 1 && inputs?.overrideItemLayout) {
            this.packing = new PackedRows(length, columns);
            const override = inputs.overrideItemLayout;
            this.packing.pack(columns, (index) => {
                const layout: { span?: number } = {};
                const item = this.item(index);
                if (item !== undefined) override(layout, item, index, columns);
                return layout.span;
            });
        }
        this.count = this.packing?.first.length ?? Math.ceil(length / columns);
        this.capacity = 2 ** Math.ceil(Math.log2(Math.max(1, this.count)));
        // An array can supply a better estimate without reading every row up to an initial index.
        const sample =
            inputs?.data && inputs.getFixedItemSize && inputs.estimateFromRows
                ? Array.from({ length: Math.min(length, 20) }, (_, i) => this.fixedSize(i, this.item(i)))
                : undefined;
        if (sample && !this.variable) {
            const sum = sample.reduce<number>((n, size) => n + size!, 0);
            if (sum > 0) this.estimate = sum / sample.length;
        }
        if (inputs && !this.estimate && !sample) this.estimate = 100;
        this.total = this.count * this.estimate + Math.max(0, this.count - 1) * this.gap;
        if (sample) {
            this.prefix = sample.length;
            sample.forEach((size, index) => {
                if (size !== undefined) this.measure(index, size);
            });
            // A zero estimate has no inverse offset. Find nonzero rows before locating the first window.
            if (!this.estimate) this.resolveTarget(length - 1);
        }
    }

    // The tree already contains the ancestors needed by later rows up to capacity.
    reuse(next: ListInputs<T>, measured: Map<string, number>, appendOnly = false) {
        const before = this.inputs;
        const data = next.data;
        const length = data?.length ?? next.dataSource?.getLength() ?? 0;
        if (!before || !this.length || this.columns !== 1 || length < this.length || length > this.capacity)
            return false;
        if (data && before.data) {
            if (
                data === before.data ||
                this.hints?.size ||
                next.getFixedItemSize ||
                before.getFixedItemSize ||
                next.keyExtractor !== before.keyExtractor ||
                next.dataVersion !== before.dataVersion ||
                next.estimatedItemSize !== before.estimatedItemSize ||
                next.estimateFromRows !== before.estimateFromRows
            )
                return false;
            for (const [key, index] of measured) {
                if (
                    before.data[index] !== data[index] &&
                    next.keyExtractor &&
                    next.keyExtractor(data[index], index) !== key
                )
                    return false;
            }
            this.keys.clear();
        } else if (!appendOnly || next !== before) return false;
        this.total += (length - this.length) * (this.estimate + this.gap);
        this.count = this.length = length;
        this.inputs = next;
        return true;
    }

    item(index: number) {
        const inputs = this.inputs!;
        return inputs.dataSource ? inputs.dataSource.getItem(index) : inputs.data![index];
    }

    private readonly keys = new Map<number, string>();
    key(index: number, item?: T, remember = false) {
        const inputs = this.inputs!;
        if (!inputs.dataSource && !inputs.keyExtractor) return String(index);
        const known = this.keys.get(index);
        if (known !== undefined) return known;
        const key = inputs.dataSource ? inputs.dataSource.getKey(index) : inputs.keyExtractor!(item!, index);
        // Keep mounted keys through measurement without caching an entire lookup scan.
        if (remember) this.keys.set(index, key);
        return key;
    }

    snapshot() {
        const sizes = new Map<string, number>();
        const averages: Record<string, { count: number; average: number }> = Object.create(null);
        for (const [index, size] of this.sizes) {
            if (this.hints?.has(index)) continue;
            const item = this.item(index);
            sizes.set(this.key(index, item), size);
            if (!size || (this.inputs?.getFixedItemSize && !this.variable?.has(index))) continue;
            const type = (item === undefined ? undefined : this.inputs?.getItemType?.(item, index)) ?? "";
            const name = type === "" ? "default" : type;
            averages[name] ??= { average: 0, count: 0 };
            const value = averages[name];
            value.average += (size - value.average) / ++value.count;
        }
        return { averages, sizes };
    }
    // Only deviations can change the position of a retained row outside the next window.
    carry(previous: Geometry<T>, relocate: (i: number, kind: "size") => number) {
        if (
            (!previous.revision && previous.estimate === this.estimate) ||
            !(previous.inputs?.getFixedItemSize || previous.hints)
        )
            return;
        for (const [prior, size] of previous.sizes) {
            const hint = previous.hints?.has(prior);
            if (
                size === this.estimate ||
                (!hint && (!previous.inputs?.getFixedItemSize || previous.variable?.has(prior)))
            )
                continue;
            const i = relocate(prior, "size");
            if (i >= 0 && !this.resolve(i) && hint) this.guess(i, size);
        }
    }
    // Only the item and its measured geometry survive a remount. Mounted keys and slot state stay local.
    private history(create = false) {
        const p = this.inputs;
        if (!p?.data || this.columns !== 1 || p.ItemSeparatorComponent || !p.cross) return;
        const owner = p.keyExtractor ?? p.data;
        const rows = saved.get(owner) ?? saved.get(p.data) ?? (create ? new Map<string, SavedRow>() : undefined);
        if (!rows) return;
        saved.set(p.data, rows);
        if (create) saved.set(owner, rows);
        return {
            data: p.data,
            inputs: [
                p.cross,
                p.horizontal,
                p.dataKey,
                p.dataVersion,
                p.renderItem,
                p.getItemType,
                p.extraData,
                p.overrideItemLayout,
                this.gap,
                p.insetStart,
                p.insetEnd,
            ],
            rows,
        };
    }
    remember(measured: Map<string, number>) {
        const cache = measured.size && this.history(true);
        if (!cache) return;
        const { data, rows, inputs } = cache;
        let skip = measured.size - limit;
        for (const [key, index] of measured) {
            if (skip-- > 0) continue;
            const size = this.known(index);
            if (size === undefined) continue;
            rows.delete(key);
            rows.set(key, { index, inputs, item: data[index], last: index === data.length - 1, size });
            if (rows.size > limit) rows.delete(rows.keys().next().value!);
        }
    }
    restore() {
        const cache = this.history();
        if (!cache) return;
        const { data, rows, inputs } = cache;
        for (const [key, row] of rows) {
            const i = row.index;
            if (
                i < this.length &&
                data[i] === row.item &&
                this.known(i) === undefined &&
                row.last === (i === this.length - 1) &&
                inputs.every((input, k) => Object.is(input, row.inputs[k])) &&
                this.key(i, data[i]) === key &&
                !this.resolve(i, data[i])
            )
                this.guess(i, row.size);
        }
    }
    forget() {
        this.history()?.rows.clear();
    }

    private guess(index: number, size: number) {
        this.measure(index, size);
        this.hints ??= new Set();
        this.hints.add(index);
    }
    // At a start seek, resolve the next row only after the previous row has its type estimate.
    fill(index: number, bottom?: number) {
        const type = this.inputs?.getItemType;
        if (!type || !this.inputs?.dataSource || this.columns !== 1) return;
        let averages: ReturnType<Geometry<T>["snapshot"]>["averages"] | undefined;
        for (; index < this.length && (bottom === undefined || this.offset(index) <= bottom); index++) {
            if (!this.sizes.has(index) && !this.resolve(index)) {
                averages ??= this.snapshot().averages;
                const item = this.item(index);
                const avg = item !== undefined ? averages[type(item, index) || "default"]?.average : undefined;
                if (avg && (bottom !== undefined || avg > this.estimate)) this.guess(index, Math.round(avg * 8) / 8);
            }
            if (bottom === undefined) break;
        }
    }
    known(index: number) {
        return this.hints?.has(index) ? undefined : this.sizes.get(index);
    }

    index(key: string) {
        if (this.inputs?.dataSource) return this.inputs.dataSource.getIndex(key);
        for (let i = 0; i < this.length; i++) if (this.key(i, this.item(i)) === key) return i;
    }

    row(index: number) {
        return this.packing?.row[index] ?? Math.floor(index / this.columns);
    }

    first(row: number) {
        return this.packing ? (this.packing.first[row] ?? this.length) : Math.min(this.length, row * this.columns);
    }

    size(index: number) {
        return this.sizes.get(index) ?? this.estimate;
    }

    private height(row: number) {
        if (this.columns === 1) return this.size(row);
        let height = 0;
        const end = this.first(row + 1);
        for (let i = this.first(row); i < end; i++) height = Math.max(height, this.size(i));
        return height;
    }

    private fixedSize(index: number, item: T | undefined) {
        const inputs = this.inputs!;
        const size = inputs.getFixedItemSize!(item!, index, inputs.getItemType?.(item!, index) ?? "");
        if (size !== undefined) return layoutSize(size);
        this.variable ??= new Set();
        this.variable.add(index);
    }
    resolve(index: number, item = this.item(index)) {
        if (!this.inputs?.getFixedItemSize || this.variable?.has(index)) return false;
        if (this.sizes.has(index)) return true;
        if (this.inputs.dataSource && item === undefined) return false;
        const size = this.fixedSize(index, item);
        if (size !== undefined) this.measure(index, size);
        return size !== undefined;
    }

    resolveTarget(index: number, initial = false) {
        if (!this.inputs?.getFixedItemSize) return;
        if (initial || this.inputs.dataSource) this.resolve(index);
        else while (this.prefix <= index) this.resolve(this.prefix++);
    }

    measure(index: number, size: number) {
        this.hints?.delete(index);
        const known = this.sizes.get(index);
        if (known === size || index < 0 || index >= this.length || !Number.isFinite(size) || size < 0) return false;
        const row = this.row(index);
        const before = this.height(row);
        this.sizes.set(index, size);
        const change = this.height(row) - before;
        if (!change && !this.counts) return false;
        if (this.counts) {
            this.positive += Number(size > 0) - Number((known ?? 0) > 0);
            this.sum += size - (known ?? 0);
            this.total = this.estimatedTotal(this.estimate);
        } else this.total += change;
        for (let i = row + 1; i <= this.capacity && i < 0x100000000; i += (i & -i) >>> 0) {
            if (this.counts && known === undefined) this.counts.set(i, (this.counts.get(i) ?? 0) + 1);
            const sum = (this.deltas.get(i) ?? 0) + (this.counts ? size - (known ?? 0) : change);
            if (sum) this.deltas.set(i, sum);
            else this.deltas.delete(i);
        }
        if (!change) return false;
        this.revision++;
        return true;
    }

    private estimatedTotal(estimate: number) {
        return this.sum + (this.length - this.sizes.size) * estimate + (this.length - 1) * this.gap;
    }

    learn(start = -1, end = -1, height = Infinity) {
        if (!this.positive) return false;
        let next = this.sum / this.positive;
        if (this.inputs?.estimateFromRows === "visible") {
            if (this.sampled || start < 0 || end <= start) return false;
            let count = 0,
                sum = 0;
            for (let index = start; index <= end; index++) {
                const size = this.known(index);
                if (size === undefined) return false;
                if (size > 0 && (!this.inputs?.getFixedItemSize || this.variable?.has(index))) {
                    count++;
                    sum += size;
                }
            }
            if (count < 2) return false;
            this.sampled = true;
            next = sum / count;
            if (Math.abs(next - this.estimate) <= 1) return false;
        }
        if (next > height * 2 || Math.abs(next - this.estimate) < 0.01) return false;
        this.total = this.estimatedTotal(next);
        this.estimate = next;
        this.revision++;
        return true;
    }
    private delta(row: number) {
        return (this.deltas.get(row) ?? 0) - (this.counts?.get(row) ?? 0) * this.estimate;
    }
    offset(index: number) {
        if (index >= this.length) return this.total;
        let row = this.row(index);
        let y = row * (this.estimate + this.gap);
        for (; row > 0; row -= (row & -row) >>> 0) y += this.delta(row);
        return y;
    }

    at(y: number) {
        if (y >= this.total) return this.length;
        let row = 0;
        let top = 0;
        for (let step = 2 ** Math.floor(Math.log2(this.count)); step >= 1; step /= 2) {
            const next = row + step;
            if (next > this.count) continue;
            const bottom = top + step * (this.estimate + this.gap) + this.delta(next);
            if (bottom <= y) {
                row = next;
                top = bottom;
            }
        }
        return this.first(row);
    }

    column(index: number) {
        return this.packing?.column[index] ?? index % this.columns;
    }
    span(index: number) {
        return this.packing?.span[index] ?? 1;
    }

    visit(start: number, bottom: number, emit: (index: number, y: number, column: number, span: number) => void) {
        if (start >= this.length) return;
        let y = this.offset(start);
        for (let row = this.row(start); row < this.count && y < bottom; row++) {
            const end = this.first(row + 1);
            for (let i = this.first(row); i < end; i++) {
                emit(i, y, this.column(i), this.span(i));
            }
            y += this.height(row) + this.gap;
        }
    }
}
