import { normalizeSpan, PackedRows } from "@/core/packRows";
import { isNative } from "@/platform/host";
import type { DataSourceOperation } from "@/types.base";
import { abs, max, min } from "@/utils/math";
import type { ListInputs } from "./Viewport";
import { differs, layoutSize, sameValues, spansChanged } from "./validation";

type SavedRow = [index: number, size: number, item: unknown, last: boolean, inputs: unknown[]];
const saved = new WeakMap<object, Map<string, SavedRow>>();
const limit = 1000;
const requested = 128;

// The same boundary can be reached by adding fractional heights in different orders.
export function inclusive(y: number) {
    return y + abs(y) * 2 ** -40;
}

type Edit = Exclude<DataSourceOperation, { type: "reset" }>;
// Row numbers beyond the covered blocks use the estimate without allocating storage.
const blockSize = 32;
type Resize = { index: number; size: number | undefined };
type Cell = { size: number; key?: string; time: number };

// Blocks are ordered by their first row. sum/known describe this block; top/items
// are the Fenwick totals for this block and its predecessors up to the low bit.
type Block = { time: number; start: number; rows: Cell[]; known: number; sum: number; top: number; items: number };
// A row that can hold the scroll position. Its offset is from before a change.
export type Anchor = { key: string; index: number; top: number };

// Measured sizes survive an extraData change. A fixed-size callback can depend on it.
export function sameSizing<T>(before: ListInputs<T>, next: ListInputs<T>) {
    return !(
        differs(before, next, ["getFixedItemSize", "keyExtractor", "estimatedItemSize", "estimateFromRows"]) ||
        (next.getFixedItemSize && next.extraData !== before.extraData)
    );
}

export function listLength<T>({ dataSource, data }: Pick<ListInputs<T>, "dataSource" | "data">) {
    const length = dataSource?.getLength() ?? data?.length ?? 0;
    if (!Number.isInteger(length) || length < 0 || length > 0xffffffff) throw new RangeError("Invalid length");
    return length;
}

// The last position that passes, or -1. Every position before it must also pass.
export function lastWhere(length: number, passes: (i: number) => boolean) {
    let i = 0;
    while (i < length) {
        const m = (i + length) >>> 1;
        if (passes(m)) i = m + 1;
        else length = m;
    }
    return i - 1;
}

export class Geometry<T> {
    private blocks: Block[] = [];

    // Only this prefix of the block index has up-to-date Fenwick totals.
    private indexed = 0;
    // The first unmeasured rows are above the reader. They have their own size, which keeps the rows on screen
    // in place when the estimate changes.
    private above = 0;
    private free = 0;
    // The unmeasured rows before the last position we placed.
    private unknown = 0;
    // A cell with an older or equal timestamp is a provisional height.
    private stale = 0;
    // Array remounts reuse the latest surviving measurements in insertion order.
    private ordered: number[] = [];
    // Sizes by item. One column shares the row blocks.
    private cells = this.blocks;

    samples = 0;
    private byKey?: Map<string, number>;
    private readonly packing?: PackedRows;
    readonly gap: number;
    private count: number;
    readonly columns: number;
    estimate: number;

    private positive = 0;
    // Single-column lists accumulate exact sizes. Grids accumulate changes to each estimated row maximum.
    private sum = 0;
    sampled = false;
    length: number;

    // Only mixed layouts need to remember which callbacks declined a fixed size.
    variable?: Set<number>;

    private prefix = 0;
    revision = 0;
    // Only rows after the first changed height can need a new position.
    dirty = 0;

    private inputs: ListInputs<T>;
    private fixed: ListInputs<T>["getFixedItemSize"];
    constructor(inputs: ListInputs<T> = {}, previous?: Geometry<T>) {
        this.inputs = inputs;
        this.fixed = inputs.getFixedItemSize;
        const columns = inputs.numColumns ?? 1;
        this.columns = columns;
        if (columns > 1) this.cells = [];

        const length = listLength(inputs);
        this.length = length;
        this.estimate = previous?.estimate ?? inputs.estimatedItemSize ?? 100;
        if (previous) this.keep(previous);
        const wrapper = inputs.columnWrapperStyle;
        this.gap = wrapper?.rowGap ?? wrapper?.gap ?? 0;
        const override = inputs.overrideItemLayout;
        if (columns > 1 && override) {
            this.packing = new PackedRows(length, columns);
            this.packing.pack(columns, (index) => {
                const layout: { span?: number } = {};
                const item = this.item(index);
                if (item !== undefined) override(layout, item, index, columns);
                return layout.span;
            });
        }
        this.count = this.packing?.first.length ?? Math.ceil(length / columns);
        // An array can supply a better estimate without reading every row up to an initial index.
        if (inputs.data && this.fixed && inputs.estimateFromRows) {
            this.resolveRows(min(length, 20) - 1);
            if (!this.variable) this.estimate = this.cells[0]?.sum / this.prefix || this.estimate;
            // The last sampled grid row can have cells that still use the estimate.
            if (columns > 1 && length) this.fitRow(this.row(this.prefix - 1));
            if (!this.estimate) this.resolveRows(length - 1);
        } else if (!this.estimate) this.estimate = 100;
    }

