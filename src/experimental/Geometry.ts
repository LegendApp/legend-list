import type { ListInputs } from "./Viewport";

// A Fenwick tree stores only deviations from the estimate. Its indexes are one-based rows.
// Plain lists and uniform grids need no per-item storage until an item is measured.
export class Geometry<T> {
    private readonly deltas = new Map<number, number>();
    private readonly sizes = new Map<number, number>();
    private readonly packing?: { first: number[]; row: Uint32Array; column: Uint32Array; span: Uint32Array };
    private readonly count: number;
    private readonly columns: number;
    readonly estimate: number;
    readonly length: number;
    total: number;

    private resolved = new Map<number, boolean>();
    private prefix = 0;
    revision = 0;

    constructor(private inputs?: ListInputs<T>) {
        const columns = inputs?.numColumns ?? 1;
        this.columns = columns;
        const length = inputs?.dataSource?.getLength() ?? inputs?.data?.length ?? 0;
        if (!Number.isInteger(length) || length < 0 || length > 0xffffffff) throw new RangeError("Invalid length");
        this.length = length;
        this.estimate = inputs?.estimatedItemSize ?? 0;
        if (inputs && !(this.estimate > 0 && Number.isFinite(this.estimate))) throw new RangeError("Invalid estimate");
        if (columns < 1 || !Number.isInteger(columns)) throw new RangeError("Invalid column count");
        if (columns > 1 && inputs?.overrideItemLayout) {
            const first: number[] = [];
            const row = new Uint32Array(length);
            const column = new Uint32Array(length);
            const span = new Uint32Array(length);
            let used = columns;
            for (let index = 0; index < length; index++) {
                const layout: { span?: number } = {};
                const item = this.item(index);
                if (item !== undefined) inputs.overrideItemLayout(layout, item, index, columns);
                const width = Number.isFinite(layout.span)
                    ? Math.max(1, Math.min(columns, Math.round(layout.span!)))
                    : 1;
                if (used + width > columns) {
                    first.push(index);
                    used = 0;
                }
                row[index] = first.length - 1;
                column[index] = used;
                span[index] = width;
                used += width;
            }
            this.packing = { column, first, row, span };
        }
        this.count = this.packing?.first.length ?? Math.ceil(length / columns);
        this.total = this.count * this.estimate;
    }

    item(index: number) {
        const inputs = this.inputs!;
        return inputs.dataSource ? inputs.dataSource.getItem(index) : inputs.data![index];
    }

    key(index: number, item?: T) {
        const inputs = this.inputs!;
        return inputs.dataSource?.getKey(index) ?? inputs.keyExtractor?.(item!, index) ?? String(index);
    }

    private row(index: number) {
        return this.packing?.row[index] ?? Math.floor(index / this.columns);
    }

    private first(row: number) {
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

    resolve(index: number, item = this.item(index)) {
        const inputs = this.inputs;
        if (!inputs?.getFixedItemSize) return false;
        const known = this.resolved.get(index);
        if (known !== undefined) return known;
        if (inputs.dataSource && item === undefined) return false;
        const size = inputs.getFixedItemSize(item!, index, inputs.getItemType?.(item!, index) ?? "");
        if (size !== undefined) this.measure(index, size);
        this.resolved.set(index, size !== undefined);
        return size !== undefined;
    }

    resolveThrough(index: number) {
        if (this.inputs?.getFixedItemSize) {
            if (this.inputs.dataSource) {
                this.resolve(index);
                return;
            }
            while (this.prefix <= index) this.resolve(this.prefix++);
        }
    }

    measure(index: number, size: number) {
        if (this.sizes.get(index) === size || !Number.isFinite(size) || size < 0) return false;
        const row = this.row(index);
        const before = this.height(row);
        this.sizes.set(index, size);
        const change = this.height(row) - before;
        if (!change) return false;
        this.revision++;
        this.total += change;
        for (let i = row + 1; i <= this.count; i += (i & -i) >>> 0) {
            const sum = (this.deltas.get(i) ?? 0) + change;
            if (sum) this.deltas.set(i, sum);
            else this.deltas.delete(i);
        }
        return true;
    }

    offset(index: number) {
        if (index >= this.length) return this.total;
        let row = this.row(index);
        let y = row * this.estimate;
        for (; row > 0; row -= (row & -row) >>> 0) y += this.deltas.get(row) ?? 0;
        return y;
    }

    at(y: number) {
        let row = 0;
        let top = 0;
        for (let step = 2 ** Math.floor(Math.log2(this.count)); step >= 1; step /= 2) {
            const next = row + step;
            if (next > this.count) continue;
            const bottom = top + step * this.estimate + (this.deltas.get(next) ?? 0);
            if (bottom <= y) {
                row = next;
                top = bottom;
            }
        }
        return this.first(row);
    }

    visit(start: number, bottom: number, emit: (index: number, y: number, column: number, span: number) => void) {
        if (start >= this.length) return;
        let y = this.offset(start);
        for (let row = this.row(start); row < this.count && y < bottom; row++) {
            const end = this.first(row + 1);
            for (let i = this.first(row); i < end; i++) {
                emit(i, y, this.packing?.column[i] ?? i % this.columns, this.packing?.span[i] ?? 1);
            }
            y += this.height(row);
        }
    }
}
