import type { Anchor, Geometry } from "./Geometry";
import type { HeldAnchor, ListInputs } from "./Viewport";

// Consecutive estimated cards cycle through the shortest columns until another column joins.
type Run = { index: number; row: number; step: number };
function preceding(runs: Run[], field: "index" | "row", value: number) {
    let low = 0,
        high = runs.length;
    while (low < high) {
        const mid = (low + high) >>> 1;
        if (runs[mid][field] <= value) low = mid + 1;
        else high = mid;
    }
    return low - 1;
}

class Lane<T> {
    private runs: Run[] = [];
    bottom = 0;
    count = 0;
    private savedCount = 0;
    private savedRuns = 0;
    private savedBottom = 0;
    resize(index: number, size: number, delta: number) {
        this.geometry.measure(this.row(index)!, size);
        this.savedBottom += delta;
    }
    checkpoint() {
        this.savedCount = this.count;
        this.savedRuns = this.runs.length;
        this.savedBottom = this.bottom;
    }
    restore() {
        this.count = this.savedCount;
        this.runs.length = this.savedRuns;
        this.bottom = this.savedBottom;
    }
    constructor(
        readonly column: number,
        readonly geometry: Geometry<T>,
    ) {}
    add(index: number, step: number, count: number, height: number) {
        const last = this.runs.at(-1);
        // Two single placements establish a stride. Equal-height grids then need one run per column.
        if (last && count === 1 && last.row === this.count - 1) last.step = index - last.index;
        if (!last || (count > 1 && last.step !== step) || last.index + (this.count - last.row) * last.step !== index)
            this.runs.push({ index, row: this.count, step });
        this.bottom += count * height;
        this.count += count;
    }
    index(row: number) {
        const run = this.runs[preceding(this.runs, "row", row)];
        return run.index + (row - run.row) * run.step;
    }
    row(index: number) {
        const pos = preceding(this.runs, "index", index);
        const run = this.runs[pos];
        if (!run) return;
        const row = run.row + (index - run.index) / run.step;
        if (Number.isInteger(row) && row < (this.runs[pos + 1]?.row ?? this.count)) return row;
    }
}

function byHeight<T>(a: Lane<T>, b: Lane<T>) {
    return a.bottom - b.bottom || a.column - b.column;
}

// The shortest columns repeat in order until their next round reaches a taller column.
function fillEstimates<T>(order: Lane<T>[], i: number, index: number, stride: number) {
    while (i < index) {
        order.sort(byHeight);
        let width = 1;
        while (width < order.length && order[width].bottom < order[0].bottom + stride) width++;
        const rounds =
            width === order.length
                ? Infinity
                : Math.max(1, Math.ceil((order[width].bottom - order[width - 1].bottom) / stride));
        const n = Math.min(index - i, rounds * width);
        for (let j = 0; j < width && j < n; j++) order[j].add(i + j, width, Math.ceil((n - j) / width), stride);
        i += n;
    }
}

