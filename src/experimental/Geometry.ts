import { PackedRows } from "@/core/packRows";
import type { CollectionChange } from "@/types.internal";
import { abs, finite, max, min } from "./math";
import type { ListInputs } from "./Viewport";
import { layoutSize, sameValues } from "./validation";

type SavedRow = { item: unknown; index: number; last: boolean; size: number; inputs: unknown[] };
const saved = new WeakMap<object, Map<string, SavedRow>>();
const limit = 1000;
const requested = 128;

export function listLength({ data, dataSource }: Pick<ListInputs<unknown>, "data" | "dataSource">) {
    return dataSource?.getLength() ?? data?.length ?? 0;
}

// Measured sizes survive an extraData change. A fixed-size callback can depend on it.
export function sameSizing<T>(before: ListInputs<T>, next: ListInputs<T>) {
    return (
        next.getFixedItemSize === before.getFixedItemSize &&
        next.keyExtractor === before.keyExtractor &&
        next.estimatedItemSize === before.estimatedItemSize &&
        next.estimateFromRows === before.estimateFromRows &&
        (!next.getFixedItemSize || next.extraData === before.extraData)
    );
}

// A sparse Fenwick tree stores measured totals and counts by one-based row. For grids it stores the
// change from each estimated row maximum instead, since one item won't determine the row height.
// Plain lists and uniform grids need no per-item storage until an item is measured.
export class Geometry<T> {
    private readonly tree = new Map<number, { sum: number; count: number }>();
    private measured = new Map<string, number>();
    private paused?: Map<number, number>;
    private readonly sizes = new Map<number, number>();
    private byKey?: Map<string, number>;
    private readonly packing?: PackedRows;
    readonly gap: number;
    private count: number;
    private capacity: number;
    readonly columns: number;
    estimate: number;
    // The first `free` unmeasured rows are above the reader. They have their own size, which keeps the rows on screen
    // in place while the estimate below follows the measured average.
    private above = 0;
    private free = 0;
    private positive = 0;
    // Single-column lists accumulate exact sizes. Grids accumulate changes to each estimated row maximum.
    private sum = 0;
    sampled?: boolean;
    length: number;

    // Only mixed layouts need to remember which callbacks declined a fixed size.
    private variable?: Set<number>;
    private hints?: Set<number>;
    private prefix = 0;
    // A prepend can change an index-dependent size. Keep the offsets as estimates until checked.
    private confirmed?: Set<number>;
    revision = 0;