    get measured() {
        return this.each((_, cell) => cell.key !== undefined, true);
    }

    // Keep positions stable through reflow. Each row must be measured again at the new width.
    reflow(next: ListInputs<T>) {
        this.inputs = next;
        this.byKey = undefined;
        this.stale++;
        // Keep array keys so the next refresh can relocate these provisional heights.
        if (next.dataSource) {
            this.each((_, cell) => {
                cell.key = undefined;
            }, true);
        }
    }

    // Validate the results attached to cached cells before adopting new callbacks.
    // Unvisited items always use the latest callbacks when they enter the window.
    private refresh(next: ListInputs<T>, data: readonly T[]) {
        const { inputs: before, fixed, packing } = this;
        const size = next.getFixedItemSize;
        const key = next.keyExtractor;
        if (
            data.length !== this.length ||
            this.variable ||
            this.stale ||
            (!fixed && this.columns === 1 && this.samples !== this.ordered.length) ||
            !!fixed !== !!size ||
            !!before.keyExtractor !== !!key ||
            before.estimatedItemSize !== next.estimatedItemSize ||
            before.estimateFromRows !== next.estimateFromRows ||
            (fixed && (before.extraData !== next.extraData || this.ordered.length)) ||
            (this.columns > 1 && (!packing || !next.overrideItemLayout))
        )
            return false;
        if (packing && spansChanged(before, next)) {
            for (let i = 0; i < data.length; i++) {
                const layout: { span?: number } = {};
                const item = data[i];
                if (item !== undefined) next.overrideItemLayout!(layout, item, i, this.columns);
                if (normalizeSpan(layout.span, this.columns) !== packing.span[i]) return false;
            }
        }
        if (!this.checkCells(next, data)) return false;
        this.inputs = next;
        this.fixed = size;
        this.keys.clear();
        this.byKey = undefined;
        return true;
    }

    // Check each cached result once. Collect resizes only for edits with stable callbacks,
    // so a failed validation always leaves the old layout intact for reconciliation.
    private checkCells(next: ListInputs<T>, data: readonly T[], changes?: Resize[]) {
        const { inputs: before, cells } = this;
        const prior = before.data!;
        const { getFixedItemSize: size, getItemType: type, keyExtractor: key } = next;
        const validate = size ? size !== this.fixed || type !== before.getItemType : key !== before.keyExtractor;
        if ((!size && !key) || (!validate && prior === data)) return true;
        const since = changes && size ? this.stale : -1;
        for (let j = 0; j < cells.length; j++) {
            const { start, rows, time } = cells[j];
            if (time <= since) continue;
            for (let i = start, end = start + rows.length; i < end; i++) {
                if (!validate) {
                    while (i < end && prior[i] === data[i]) i++;
                    if (i === end) break;
                }
                const cell = rows[i - start];
                if (!cell || cell.time <= since) continue;
                const item = data[i]!;
                if (size) {
                    const height = size(item, i, type?.(item, i) ?? "");
                    if (height === cell.size) continue;
                    if (!changes || changes.length === requested) return false;
                    changes.push({ index: i, size: height });
                } else if (key!(item, i) !== cell.key) return false;
            }
        }
        return true;
    }

    // Apply an array change without rebuilding when unchanged rows keep their index.
    reuse(next: ListInputs<T>) {
        const { inputs: before, fixed } = this;
        const { data } = next;
        const prior = before.data;
        if (!data || !prior || !this.length || data.length < this.length || next.dataVersion !== before.dataVersion)
            return false;
        if (
            !sameSizing(before, next) ||
            next.getItemType !== before.getItemType ||
            next.overrideItemLayout !== before.overrideItemLayout
        )
            return this.refresh(next, data);
        if (
            data === prior ||
            (fixed
                ? this.packing || this.variable || !this.estimate
                : // Provisional rows have no key to follow, so only a rebuild can drop them.
                  this.columns > 1 || this.stale || this.samples !== this.ordered.length)
        )
            return false;
        const shift = data.length - prior.length;
        const changed: Resize[] = [];
        let start = prior.length;
        if (fixed && shift) while (start && prior[start - 1] === data[start - 1 + shift]) start--;
        if (!start) {
            // Index-dependent sizes stay as hints until resolve() reads the latest item.
            this.stale++;
            this.prefix = 0;
        } else if (!this.checkCells(next, data, changed)) return false;
        // Keys depend on both item and index. Pinned rows can have a key before they have a size.
        for (const index of this.keys.keys()) if (!Object.is(prior[index], data[index])) this.keys.delete(index);
        const last = this.count - 1;
        const partial = this.length % this.columns;
        this.inputs = next;
        this.length = data.length;
        this.count = Math.ceil(data.length / this.columns);
        // A new cell can make an incomplete last row taller.
        if (partial) this.fitRow(last);
        this.byKey = undefined;
        for (const { index, size } of changed) {
            if (size === undefined) this.guess(index, this.size(index));
            this.setFixed(index, size);
        }
        return true;
    }