export function masonryGeometry<T>(Base: typeof Geometry<T>, inputs: ListInputs<T>): Geometry<T> {
    if (inputs.dataSource) throw new Error("MasonryList requires array data");
    const columns = inputs.numColumns ?? 2;
    if (columns === 1) return new Base(inputs);
    class MasonryGeometry extends Base {
        private lanes?: Lane<T>[];
        private packedUntil = 0;
        private pending = new Set<number>();
        private changed = true;
        private lockedUntil = 0;
        readonly locked = new Map<number, { column: number; key: string }>();
        override reuse() {
            return false;
        }
        private lock(index: number, column: number) {
            if (this.locked.has(index)) return;
            // A versioned array can change in place after the core key cache evicts this row.
            this.locked.set(index, { column, key: this.key(index) });
            while (this.locked.has(this.lockedUntil)) this.lockedUntil++;
            if (index >= this.packedUntil) this.pending.add(index);
        }
        override inherit(previous: Geometry<T>, shift: number) {
            super.inherit(previous, shift);
            if (previous.columns !== columns || !("locked" in previous) || !(previous.locked instanceof Map)) return;
            for (const [prior, { column, key }] of previous.locked) {
                const index = this.matchIndex(key, prior, shift);
                if (index !== undefined) this.lock(index, column);
            }
        }
        override resolveTarget(index: number) {
            this.resolve(index);
        }
        override measure(index: number, size: number, key?: string, time?: number) {
            if (index < 0 || index >= this.length || !(size >= 0 && size < Infinity)) return false;
            const before = this.size(index);
            // Store the cell in core without fitting a grid row. Each lane owns its own offsets.
            super.measure(index, size, key, time, true);
            // A first measurement matching the estimate still needs to commit its assignment.
            if (before === size) return !this.locked.has(index);
            if (this.lanes) {
                if (index >= this.packedUntil) this.pending.add(index);
                else if (this.lockedUntil >= this.packedUntil) {
                    // No unassigned cards in the packed prefix can switch columns.
                    this.lanes[this.locked.get(index)!.column].resize(index, size, size - before);
                } else this.lanes = undefined;
                this.changed = true;
            }
            this.dirtyFrom = Math.min(this.dirtyFrom, index);
            this.revision++;
            return true;
        }

        private pack() {
            if (this.lanes && !this.changed) return this.lanes;
            const stride = this.estimate + this.gap;
            // Only deviations from the estimate allocate sparse blocks in a lane.
            const lanes =
                this.lanes ??
                Array.from({ length: columns }, (_, column) => {
                    const geometry = new Base({
                        columnWrapperStyle: inputs.columnWrapperStyle,
                        data: inputs.data,
                        estimatedItemSize: this.estimate,
                    });
                    return new Lane(column, geometry);
                });
            const order = lanes.slice();

            // Sequential scrolls only replace the estimated tail after the last known card.
            const known = this.pending;
            if (!this.lanes && this.length) {
                for (const index of this.locked.keys()) known.add(index);
                this.each((index) => {
                    known.add(index);
                }, true);
            }
            let i = this.lanes ? this.packedUntil : 0;
            for (const lane of lanes) lane.restore();
            for (const index of Array.from(known).sort((a, b) => a - b)) {
                if (index < i) continue;
                if (i < index) fillEstimates(order, i, index, stride);
                i = index;
                const c = this.locked.get(i)?.column;
                const lane = c === undefined ? order.sort(byHeight)[0] : lanes[c];
                const size = this.size(i);
                if (size !== this.estimate) lane.geometry.measure(lane.count, size);
                lane.add(i, 1, 1, size + this.gap);
                i++;
            }
            this.packedUntil = i;
            for (const lane of lanes) lane.checkpoint();
            fillEstimates(order, i, this.length, stride);
            this.changed = false;
            this.pending.clear();
            this.lanes = lanes;
            return lanes;
        }
        override get total() {
            return Math.max(0, ...this.pack().map((l) => l.bottom - this.gap));
        }
        override offset(index: number) {
            if (index >= this.length) return this.total;
            for (const lane of this.pack()) {
                const row = lane.row(index);
                if (row !== undefined) return lane.geometry.offset(row);
            }
            return 0;
        }
        override column(index: number) {
            return this.locked.get(index)?.column ?? this.pack().find((l) => l.row(index) !== undefined)!.column;
        }
        override at(y: number) {
            if (y >= this.total) return this.length;
            let first = this.length;
            for (const lane of this.pack()) {
                const row = lane.geometry.at(y + this.gap);
                if (row < lane.count) first = Math.min(first, lane.index(row));
            }
            return first;
        }
        override lastAt(y: number, top = -Infinity) {
            let last = -1;
            for (const lane of this.pack()) {
                if (!lane.count || lane.bottom - this.gap <= top) continue;
                const row = Math.min(lane.count - 1, lane.geometry.at(y));
                last = Math.max(last, lane.index(row));
            }
            return last;
        }
        override visit(
            _start: number,
            bottom: number,
            emit: (index: number, y: number) => void,
            top = 0,
            mounted?: readonly { index: number }[],
        ) {
            const seen = mounted?.length ? new Set(mounted.map((r) => r.index)) : undefined;
            for (;;) {
                const cells: { index: number; column: number; y: number }[] = [];
                const revision = this.revision;
                for (const lane of this.pack()) {
                    const start = lane.geometry.at(top + this.gap);
                    if (start >= lane.count) continue;
                    lane.geometry.visit(start, Math.min(bottom, lane.bottom), (row, y) => {
                        if (row >= lane.count) return;
                        const index = lane.index(row);
                        if (seen?.has(index)) return;
                        if (inputs.getFixedItemSize) this.resolve(index);
                        cells.push({ column: lane.column, index, y });
                    });
                }
                if (revision !== this.revision) continue;
                cells.sort((a, b) => a.index - b.index);
                for (const { index, column, y } of cells) {
                    if (this.known(index) !== undefined) this.lock(index, column);
                    emit(index, y);
                }
                return;
            }
        }
    }
    // Sample after construction so the base constructor cannot dispatch into uninitialized lanes.
    const store = new MasonryGeometry({ ...inputs, estimateFromRows: undefined });
    if (!store.estimate) store.estimate = 100;
    if (inputs.getFixedItemSize) for (let i = 0; i < Math.min(20, store.length); i++) store.resolve(i);
    return store;
}

// Prefer the resized card only if it still passes the data restoration filter.
masonryGeometry.restore = <T>(
    store: Geometry<T>,
    candidates: Anchor[],
    held: HeldAnchor | undefined,
    fixed: boolean,
    resize: boolean,
) => {
    if (held && !held.receipts) return;
    const preferred = held?.key;
    if (preferred !== undefined && candidates.length > 1) {
        const at = candidates.findIndex((row) => row.key === preferred);
        if (at > 0) candidates.unshift(...candidates.splice(at, 1));
    }
    // Only data anchoring can follow a key that moved during a resize.
    if (fixed && candidates.length) {
        const { index, key } = candidates[0];
        if (store.matchIndex(key, index, 0) === undefined) candidates.length = 0;
    }
    if (held || !resize || !candidates.length) return held?.receipts;
    // Fabric can echo intermediate writes even after acknowledging the latest correction.
    const offsets: number[] = [];
    return {
        record(offset: number) {
            if (offsets.length >= 32) offsets.shift();
            offsets.push(offset);
        },
        stale(offset: number, current: number, epsilon: number) {
            return Math.abs(offset - current) > epsilon && offsets.some((y) => Math.abs(offset - y) <= epsilon);
        },
    };
};