    private inputs: ListInputs<T>;
    constructor(initial?: ListInputs<T>, previous?: Geometry<T>) {
        const inputs = initial ?? {};
        this.inputs = inputs;
        const columns = inputs.numColumns ?? 1;
        this.columns = columns;
        const length = listLength(inputs);
        if (!(Number.isInteger(length) && length >= 0 && length <= 0xffffffff)) throw new RangeError("Invalid length");
        this.length = length;
        this.estimate = previous?.estimate ?? (initial ? (inputs.estimatedItemSize ?? 100) : 0);
        // Clearing measured sizes keeps both estimates, including the one above the reader.
        if (previous) {
            this.above = previous.above;
            this.free = previous.free;
        }
        this.gap = inputs.columnWrapperStyle?.rowGap ?? inputs.columnWrapperStyle?.gap ?? 0;
        if (!(this.estimate >= 0 && finite(this.estimate))) throw new RangeError("Invalid estimate");
        if (columns < 1 || !Number.isInteger(columns)) throw new RangeError("Invalid column count");
        if (columns > 1 && inputs.overrideItemLayout) {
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
        this.capacity = 2 ** Math.ceil(Math.log2(max(1, this.count)));
        // An array can supply a better estimate without reading every row up to an initial index.
        const sample =
            inputs.data && inputs.getFixedItemSize && inputs.estimateFromRows
                ? Array.from({ length: min(length, 20) }, (_, i) => this.fixedSize(i, this.item(i)))
                : undefined;
        if (sample && !this.variable) {
            const sum = sample.reduce<number>((n, size) => n + size!, 0);
            if (sum > 0) this.estimate = sum / sample.length;
        }
        if (initial && !this.estimate && !sample) this.estimate = 100;
        if (sample) {
            this.prefix = sample.length;
            sample.forEach((size, index) => {
                if (size !== undefined) this.measure(index, size);
            });
            // A zero estimate has no inverse offset. Find nonzero rows before locating the first window.
            if (!this.estimate) this.resolveTarget(length - 1);
        }
    }

    get hasMeasurements() {
        return this.measured.size > 0;
    }

    // Keep positions stable through reflow. Each row must be measured again at the new width.
    reflow(next: ListInputs<T>) {
        this.inputs = next;
        this.byKey = undefined;
        this.hints ??= new Set();
        for (const index of this.measured.values()) this.hints.add(index);
        // Keep array keys so the next refresh can relocate these provisional heights.
        if (next.dataSource) this.measured.clear();
    }

    // The tree already contains the ancestors needed by later rows up to capacity.
    reuse(next: ListInputs<T>, appendOnly = false) {
        const before = this.inputs;
        const data = next.data;
        const length = listLength(next);
        const count = Math.ceil(length / this.columns);
        if (!this.length || length < this.length) return false;
        let changed: number[] | undefined;
        if (data && before.data) {
            const prior = before.data;
            if (
                this.hints?.size ||
                data === prior ||
                next.dataVersion !== before.dataVersion ||
                !sameSizing(before, next)
            )
                return false;
            if (next.getFixedItemSize) {
                if (
                    this.packing ||
                    this.variable ||
                    this.measured.size ||
                    !this.estimate ||
                    next.getItemType !== before.getItemType
                )
                    return false;
                const shift = length - this.length;
                if (shift && prior.every((item, i) => data[i + shift] === item)) {
                    this.byKey = undefined;
                    this.confirmed = new Set();
                    this.prefix = 0;
                } else {
                    // After a distant seek a contiguous array scan is cheaper than visiting every cached entry.
                    // After a prepend, unchecked sizes are estimates until resolve() reads the latest item.
                    const cached = this.confirmed ?? this.sizes;
                    const sparse = cached.size * 4 < prior.length ? cached.keys() : undefined;
                    const entries = sparse ? cached.size : prior.length;
                    for (let i = 0; i < entries; i++) {
                        const index = sparse ? sparse.next().value! : i;
                        if (prior[index] === data[index] || !cached.has(index)) continue;
                        changed ??= [];
                        changed.push(index);
                        if (changed.length > requested) return false;
                    }
                }
            } else {
                if (this.columns !== 1) return false;
                for (const [key, index] of this.measured) {
                    if (
                        prior[index] !== data[index] &&
                        next.keyExtractor &&
                        next.keyExtractor(data[index], index) !== key
                    )
                        return false;
                }
            }
            // Keys depend on both item and index. Pinned rows can have a key before they have a size.
            for (const index of this.keys.keys()) if (!Object.is(prior[index], data[index])) this.keys.delete(index);
        } else if (!appendOnly || next !== before || this.columns !== 1) return false;
        // A new Fenwick root covers the entire old tree.
        while (count > this.capacity) {
            const root = this.tree.get(this.capacity);
            if (root) this.tree.set(this.capacity * 2, { ...root });
            this.capacity *= 2;
        }
        // An incomplete last row can grow when a new cell joins it.
        if (length > this.length && this.length % this.columns) {
            const growth = this.estimate - this.height(this.count - 1);
            if (growth > 0) {
                this.add(this.count - 1, growth);
                this.sum += growth;
            }
        }
        this.count = count;
        this.length = length;
        this.inputs = next;
        if (!changed) return true;
        this.byKey = undefined;
        // Refresh the affected tree nodes after the caller reads the old anchor offset.
        return () => {
            for (const index of changed) {
                const size = this.fixedSize(index, this.item(index));
                if (size !== undefined) this.measure(index, size);
                else this.hint(index);
            }
        };
    }

    item(index: number) {
        const inputs = this.inputs;
        return inputs.dataSource ? inputs.dataSource.getItem(index) : inputs.data![index];
    }

    private readonly keys = new Map<number, string>();
    key(index: number, item?: T, remember = false) {
        const inputs = this.inputs;
        if (!inputs.dataSource && !inputs.keyExtractor) return String(index);
        const known = this.keys.get(index);
        if (known !== undefined) return known;
        const key = inputs.dataSource
            ? inputs.dataSource.getKey(index)
            : inputs.keyExtractor!(item === undefined ? inputs.data![index] : item, index);
        // Key lookups are disposable. Only measurements must survive a long scroll.
        if (remember) {
            if (this.keys.size >= limit) this.keys.clear();
            this.keys.set(index, key);
        }
        return key;
    }

    // Only callers reading getState().sizes need the second index.
    get knownSizes() {
        if (this.byKey) return this.byKey;
        const sizes = new Map<string, number>();
        for (const [index, size] of this.sizes) {
            if (this.known(index) !== undefined) sizes.set(this.key(index), size);
        }
        this.byKey = sizes;
        return sizes;
    }

    averages() {
        const averages: Record<string, { count: number; average: number }> = Object.create(null);
        for (const [index, size] of this.sizes) {
            if (!this.known(index) || (this.fixed && !this.variable?.has(index))) continue;
            const type = this.inputs.getItemType;
            const item = type && this.item(index);
            const name = (item !== undefined && type?.(item, index)) || "default";
            averages[name] ??= { average: 0, count: 0 };
            const value = averages[name];
            value.average += (size - value.average) / ++value.count;
        }
        return averages;
    }
    // Move known sizes and return the first surviving anchor in viewport priority order.
    reconcile(
        previous: Geometry<T>,
        anchors: { key: string; index: number }[],
        shift: number,
        preserve: boolean,
        relocate?: CollectionChange["relocate"],
    ) {
        const source = this.inputs.dataSource;
        const carry = preserve && this !== previous;
        if (!this.length) {
            // Keep only sparse measurements through a transient empty array.
            if (!source && carry && previous.measured.size) {
                this.measured = previous.measured;
                this.paused = previous.paused ?? new Map();
                if (!previous.paused)
                    for (const index of this.measured.values()) this.paused.set(index, previous.size(index));
                this.hints = previous.hints;
            }
            return;
        }
        const retain = (key: string, prior: number, index: number) => {
            if (index < 0 || (this.fixed && this.resolve(index))) return;
            this.measure(index, previous.paused?.get(prior) ?? previous.size(prior), key);
            if (previous.hints?.has(prior)) this.hint(index);
        };
        // Without an edit log, try unchanged and shifted positions before a single shared scan.
        let missing: Map<string, number> | undefined;
        const locate = (key: string, prior: number) => {
            const index = this.matchIndex(key, prior, shift, true);
            if (index !== undefined) return index;
            missing ??= new Map();
            missing.set(key, -1);
        };
        if (carry) {
            if (relocate) this.carry(previous, relocate);
            else if (!source && this.fixed && previous.fixed) {
                // Recompute only the fixed rows already contributing to the old offsets.
                for (const i of previous.sizes.keys()) {
                    if (i < this.length && !previous.variable?.has(i)) this.resolve(i);
                }
            }
            for (const [key, prior] of previous.measured) {
                const index = relocate ? relocate(prior, "size") : locate(key, prior);
                // Reuse a streaming tail's height only as a hint. It still needs a fresh measurement.
                if (
                    index === -1 &&
                    this.inputs.maintainScrollAtEnd &&
                    prior === this.length - 1 &&
                    !this.fixed &&
                    this.has(prior, key, true) &&
                    previous.size(prior) > 0
                )
                    this.guess(prior, previous.size(prior));
                else if (index !== undefined) retain(key, prior, index);
            }
        }

        let direct: { index: number; prior: number } | undefined;
        for (const { key, index: prior } of anchors) {
            const index = relocate ? relocate(prior, "anchor") : locate(key, prior);
            if (index !== undefined && (!relocate || this.has(index, key, true))) {
                direct = { index, prior };
                break;
            }
        }
        if (!missing) return direct;
        let remaining = missing.size;
        for (let i = 0; remaining && i < this.length; i++) {
            const key = this.key(i);
            if (missing.get(key) !== -1) continue;
            missing.set(key, i);
            remaining--;
            const prior = previous.measured.get(key);
            if (carry && prior !== undefined) retain(key, prior, i);
        }
        // A preferred row may have moved further than a later, directly matched row.
        for (const { key, index: prior } of anchors) {
            if (prior === direct?.prior) break;
            const index = missing.get(key);
            if (index !== undefined && index >= 0) return { index, prior };
        }
        return direct;
    }

    // Only deviations can change the position of a retained row outside the next window.
    private carry(previous: Geometry<T>, relocate: (i: number, kind: "size") => number) {
        if ((!previous.revision && previous.estimate === this.estimate) || !(previous.fixed || previous.hints)) return;
        for (const [prior, size] of previous.sizes) {
            const hint = previous.hints?.has(prior);
            if (size === this.estimate || (!hint && (!previous.fixed || previous.variable?.has(prior)))) continue;
            const i = relocate(prior, "size");
            if (i >= 0 && !this.resolve(i) && hint) this.guess(i, size);
        }
    }
    // Only the item and its measured geometry survive a remount. Mounted keys and slot state stay local.
    private history(create = false) {
        const p = this.inputs;
        if (!p.data || this.columns !== 1 || p.ItemSeparatorComponent || !p.cross) return;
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
    remember() {
        const cache = this.measured.size && this.history(true);
        if (!cache) return;
        const { data, rows, inputs } = cache;
        let skip = this.measured.size - limit;
        for (const [key, index] of this.measured) {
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
                sameValues(inputs, row.inputs) &&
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
        this.hint(index);
    }
    private hint(index: number) {
        this.byKey?.delete(this.key(index));
        this.hints ??= new Set();
        this.hints.add(index);
    }
    // At a start seek, resolve the next row only after the previous row has its type estimate.
    fill(index: number, bottom?: number) {
        const type = this.inputs.getItemType;
        if (!type || !this.inputs.dataSource || this.columns !== 1) return;
        let averages: ReturnType<Geometry<T>["averages"]> | undefined;
        for (; index < this.length && (bottom === undefined || this.offset(index) <= bottom); index++) {
            if (!this.sizes.has(index) && !this.resolve(index)) {
                averages ??= this.averages();
                const item = this.item(index);
                const avg = item !== undefined ? averages[type(item, index) || "default"]?.average : undefined;
                if (avg && (bottom !== undefined || avg > this.estimate)) this.guess(index, Math.round(avg * 8) / 8);
            }
            if (bottom === undefined) break;
        }
    }
    needsSize(row: { fixed: boolean; index: number }) {
        return !row.fixed && this.known(row.index) === undefined;
    }
    known(index: number) {
        return this.hints?.has(index) || (this.confirmed && !this.confirmed.has(index))
            ? undefined
            : this.sizes.get(index);
    }

    // Only requested keys are remembered, and a remembered index is checked before use. A miss
    // holds until the content changes, so pinned keys do not scan every frame.
    private found = new Map<string, number>();
    private stamp?: unknown;
    index(key: string): number | undefined {
        const inputs = this.inputs;
        const source = inputs.dataSource;
        if (!source && !inputs.keyExtractor) {
            const index = Number(key);
            return Number.isInteger(index) && this.has(index, key) ? index : undefined;
        }
        const found = this.found;
        const stamp = source ? source.getRevision() : inputs.data;
        if (this.stamp !== stamp) {
            this.stamp = stamp;
            for (const [other, at] of found) if (at < 0) found.delete(other);
        }
        let index = found.get(key);
        found.delete(key);
        if (index === undefined || (index >= 0 && !this.has(index, key))) {
            index = source?.getIndex ? (source.getIndex(key) ?? -1) : -1;
            if (!source?.getIndex) for (let i = 0; index < 0 && i < this.length; i++) if (this.has(i, key)) index = i;
            if (found.size >= requested) found.delete(found.keys().next().value!);
        }
        found.set(key, index);
        return index < 0 ? undefined : index;
    }
    private has(index: number, key: string, remember = false) {
        return index >= 0 && index < this.length && this.key(index, undefined, remember) === key;
    }
    // Try the old index and a possible prepend before scanning for the key.
    matchIndex(key: string, prior: number, shift: number, remember = false) {
        if (this.has(prior, key, remember)) return prior;
        if (shift && this.has(prior + shift, key, remember)) return prior + shift;
    }
    // Remembered keys usually survive an edit at their relocated, unchanged or shifted index.
    inherit(previous: Geometry<T>, shift: number, relocate?: CollectionChange["relocate"]) {
        const found = previous.found;
        this.found = new Map();
        for (const [key, prior] of found) {
            if (prior < 0) continue;
            const index = relocate ? relocate(prior, "anchor") : this.matchIndex(key, prior, shift);
            if (index !== undefined && (!relocate || this.has(index, key))) this.found.set(key, index);
        }
    }

    row(index: number) {
        return this.packing?.row[index] ?? Math.floor(index / this.columns);
    }

    first(row: number) {
        return this.packing ? (this.packing.first[row] ?? this.length) : min(this.length, row * this.columns);
    }

    size(index: number) {
        return (
            this.sizes.get(index) ?? (this.free && this.offset(index, true) < this.free ? this.above : this.estimate)
        );
    }

    private height(row: number) {
        if (this.columns === 1) return this.size(row);
        let height = 0;
        const end = this.first(row + 1);
        for (let i = this.first(row); i < end; i++) height = max(height, this.size(i));
        return height;
    }

    private get fixed() {
        return this.inputs.getFixedItemSize;
    }

    private fixedSize(index: number, item: T | undefined, type?: string) {
        const inputs = this.inputs;
        const size = inputs.getFixedItemSize!(item!, index, type ?? inputs.getItemType?.(item!, index) ?? "");
        if (size !== undefined) return layoutSize(size);
        this.variable ??= new Set();
        this.variable.add(index);
    }
    resolve(index: number, item?: T, type?: string) {
        if (!this.fixed || this.variable?.has(index)) return false;
        if (this.known(index) !== undefined) return true;
        if (item === undefined) item = this.item(index);
        if (this.inputs.dataSource && item === undefined) return false;
        const size = this.fixedSize(index, item, type);
        if (size !== undefined) this.measure(index, size);
        return size !== undefined;
    }

    resolveTarget(index: number, initial = false) {
        if (!this.fixed) return;
        if (initial || this.inputs.dataSource) this.resolve(index);
        else while (this.prefix <= index) this.resolve(this.prefix++);
    }

    measure(index: number, size: number, key?: string) {
        if (!(index >= 0 && index < this.length && size >= 0 && finite(size))) return false;
        if (key !== undefined) this.measured.set(key, index);
        this.byKey?.set(key ?? this.key(index), size);
        this.hints?.delete(index);
        if (this.confirmed) {
            this.confirmed.add(index);
            if (this.confirmed.size === this.sizes.size && this.sizes.has(index)) this.confirmed = undefined;
        }
        const known = this.sizes.get(index);
        if (known === size) return false;
        const row = this.row(index);
        const before = this.height(row);
        this.sizes.set(index, size);
        const change = this.height(row) - before;
        const added = this.columns === 1 ? size - (known ?? 0) : change;
        this.sum += added;
        this.positive += Number(!!size) - Number(!!known);
        this.add(row, added, +(this.columns === 1 && known === undefined));
        if (!change) return false;
        this.revision++;
        return true;
    }

    private add(row: number, delta: number, first = 0) {
        for (let i = row + 1; i <= this.capacity && i < 0x100000000; i += (i & -i) >>> 0) {
            const node = this.tree.get(i);
            if (node) {
                node.sum += delta;
                node.count += first;
            } else this.tree.set(i, { count: first, sum: delta });
        }
    }

    get total() {
        const estimated = this.count - (this.columns === 1 ? this.sizes.size : 0);
        return this.place(this.count, estimated, this.sum) - (this.count && this.gap);
    }

    learn(start = -1, end = -1, height = Infinity) {
        // A far jump leaves unmeasured rows above that were laid out with the estimate before this change.
        if (this.columns !== 1) return false;
        if (!this.free) this.above = this.estimate;
        let next: number;
        if (this.inputs.estimateFromRows === true) {
            if (!this.positive) return false;
            this.sampled = true;
            next = this.sum / this.positive;
        } else {
            if (this.sampled || !this.inputs.estimateFromRows || start < 0 || end <= start) return false;
            let count = 0,
                largest = 0,
                sum = 0;
            for (let index = start; index <= end; index++) {
                const size = this.known(index);
                if (size === undefined) return false;
                if (size > 0 && (!this.fixed || this.variable?.has(index))) {
                    count++;
                    sum += size;
                    largest = max(largest, size);
                }
            }
            if (count < 2) return false;
            this.sampled = true;
            next = sum / count;
            // A few short rows beside a tall one can underestimate the whole list
            // and reduce how far ahead we render. Keep the hint when the sample straddles it.
            if (next < this.estimate && largest > this.estimate) return false;
            if (abs(next - this.estimate) <= 1) return false;
        }
        // Every change commits a new length. Small ones can wait while the rows above the reader keep their own size.
        if (next > height * 2 || abs(next - this.estimate) < (this.free ? next / 50 : 0.01)) return false;
        this.estimate = next;
        this.revision++;
        return true;
    }
    // Keep a row in place by sharing the error among the unmeasured rows above it. Avoid an offset write
    // during native deceleration, which can end the fling. Limit the adjustment so the scrollbar stays usable.
    hold(index: number, top: number, first?: number, at = index) {
        if (this.columns !== 1 || !this.sampled || this.inputs.synchronous === "macos") return;
        const rising = this.estimate > (this.inputs.estimatedItemSize ?? 100);
        if (first !== undefined) {
            // At the initial position, the rows before the target can belong to a different section.
            // Use their size above the window when they agree with each other but differ from the average.
            const size = this.known(first);
            if (size && size === this.known(first + 1) && size === this.known(first + 2) && size !== this.known(at)) {
                this.free = this.offset(first, true);
                this.above = size;
                return;
            }
            if (!rising) return;
        }
        this.free = this.offset(index, true);
        if (this.free) {
            const above = this.above + (top - this.offset(index)) / this.free;
            if (above > this.estimate / (rising ? 4 : 3) && above < this.estimate * 3) this.above = above;
        }
    }
    // An edit preserves the accumulated adjustment. Inserted rows start at the current average.
    keep(previous: Geometry<T>, index: number, prior = index) {
        const rows = previous.offset(prior, true);
        this.hold(index, this.offset(index) + previous.place(0, rows, 0) - rows * this.estimate);
    }
    // The end of a prefix of rows, from its measured sizes and its number of unmeasured rows.
    private place(rows: number, free: number, sum: number) {
        return sum + rows * this.gap + free * this.estimate + min(free, this.free) * (this.above - this.estimate);
    }
    offset(index: number, countOnly = false) {
        if (index >= this.length && !countOnly) return this.total;
        const rows = this.row(index);
        let sum = 0;
        let free = rows;
        for (let row = rows; row > 0; row -= (row & -row) >>> 0) {
            const node = this.tree.get(row);
            if (node) {
                sum += node.sum;
                free -= node.count;
            }
        }
        return countOnly ? free : this.place(rows, free, sum);
    }

    at(y: number) {
        if (y >= this.total) return this.length;
        let row = 0;
        let free = 0;
        let sum = 0;
        // offset() sums the same terms in another order. A row starting at y must own it.
        const reach = y + abs(y) * 2 ** -40;
        for (let step = this.capacity; step >= 1; step /= 2) {
            const next = row + step;
            if (next > this.count) continue;
            const node = this.tree.get(next);
            const above = free + step - (node?.count ?? 0);
            const size = sum + (node?.sum ?? 0);
            if (this.place(next, above, size) <= reach) {
                row = next;
                free = above;
                sum = size;
            }
        }
        return this.first(row);
    }

    lastAt(offset: number) {
        return this.first(this.row(this.at(offset)) + 1) - 1;
    }

    column(index: number) {
        return this.packing?.column[index] ?? index % this.columns;
    }
    span(index: number) {
        return this.packing?.span[index] ?? 1;
    }

    visit(start: number, bottom: number, emit: (index: number, y: number) => void) {
        if (start >= this.length) return;
        // Overlapping windows can start partway through a grid row already visited.
        let row = this.row(start);
        if (this.first(row) < start) row++;
        let index = this.first(row);
        let y = this.offset(index);
        for (; row < this.count && y < bottom; row++) {
            const end = this.first(row + 1);
            for (; index < end; index++) emit(index, y);
            y += this.height(row) + this.gap;
        }
    }
}