    relocate?: (index: number, position?: true | "size") => number;
    edit(operations: Edit[]) {
        const { inputs, blocks } = this;
        const last = listLength(inputs) - 1;
        const append = operations.every((op) => op.type === "splice" && op.index >= this.length);
        const keep = this.columns === 1 && (!this.fixed || append);
        const tail = this.raw(last);
        if (!append) this.keys.clear();
        this.byKey = undefined;
        const steps = operations.map((operation) => {
            const move = operation.type === "move";
            const from = move ? operation.from : operation.index;
            const to = move ? operation.to : from;
            const splice = operation.type === "splice";
            const count = splice ? operation.deleteCount : operation.count;
            const insertCount = splice ? operation.insertCount : count;
            const preserve = operation.type === "update" && operation.layout === "preserve";
            const end = from + count;
            const transform = (i: number, position?: true | "size") => {
                if (i >= from && i < end) {
                    if (move) return to + i - from;
                    if (position === true) return min(i, from + max(0, insertCount - 1));
                    return position && preserve ? i : -1;
                }
                if (i >= end) i -= count;
                return i < to ? i : i + insertCount;
            };
            if (!keep || preserve || append) return transform;
            // Repack only the boundary blocks. Shift intact blocks without visiting their cells.
            let n = max(0, this.find(min(from, to) - 1));
            this.indexed = min(n, this.indexed);
            const loose: Block[] = [];
            const cuts = [from, end, to > from ? to + count : to];
            const stop = max(...cuts);
            for (let j = n; j < blocks.length; j++) {
                const b = blocks[j];
                const i = transform(b.start);
                if (b.start > stop || (i >= 0 && cuts.every((t) => t < b.start || t > b.start + b.rows.length))) {
                    b.start = i;
                    blocks[n++] = b;
                } else {
                    loose.push(b);
                }
            }
            blocks.length = n;
            // A single moved row is always in the boundary blocks we reinsert below.
            if (move && count > 1) blocks.sort((a, b) => a.start - b.start);
            for (const b of loose)
                b.rows.forEach((cell, j) => {
                    this.samples--;
                    this.sum -= cell.size;
                    this.positive -= +!!cell.size;
                    const dest = transform(b.start + j);
                    if (dest >= 0) this.write(dest, cell);
                });
            return transform;
        });
        this.relocate = (i, kind) => {
            for (const step of steps) if (i >= 0) i = step(i, kind);
            return i;
        };
        if (!keep) return false;
        this.length = this.count = last + 1;
        this.revision++;
        this.dirty = 0;
        if (!append && inputs.estimateFromRows === true) this.estimate = inputs.estimatedItemSize || 100;
        if (tail && !this.raw(last)) this.keepTail(last, tail);
        return true;
    }

    private keepTail(index: number, cell: Cell) {
        if (
            cell.size &&
            index === this.length - 1 &&
            this.inputs.maintainScrollAtEnd &&
            !this.fixed &&
            cell.key === this.key(index, undefined, true)
        )
            this.guess(index, cell.size);
    }
    item(index: number) {
        const inputs = this.inputs;
        return inputs.dataSource ? inputs.dataSource.getItem(index) : inputs.data![index];
    }

    private readonly keys = new Map<number, string>();
    key(index: number, item?: T, remember?: boolean) {
        const inputs = this.inputs;
        if (!inputs.dataSource && !inputs.keyExtractor) return String(index);
        const known = this.keys.get(index);
        if (known !== undefined) return known;
        const key = inputs.dataSource
            ? inputs.dataSource.getKey(index)
            : inputs.keyExtractor!(item ?? inputs.data![index], index);
        // Key lookups are disposable. Only measurements must survive a long scroll.
        if (remember) {
            if (this.keys.size >= limit) this.keys.clear();
            this.keys.set(index, key);
        }
        return key;
    }

    // Only callers reading getState().sizes need the second index.
    get knownSizes() {
        let sizes = this.byKey;
        if (!sizes) {
            this.byKey = sizes = new Map<string, number>();
            this.each((index, { size }) => {
                sizes!.set(this.key(index), size);
            });
        }
        return sizes;
    }

    averages() {
        const averages: Record<string, { count: number; average: number }> = Object.create(null);
        this.each((index, { size }) => {
            if (!size || (this.fixed && !this.variable?.has(index))) return;
            const type = this.inputs.getItemType;
            const item = type && this.item(index);
            const name = (item !== undefined && type?.(item, index)) || "default";
            const value = averages[name] ?? { average: 0, count: 0 };
            averages[name] = value;
            value.average += (size - value.average) / ++value.count;
        });
        return averages;
    }
    // Visit confirmed cells, or also provisional ones and those kept through an empty array.
    protected each(visit: (i: number, cell: Cell) => boolean | void, all?: boolean) {
        // Visit keyed measurements in their original order. A mixed list also has unkeyed fixed heights.
        const ordered = all && this.ordered.length;
        if (ordered) {
            if (this.ordered.some((i) => visit(i, this.raw(i)!))) return true;
            if (!this.fixed) return false;
        }
        const since = all ? -1 : this.length ? this.stale : Infinity;
        // Skip entire stale blocks.
        return this.cells.some(
            (b) =>
                b.time > since &&
                b.rows.some(
                    (cell, i) => cell.time > since && (!ordered || cell.key === undefined) && visit(i + b.start, cell),
                ),
        );
    }
    // Move known sizes and return the first surviving anchor in viewport priority order.
    reconcile(previous: Geometry<T>, anchors: Anchor[], shift: number, preserve: boolean) {
        const source = this.inputs.dataSource;
        const carry = preserve && this !== previous;
        const edited = this.relocate;

        if (!this.length) {
            // Keep measurements through a transient empty array.
            if (!source && carry && previous.measured) {
                this.blocks = previous.blocks;
                this.cells = previous.cells;
                this.ordered = previous.ordered;
                this.stale = previous.stale;
            }
            return;
        }
        // Try the edited, unchanged and shifted positions before scanning once for any others.
        const pending = new Map<string, { cell?: Cell; index?: number }>();
        const locate = (key: string, i: number, cell?: Cell) => {
            const index = this.follow(key, i, shift, true);
            if (index === undefined && !edited && !pending.has(key)) pending.set(key, { cell });
            return index;
        };
        const retain = (i: number, { size, key, time }: Cell) => {
            if (i < this.length && !this.resolve(i) && (key !== undefined || (edited && time <= previous.stale)))
                this.measure(i, size, key, +(time > previous.stale));
        };
        if (carry)
            previous.each((i, cell) => {
                const { size, key } = cell;
                const j = edited ? edited(i, "size") : key === undefined ? i : locate(key, i, cell);
                if (j === undefined) return;
                if (j < 0) this.keepTail(i, cell);
                else if (key !== undefined || (edited ? size !== this.estimate : !source)) retain(j, cell);
            }, true);
        anchors.some((a) => locate(a.key, a.index) !== undefined);
        let count = pending.size;
        for (let i = 0; i < this.length && count; i++) {
            const match = pending.get(this.key(i));
            if (match && match.index === undefined) {
                count--;
                // As in a direct match, apply the measurement as soon as we find the key.
                match.index = i;
                if (match.cell) retain(i, match.cell);
            }
        }
        // Carry adjusted whole rows only after rebuilding the packed geometry.
        if (
            carry &&
            this.columns > 1 &&
            previous.free &&
            this.columns === previous.columns &&
            this.estimate === previous.estimate
        ) {
            this.free = min(previous.free, this.count - this.samples);
            this.above = previous.above;
        }
        for (const prior of anchors) {
            const index = pending.get(prior.key)?.index ?? this.follow(prior.key, prior.index, shift, true);
            if (index !== undefined) return { index, prior };
        }
    }

    // Use the revision seen by the viewport. The source may have changed before cleanup.
    history(mode: "save" | "restore" | "clear", revision?: number, cross?: number) {
        const { inputs: p, length } = this;
        const { data, dataSource } = p;
        const owner = dataSource ?? data;
        if (!owner || this.columns !== 1 || p.ItemSeparatorComponent) return;
        const cacheKey = dataSource ?? p.keyExtractor ?? owner;
        let rows = saved.get(cacheKey) ?? saved.get(owner);
        if (mode === "clear") return rows?.clear();
        if (!cross || !length) return;
        if (mode === "save") {
            rows ??= new Map();
            saved.set(cacheKey, rows);
        } else if (!rows) return;
        saved.set(owner, rows);
        const inputs = [
            revision,
            cross,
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
        ];
        if (mode === "save") {
            // Source edits shift whole blocks. Collect their current positions only on detach.
            const indices = this.ordered.slice(-limit);
            if (dataSource) this.each((i, cell) => cell.key !== undefined && indices.push(i) === limit);
            for (const index of indices) {
                const { key, time, size } = this.raw(index)!;
                if (time <= this.stale) continue;
                rows.delete(key!);
                rows.set(key!, [index, size, data?.[index], index === length - 1, inputs]);
                if (rows.size > limit) rows.delete(rows.keys().next().value!);
            }
        } else {
            for (const [key, [i, size, item, last, layout]] of rows) {
                if (
                    i < length &&
                    this.known(i) === undefined &&
                    last === (i === length - 1) &&
                    sameValues(inputs, layout) &&
                    // A matching source revision validates every position without fetching offscreen items.
                    (!data || (data[i] === item && this.key(i) === key && !this.resolve(i)))
                )
                    this.guess(i, size);
            }
        }
    }

    // An estimate for one row, replaced by its first measurement.
    private guess(index: number, size: number) {
        this.measure(index, size, this.raw(index)?.key, 0);
        this.byKey?.delete(this.key(index));
    }
    // At a start seek, resolve the next row only after the previous row has its type estimate.
    fill(index: number, bottom?: number) {
        const type = this.inputs.getItemType;
        if (!type || !this.inputs.dataSource || this.columns > 1) return;
        let averages: ReturnType<Geometry<T>["averages"]> | undefined;
        do {
            if (!this.raw(index) && !this.resolve(index)) {
                averages ??= this.averages();
                const item = this.item(index);
                const avg = item !== undefined && averages[type(item, index) || "default"]?.average;
                if (avg && (bottom !== undefined || avg > this.estimate)) this.guess(index, Math.round(avg * 8) / 8);
            }
        } while (++index < this.length && this.offset(index) <= bottom!);
    }
    needsSize(row: { fixed: boolean; index: number }) {
        return !row.fixed && this.known(row.index) === undefined;
    }
    known(index: number) {
        const cell = this.raw(index);
        if (cell && index < this.length && cell.time > this.stale) return cell.size;
    }

    // Only requested keys are remembered, and a remembered index is checked before use. A miss
    // holds until the next change, so pinned keys do not scan every frame.
    private found = new Map<string, number>();
    index(key: string): number | undefined {
        const inputs = this.inputs;
        const source = inputs.dataSource;
        if (!source && !inputs.keyExtractor) {
            const index = Number(key);
            return Number.isInteger(index) && this.has(index, key) ? index : undefined;
        }
        const found = this.found;
        let index = found.get(key);
        found.delete(key);
        if (index === undefined || (index >= 0 && !this.has(index, key))) {
            const scan = !source?.getIndex;
            index = source?.getIndex?.(key) ?? -1;
            for (let i = 0; scan && index < 0 && i < this.length; i++) if (this.has(i, key)) index = i;
            if (found.size >= requested) found.delete(found.keys().next().value!);
        }
        found.set(key, index);
        return index < 0 ? undefined : index;
    }
    private has(index: number, key: string, remember?: boolean) {
        return index >= 0 && index < this.length && this.key(index, undefined, remember) === key;
    }
    // Try the old index and a possible prepend before scanning for the key.
    matchIndex(key: string, prior: number, shift: number, remember?: boolean) {
        if (this.has(prior, key, remember)) return prior;
        if (shift && this.has(prior + shift, key, remember)) return prior + shift;
    }

    follow(key: string, prior: number, shift: number, remember?: boolean) {
        return this.matchIndex(key, this.relocate?.(prior, true) ?? prior, shift, remember);
    }
    // Remembered keys usually survive at their relocated, unchanged or shifted index.
    inherit({ found, relocate }: Geometry<T>, shift: number, edited?: boolean) {
        this.relocate = edited ? relocate : undefined;
        this.found = new Map();
        for (const [key, prior] of found) {
            const index = this.follow(key, prior, shift);
            if (index !== undefined) this.found.set(key, index);
        }
    }

    row(index: number) {
        return this.columns === 1 ? index : (this.packing?.row[index] ?? Math.floor(index / this.columns));
    }

    first(row: number) {
        return this.packing ? (this.packing.first[row] ?? this.length) : min(this.length, row * this.columns);
    }

    private find(row: number, blocks = this.blocks) {
        const j = blocks.length;
        if (j && blocks[j - 1].start <= row) return j - 1;
        // Try the dense-list position before falling back to binary search after an edit or gap.
        const group = row >>> 5;
        if (group + 1 < j && blocks[group].start <= row && blocks[group + 1].start > row) return group;
        return lastWhere(j, (m) => blocks[m].start <= row);
    }
    private raw(i: number, blocks = this.cells): Cell | undefined {
        const b = blocks[this.find(i, blocks)];
        // Safari is slow to read past the end of an array.
        if (b && i < b.start + b.rows.length) return b.rows[i - b.start];
    }
    size(i: number) {
        const cell = this.raw(i);
        if (cell) return cell.size;
        // A partially measured row uses the same fallback as fitRow for remaining cells.
        if (!this.free || (this.columns > 1 && this.raw(this.row(i), this.blocks))) return this.estimate;
        return this.unmeasured(i) < this.free ? this.above : this.estimate;
    }

    // Set a grid row to its tallest cell.
    private fitRow(row: number, until = -1) {
        let height = 0;
        const end = this.first(row + 1);
        for (let i = this.first(row); i < end; i++) {
            if (i === this.prefix && i <= until) this.resolve(this.prefix++, undefined, undefined, true);
            height = max(height, this.raw(i)?.size ?? this.estimate);
        }
        return this.write(row, this.shared(height));
    }

    resolve(index: number, item?: T, type?: string, filling?: boolean) {
        if (!this.fixed || this.variable?.has(index)) return false;
        if (this.known(index) !== undefined) return true;
        item ??= this.item(index);
        if (this.inputs.dataSource && item === undefined) return false;
        const size = this.fixed(item!, index, type ?? this.inputs.getItemType?.(item!, index) ?? "");
        return this.setFixed(index, size, filling);
    }

    private setFixed(index: number, size: number | undefined, filling?: boolean) {
        if (size === undefined) {
            this.variable ??= new Set();
            this.variable.add(index);
            return false;
        }
        this.measure(index, layoutSize(size), undefined, undefined, filling);
        return true;
    }

    resolveRows(index: number, initial?: boolean) {
        if (!this.fixed || index >= this.length) return;
        if (initial || this.inputs.dataSource) this.resolve(index);
        else
            while (this.prefix <= index) {
                if (this.columns === 1) this.resolve(this.prefix++);
                else this.fitRow(this.row(this.prefix), index);
            }
    }

    private fixedRows: Cell[] = [];
    // Identical unkeyed cells can share a size and a measurement generation.
    // Overwriting a cache entry leaves existing rows intact.
    private shared(size: number, time = this.stale + 1, key?: string): Cell {
        if (key !== undefined) return { key, size, time };
        const bucket = size & 511;
        const cached = this.fixedRows[bucket];
        if (cached?.size === size && cached.time === time) return cached;
        const cell = { size, time };
        this.fixedRows[bucket] = cell;
        return cell;
    }
    measure(index: number, size: number, key?: string, time?: number, filling?: boolean) {
        if (index < 0 || index >= this.length || !(size >= 0 && size < Infinity)) return false;
        this.byKey?.set(key ?? this.key(index), size);
        const samples = this.samples;
        let changed = this.write(index, this.shared(size, time, key), this.cells);
        if (this.columns > 1 && !filling) changed = this.fitRow(this.row(index));
        // Consume the adjusted estimate when its row measures, before it can move to an appended row.
        // Restoring a cached measurement already accounted for in the prefix does not consume it again.
        if (
            this.free &&
            (!isNative || this.inputs.synchronous || this.columns > 1) &&
            time === undefined &&
            this.samples !== samples &&
            (this.free === this.count - samples || this.unmeasured(index) < this.free)
        )
            this.free--;
        return changed;
    }
    private write(row: number, cell: Cell, blocks = this.blocks) {
        let j = this.find(row, blocks),
            b = blocks[j];
        if (!b || row >= b.start + blockSize) {
            b = blocks[++j];
            if (b && b.start + b.rows.length <= row + blockSize) {
                b.rows = Array(b.start - row).concat(b.rows);
                b.start = row;
            } else {
                b = { items: 0, known: 0, rows: [], start: row, sum: 0, time: 0, top: 0 };
                blocks.splice(j, 0, b);
                if (blocks === this.blocks) this.indexed = min(this.indexed, j);
            }
        }
        const i = row - b.start,
            old = b.rows[i];
        if (cell.key !== undefined && this.inputs.data && this.columns === 1 && old?.key === undefined)
            this.ordered.push(row);
        b.rows[i] = cell;
        b.time = max(b.time, cell.time);
        const before = old?.size ?? 0;
        const diff = cell.size - before;
        b.sum += diff;
        if (blocks !== this.blocks) return false;
        if (!old) {
            this.samples++;
            b.known++;
        }
        this.positive += +!!cell.size - +!!before;
        this.sum += diff;
        for (let k = j + 1; k <= this.indexed; k += k & -k) {
            blocks[k - 1].top += diff;
            if (!old) blocks[k - 1].items++;
        }
        if (cell.size === (old?.size ?? this.estimate) && (!this.free || old)) return false;
        this.revision++;
        this.dirty = min(row, this.dirty);
        return true;
    }
    get total() {
        return this.place(this.count, this.samples, this.sum) - (this.count ? this.gap : 0);
    }

    // Before holding the opening offset, estimate unknown rows from their measured siblings.
    learnGridEnd(start: number, height: number) {
        if (this.free || !this.inputs.estimateFromRows || start < 0 || this.samples === this.count) return false;
        const first = this.row(start);
        const count = this.count - first;
        if (count < 3 || !first) return false;
        let sum = 0;
        let largest = 0;
        for (let row = first; row < this.count; row++) {
            const size = this.raw(row, this.blocks)?.size;
            if (!size) return false;
            sum += size;
            largest = max(largest, size);
        }
        // Require evidence beyond one tall row and enough rows to represent a screen.
        if (sum - largest <= (count - 1) * this.estimate || sum / count > height / 3) return false;
        this.free = this.count - this.samples;
        this.above = min(sum / count, this.estimate * 2);
        this.revision++;
        this.dirty = 0;
        return true;
    }

    learn(start = -1, end = start, height = Infinity, fillsFromEnd = false) {
        let next: number;
        const mode = this.inputs.estimateFromRows;
        if (this.columns !== 1) return false;
        if (!this.free) this.above = this.estimate;
        if (mode === true) {
            this.sampled = true;
            if (!this.positive) return false;
            next = this.sum / this.positive;
        } else {
            if (this.sampled || mode !== "visible" || start < 0 || end <= start) return false;
            const openingEnd = end === this.length - 1 && this.inputs.initialScrollAtEnd && !this.fixed;
            // Include up to one adjacent screen already measured by the browser. Stop at gaps
            // so distant cached rows cannot influence the opening estimate.
            if (openingEnd && !isNative) {
                const earliest = max(0, start - (end - start + 1));
                while (start > earliest && this.known(start - 1) !== undefined) start--;
            }
            const first = start;
            let count = 0,
                matches = 0,
                largest = 0,
                sum = 0;
            for (; start <= end; start++) {
                const size = this.known(start);
                if (size === undefined) return false;
                if (size > 0 && (!this.variable || this.variable.has(start))) {
                    count++;
                    if (openingEnd && abs(size - this.estimate) <= 1) matches++;
                    sum += size;
                    largest = max(largest, size);
                }
            }
            if (count < 2) return false;
            this.sampled = true;
            // Do not extrapolate a few unusual messages when most visible rows confirm the hint.
            if (matches && (matches * 2 > count || largest >= height)) return false;
            const mixed = openingEnd && fillsFromEnd && count >= 3 && largest > sum / count;
            if (mixed) {
                // Use the contiguous part of this opening batch, never a distant cached window.
                const earliest = max(0, first - (end - first + 1));
                for (let i = first - 1; i >= earliest; i--) {
                    const size = this.known(i);
                    if (size === undefined) break;
                    if (size > 0) {
                        count++;
                        sum += size;
                        largest = max(largest, size);
                    }
                }
            }
            next = sum / count;
            // When sizes span the hint, require a total shortfall larger than the tallest row.
            if (next < this.estimate && largest > this.estimate) {
                if (!mixed || this.estimate * count - sum <= largest) return false;
            }
            // Count the hint as one more row when a tall row dominates the sample.
            if (mixed && largest > this.estimate && largest > 2 * next) next = (sum + this.estimate) / (count + 1);
            if (abs(next - this.estimate) <= 1) return false;
        }
        if (next > height * 2 || abs(next - this.estimate) < (this.free ? next / 50 : 0.01)) return false;
        this.estimate = next;
        this.revision++;
        this.dirty = 0;
        return true;
    }
    // At the end of the list all unknown rows precede the anchor, including any in the opening window.
    holdTotal(total: number) {
        const unknown = this.count - this.samples;
        if (!unknown) return;
        const above = (total - this.sum - (this.count - 1) * this.gap) / unknown;
        const rising = this.estimate > (this.inputs.estimatedItemSize ?? 100);
        // A later batch can invalidate the adjustment made before the visible rows were sampled.
        this.free = above > this.estimate / (rising ? 4 : 3) && above < this.estimate * 3 ? unknown : 0;
        this.above = this.free ? above : this.estimate;
        this.dirty = 0;
    }
    // Keep a row in place by sharing the error among the unmeasured rows above it. Avoid an offset write
    // during native deceleration, which can end the fling. Limit the adjustment so the scrollbar stays usable.
    hold(index: number, top: number, first?: number, at = index) {
        if (this.columns > 1) {
            if (first !== undefined || index >= this.length) return;
            if (!this.free) this.above = this.estimate;
        } else if (!this.sampled) return;
        const rising = this.estimate > (this.inputs.estimatedItemSize ?? 100);
        if (first !== undefined) {
            // At the initial position, the rows before the target can belong to a different section.
            // Use their size above the window when they agree with each other but differ from the average.
            const size = this.known(first);
            if (size && size === this.known(first + 1) && size === this.known(first + 2) && size !== this.known(at)) {
                this.dirty = 0;
                this.free = this.unmeasured(first);
                this.above = size;
                return;
            }
            if (!rising) return;
        }
        // Redistributing a measurement can move released rows before the measured row.
        this.dirty = 0;
        this.free = this.unmeasured(index);
        if (this.free) {
            const above = this.above + (top - this.offset(index)) / this.free;
            if (above > this.estimate / (rising ? 4 : 3) && above < this.estimate * 3) this.above = above;
        }
    }
    // An edit keeps the size of the unmeasured rows above the reader. Inserted rows start at the current average.
    keep({ above, free }: Geometry<T>, index?: number) {
        // A grid has one estimate for its rows of cells.
        if (this.columns > 1) return;
        this.above = above;
        this.free = index === undefined ? free : min(free, this.unmeasured(index));
    }
    // Where a prefix of rows ends, from the sum and count of its measured rows. The others use an estimate,
    // so a new estimate changes no cached totals.
    private place(rows: number, known: number, sum: number) {
        const unknown = rows - known;
        const { above, estimate, free } = this;
        const adjusted = min(unknown, free);
        return sum + rows * this.gap + (unknown - adjusted) * estimate + adjusted * above;
    }
    // The offset of a row, or the row at an offset.
    private position(target: number, byHeight?: boolean) {
        const { above, blocks: a, estimate, free, gap } = this;
        while (this.indexed < a.length) {
            // Add the preceding totals that this one covers.
            const b = a[this.indexed];
            const n = ++this.indexed;
            b.top = b.sum;
            b.items = b.known;
            for (let k = 1; !(n & k); k *= 2) {
                b.top += a[n - k - 1].top;
                b.items += a[n - k - 1].items;
            }
        }
        let known = 0,
            n = 0,
            sum = 0;
        if (byHeight)
            for (let step = 1 << (31 - Math.clz32(a.length)); step > 0; step >>>= 1) {
                const m = n + step;
                if (m < a.length && this.place(a[m].start, known + a[m - 1].items, sum + a[m - 1].top) <= target) {
                    known += a[m - 1].items;
                    sum += a[m - 1].top;
                    n = m;
                }
            }
        else {
            n = this.find(target);
            for (let i = n; i > 0; i &= i - 1) {
                known += a[i - 1].items;
                sum += a[i - 1].top;
            }
        }
        const block = a[n];
        if (!byHeight) {
            // Sum known heights first so a fractional estimate is multiplied once, as in total.
            if (block) {
                const length = min(block.rows.length, target - block.start);
                for (let i = 0; i < length; i++) {
                    const cell = block.rows[i];
                    if (cell) {
                        known++;
                        sum += cell.size;
                    }
                }
            }
            this.unknown = target - known;
            return this.place(target, known, sum);
        }
        let row = 0;
        let unknown = 0;
        let y = 0;
        if (block && (n || this.place(block.start, 0, 0) <= target)) {
            const { rows, start } = block;
            unknown = start - known;
            y = this.place(start, known, sum);
            for (; row < rows.length; row++) {
                const cell = rows[row];
                const next = y + gap + (cell ? cell.size : unknown < free ? above : estimate);
                if (next > target) return start + row;
                if (!cell) unknown++;
                y = next;
            }
            row += start;
        }
        const first = max(0, free - unknown);
        const rest = target - y - first * (above + gap);
        return max(0, Math.floor(row + first + rest / ((rest < 0 ? above : estimate) + gap)));
    }
    offset(index: number) {
        return index >= this.length ? this.total : this.position(this.row(index));
    }
    // The number of unmeasured rows before this one.
    private unmeasured(index: number) {
        this.offset(index);
        return this.unknown;
    }

    at(y: number) {
        return y >= this.total ? this.length : this.first(this.position(inclusive(y), true));
    }
    lastAt(offset: number, _top?: number) {
        return this.first(this.row(min(this.at(offset), this.length - 1)) + 1) - 1;
    }

    column(index: number) {
        return this.packing?.column[index] ?? index % this.columns;
    }
    left(index: number) {
        return this.columns > 1 ? (`${(this.column(index) * 100) / this.columns}%` as const) : "0%";
    }
    sameSpans(previous: Geometry<T>) {
        if (!previous.free || !previous.packing || !this.packing) return false;
        const length = min(previous.length, this.length);
        for (let i = 0; i < length; i++) {
            if (previous.packing.span[i] !== this.packing.span[i]) return false;
        }
        return true;
    }
    span(index: number) {
        return this.packing?.span[index] ?? 1;
    }

    visit(
        start: number,
        bottom: number,
        emit: (index: number, y: number) => void,
        _top?: number,
        _mounted?: readonly { index: number }[],
    ) {
        if (start >= this.length) return;
        // Overlapping windows can start partway through a grid row already visited.
        let row = this.row(start);
        if (this.first(row) < start) row++;
        let index = this.first(row);
        let y = this.offset(index);
        let free = this.unknown;
        const a = this.blocks;
        let n = this.find(row);
        for (; row < this.count && y < bottom; row++) {
            const end = this.columns > 1 ? this.first(row + 1) : row + 1;
            for (; index < end; index++) emit(index, y);
            if (a[n + 1]?.start === row) n++;
            const cell = a[n]?.rows[row - a[n].start];
            y += this.gap + (cell ? cell.size : free++ < this.free ? this.above : this.estimate);
        }
    }
}
