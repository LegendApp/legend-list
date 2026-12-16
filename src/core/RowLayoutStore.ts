import {
    assertMoveRange,
    assertMutationRange,
    type LayoutIndexRange,
    type LayoutStoreSizeEntry,
    type MutableLayoutStore,
    normalizeLength,
    normalizeSize,
    transformIndex,
} from "@/core/LayoutStore";
import { PrefixLayoutStore } from "@/core/PrefixLayoutStore";
import type { DataSourceOperation } from "@/types.base";

type KnownItemSize = Pick<LayoutStoreSizeEntry, "size" | "type">;

type SpanInput = ArrayLike<number | undefined>;
type SpanArray = Uint8Array | Uint16Array | Float64Array;

interface SpanTopology {
    columns: SpanArray;
    input: SpanInput;
    itemRowIndexes: Uint32Array;
    rowStartIndexes: number[];
    spans: SpanArray;
}

export interface RowLayoutStoreOptions {
    estimatedSize: number;
    length: number;
    numColumns: number;
    spans?: SpanInput;
}

export class RowLayoutStore implements MutableLayoutStore {
    offsetVersion = 0;
    private estimatedSize: number;
    private knownSizes = new Map<number, KnownItemSize>();
    private lengthValue: number;
    private measuredCount = 0;
    private positiveMeasuredCount = 0;
    private measuredSizeTotal = 0;
    private numColumns: number;
    private rowLayout: PrefixLayoutStore;
    private spanTopology?: SpanTopology;

    constructor(options: RowLayoutStoreOptions) {
        this.lengthValue = normalizeLength(options.length);
        this.estimatedSize = normalizeSize(options.estimatedSize);
        this.numColumns = normalizeNumColumns(options.numColumns);
        this.spanTopology = this.packSpans(options.spans);
        this.rowLayout = new PrefixLayoutStore(this.getRowCount(), this.estimatedSize);
    }

    get spans(): SpanInput | undefined {
        return this.spanTopology?.spans;
    }

    get length() {
        return this.lengthValue;
    }

    clearKnownSizes() {
        this.replaceKnownSizeEntries([]);
    }

    findIndexRangeAtOffsets(startOffset: number, endOffset: number): LayoutIndexRange | undefined {
        const rowRange = this.rowLayout.findIndexRangeAtOffsets(startOffset, endOffset);
        return rowRange
            ? {
                  end: this.getRowEndIndex(rowRange.end),
                  start: this.getRowStartIndex(rowRange.start),
              }
            : undefined;
    }

    forEachLayout(
        startIndex: number,
        endIndex: number,
        callback: (index: number, offset: number, size: number) => void,
        maxOffset?: number,
    ) {
        const start = Math.max(0, Math.trunc(startIndex));
        const end = Math.min(this.length - 1, Math.trunc(endIndex));

        if (!(start <= end)) return Infinity;
        return this.rowLayout.forEachLayout(
            this.getRowIndex(start),
            this.getRowIndex(end),
            (row, offset) => {
                const last = Math.min(end, this.getRowEndIndex(row));
                for (let i = Math.max(start, this.getRowStartIndex(row)); i <= last; i++) {
                    callback(i, offset, this.knownSizes.get(i)?.size ?? this.estimatedSize);
                }
            },
            maxOffset,
        );
    }

    getColumn(index: number) {
        this.assertIndex(index);
        return this.spanTopology?.columns[index] || (index % this.numColumns) + 1;
    }

    getOffset(index: number) {
        this.assertIndex(index);
        return this.rowLayout.getOffset(this.getRowIndex(index));
    }

    getSize(index: number) {
        this.assertIndex(index);
        return this.knownSizes.get(index)?.size ?? this.estimatedSize;
    }

    getSpan(index: number) {
        this.assertIndex(index);
        return this.spanTopology?.spans[index] || 1;
    }

    getTotalSize() {
        return this.rowLayout.getTotalSize();
    }

    getMeasuredAverageSize() {
        return this.measuredCount > 0 ? this.measuredSizeTotal / this.measuredCount : undefined;
    }

    getPositiveMeasuredAverageSize() {
        return this.positiveMeasuredCount > 0 ? this.measuredSizeTotal / this.positiveMeasuredCount : undefined;
    }

    everyKnownIndex(matches: (index: number) => boolean) {
        for (const index of this.knownSizes.keys()) if (!matches(index)) return false;
        return true;
    }

    findFirstUnmeasuredIndex(fromIndex = 0): number | undefined {
        if (fromIndex < this.length && this.measuredCount < this.length) {
            let row = this.rowLayout.findFirstUnmeasuredIndex(this.getRowIndex(fromIndex));
            while (row !== undefined) {
                for (
                    let index = Math.max(fromIndex, this.getRowStartIndex(row));
                    index <= this.getRowEndIndex(row);
                    index++
                ) {
                    if (this.knownSizes.get(index)?.type !== "measured") return index;
                }
                row = this.rowLayout.findFirstUnmeasuredIndex(row + 1);
            }
        }
        return undefined;
    }

    getMeasuredCount() {
        return this.measuredCount;
    }

    getEstimatedSize() {
        return this.estimatedSize;
    }

    hasIndex(index: number | undefined): index is number {
        return index !== undefined && Number.isInteger(index) && index >= 0 && index < this.length;
    }

    replaceKnownSizeEntries(entries: LayoutStoreSizeEntry[], estimatedSize = this.estimatedSize) {
        const normalizedEstimate = normalizeSize(estimatedSize);
        const knownSizes = new Map<number, KnownItemSize>();
        let count = 0;
        let positive = 0;
        let total = 0;
        let ordered = true;
        for (const entry of entries) {
            const { index, size } = entry;
            this.assertIndex(index);
            normalizeSize(size);
            const measured = entry.type === "measured";
            if (index !== knownSizes.size) ordered = false;
            const previous = ordered ? undefined : knownSizes.get(index);
            if (previous?.type === "measured") {
                if (!measured) continue;
                count--;
                positive -= Number(previous.size > 0);
                total -= previous.size;
            }
            if (measured) {
                count++;
                positive += Number(size > 0);
                total += size;
            }
            knownSizes.set(index, { size, type: entry.type });
        }
        this.estimatedSize = normalizedEstimate;
        this.knownSizes = knownSizes;
        this.measuredCount = count;
        this.positiveMeasuredCount = positive;
        this.measuredSizeTotal = total;
        // Complete, ordered input can supply the row heights directly without looking up every cell again.
        this.rebuildRows(ordered && entries.length === this.length ? entries : undefined);
    }

    invalidateRange(index: number, count: number) {
        assertMutationRange(this.length, index, count, "invalidateRange");
        this.applyMutations([{ count, index, layout: "invalidate", type: "update" }]);
    }

    private removeSizes(index: number, count: number, changedRows?: Set<number>) {
        const end = index + count;
        const invalidate = (knownIndex: number) => {
            const entry = this.knownSizes.get(knownIndex);
            if (entry) {
                this.knownSizes.delete(knownIndex);
                this.forgetSize(entry);
                changedRows?.add(this.getRowIndex(knownIndex));
            }
        };
        // Visit the smaller of the requested range and the sparse measurement cache.
        if (count < this.knownSizes.size) {
            for (let knownIndex = index; knownIndex < end; knownIndex++) {
                invalidate(knownIndex);
            }
        } else {
            for (const knownIndex of this.knownSizes.keys()) {
                if (knownIndex >= index && knownIndex < end) {
                    invalidate(knownIndex);
                }
            }
        }
    }

    private forgetSize(entry: KnownItemSize) {
        if (entry.type === "measured") {
            this.measuredCount--;
            this.positiveMeasuredCount -= Number(entry.size > 0);
            this.measuredSizeTotal = this.positiveMeasuredCount ? this.measuredSizeTotal - entry.size : 0;
        }
    }

    move(from: number, to: number, count: number) {
        assertMoveRange(this.length, from, to, count);
        this.applyMutations([{ count, from, to, type: "move" }]);
    }

    splice(index: number, deleteCount: number, insertCount: number) {
        assertMutationRange(this.length, index, deleteCount, "splice");
        normalizeLength(insertCount);
        this.applyMutations([{ deleteCount, index, insertCount, type: "splice" }]);
    }

    // Operations are validated against successive lengths before reaching the store.
    applyMutations(operations: readonly DataSourceOperation[]) {
        let length = this.length;
        let spans = this.spanTopology?.spans;
        let first = Infinity;
        let retained = length;
        let remap = false;

        for (const op of operations) {
            if (op.type === "move" && op.count && op.from !== op.to) {
                const { from, to, count } = op;
                first = Math.min(first, from, to);
                remap = true;
                if (spans) {
                    const moved = spans.slice(from, from + count);
                    if (to < from) spans.copyWithin(to + count, to, from);
                    else spans.copyWithin(from, from + count, to + count);
                    spans.set(moved, to);
                }
            } else if (op.type === "splice" && (op.deleteCount || op.insertCount)) {
                const { index, deleteCount, insertCount } = op;
                first = Math.min(first, index);
                const end = index + deleteCount;
                remap ||= !!spans || end !== length;
                retained = Math.min(retained, index);
                length += insertCount - deleteCount;
                if (spans) {
                    if (deleteCount !== insertCount) {
                        const Span = spanArrayType(this.numColumns);
                        const next = new Span(length);
                        next.set(spans.subarray(0, index));
                        next.set(spans.subarray(end), index + insertCount);
                        spans = next;
                    }
                    spans.fill(1, index, index + insertCount);
                }
            } else if (op.type === "update" && op.layout === "invalidate" && op.count) {
                first = Math.min(first, op.index);
            }
        }
        if (first === Infinity) return;

        if (remap) {
            const next = new Map<number, KnownItemSize>();
            this.knownSizes.forEach((entry, index) => {
                let dest = index;
                for (let i = 0; dest >= first && i < operations.length; i++) {
                    dest = transformIndex(dest, operations[i], true);
                }
                if (dest < 0) this.forgetSize(entry);
                else next.set(dest, entry);
            });
            this.knownSizes = next;
            this.lengthValue = length;
            if (spans) this.spanTopology = this.packSpans(spans, spans === this.spans ? 0 : undefined, spans);
            this.rebuildRows();
        } else {
            // Tail edits preserve a contiguous prefix. Never scan it to append or trim.
            if (retained < this.length || length > retained) this.resizeTail(retained, length);
            let rows: Set<number> | undefined;
            for (const op of operations) {
                if (op.type === "update" && op.layout === "invalidate") {
                    rows ??= new Set();
                    this.removeSizes(op.index, op.count, rows);
                }
            }
            if (rows) for (const row of rows) this.syncRowHeight(row);
        }
        return first;
    }

    private resizeTail(retained: number, length: number) {
        if (retained < this.length) this.removeSizes(retained, this.length - retained);
        this.lengthValue = length;
        const boundary = Math.ceil(retained / this.numColumns);
        this.rowLayout.splice(boundary, this.rowLayout.length - boundary, this.getRowCount() - boundary);
        if (retained % this.numColumns) this.syncRowHeight(boundary - 1);
        this.offsetVersion++;
    }

    resize(length: number, spans?: SpanInput, numColumns = this.numColumns, topologyInvalidationIndex?: number) {
        normalizeLength(length);
        normalizeNumColumns(numColumns);
        const before = this.length;
        const sameColumns = numColumns === this.numColumns;
        const sameGrid = sameColumns && length === before;
        if (sameGrid && spans === this.spanTopology?.input && topologyInvalidationIndex === undefined) return;
        if (sameColumns && !spans && !this.spanTopology) {
            this.resizeTail(Math.min(before, length), length);
            return;
        }
        if (length < before) this.removeSizes(length, before - length);
        this.lengthValue = length;
        this.numColumns = numColumns;
        if (sameGrid && spans && this.spanTopology && topologyInvalidationIndex !== undefined) {
            // A shrinking span can move into the preceding row.
            const at = Math.max(0, Math.min(length - 1, topologyInvalidationIndex));
            const row = Math.max(0, (this.spanTopology.itemRowIndexes[at] ?? 0) - 1);
            this.packSpans(spans, row);
            // Revisit the shorter of the changed tail and the sparse measurement cache.
            if (length - this.getRowStartIndex(row) < this.knownSizes.size) {
                this.rowLayout.resize(this.getRowCount());
                for (let i = row; i < this.rowLayout.length; i++) this.syncRowHeight(i);
                this.offsetVersion++;
                return;
            }
        } else {
            this.spanTopology = this.packSpans(spans);
        }
        this.rebuildRows();
    }

    setEstimatedSize(estimatedSize: number) {
        const normalizedSize = normalizeSize(estimatedSize);
        if (normalizedSize !== this.estimatedSize) {
            this.estimatedSize = normalizedSize;
            if (!this.knownSizes.size || this.knownSizes.size === this.length) {
                this.rowLayout.setEstimatedSize(normalizedSize);
                this.offsetVersion++;
            } else this.rebuildRows();
        }
    }

    setCachedSize(index: number, size: number) {
        this.assertIndex(index);
        const previous = this.knownSizes.get(index);
        if (previous?.type === "measured" || previous?.size === size) return false;
        this.knownSizes.set(index, { size: normalizeSize(size), type: "cached" });
        return this.syncRowHeight(this.getRowIndex(index));
    }

    setMeasuredSize(index: number, size: number) {
        this.assertIndex(index);
        const normalizedSize = normalizeSize(size);
        const previous = this.knownSizes.get(index);
        if (previous?.type === "measured" && previous.size === normalizedSize) return false;
        const rowIndex = this.getRowIndex(index);

        const oldSize = previous?.type === "measured" ? previous.size : 0;
        if (previous?.type !== "measured") this.measuredCount++;
        this.measuredSizeTotal += normalizedSize - oldSize;
        this.positiveMeasuredCount += Number(normalizedSize > 0) - Number(oldSize > 0);
        this.knownSizes.set(index, { size: normalizedSize, type: "measured" });
        return this.syncRowHeight(rowIndex);
    }

    private assertIndex(index: number) {
        if (!this.hasIndex(index)) {
            throw new RangeError(`RowLayoutStore index ${index} is out of bounds for length ${this.length}`);
        }
    }

    private getRowCount() {
        return this.spanTopology?.rowStartIndexes.length ?? Math.ceil(this.length / this.numColumns);
    }

    private getRowEndIndex(rowIndex: number) {
        return this.spanTopology
            ? (this.spanTopology.rowStartIndexes[rowIndex + 1] ?? this.length) - 1
            : Math.min(this.length, (rowIndex + 1) * this.numColumns) - 1;
    }

    getRowIndex(index: number) {
        return this.spanTopology?.itemRowIndexes[index] ?? Math.floor(index / this.numColumns);
    }

    private getRowStartIndex(rowIndex: number) {
        return this.spanTopology?.rowStartIndexes[rowIndex] ?? rowIndex * this.numColumns;
    }

    // Apply a staged override result only after every user callback has returned.
    applySpans(length: number, numColumns: number, start: number, values: SpanInput) {
        const current = this.spanTopology?.spans;
        if (current && length === this.length && numColumns === this.numColumns) {
            let changed = -1;
            for (let i = start; i < length; i++) {
                const span = normalizeSpan(values[i - start], numColumns);
                if (span !== current[i]) {
                    if (changed < 0) changed = i;
                    current[i] = span;
                }
            }
            if (changed >= 0) this.resize(length, current, numColumns, changed);
        } else {
            this.resize(length, values, numColumns);
            // Release the temporary array. Only the packed spans survive an edit.
            this.spanTopology!.input = this.spanTopology!.spans;
        }
    }

    private packSpans(input?: SpanInput, row?: number, buffer?: SpanArray) {
        if (!input) return;
        const { length, numColumns } = this;
        let topology = this.spanTopology;
        if (topology && row !== undefined) {
            topology.input = input;
        } else {
            const ArrayType = spanArrayType(numColumns);
            topology = {
                columns: new ArrayType(length),
                input,
                itemRowIndexes: new Uint32Array(length),
                rowStartIndexes: [],
                spans: buffer ?? new ArrayType(length),
            };
        }
        const { columns, itemRowIndexes, rowStartIndexes, spans } = topology;
        row ??= 0;
        const start = rowStartIndexes[row] ?? 0;
        rowStartIndexes.length = row;
        let column = numColumns;
        for (let index = start; index < length; index++) {
            const span = normalizeSpan(input[index], numColumns);
            if (column + span > numColumns) {
                rowStartIndexes.push(index);
                column = 0;
            }
            columns[index] = column + 1;
            itemRowIndexes[index] = rowStartIndexes.length - 1;
            spans[index] = span;
            column += span;
        }
        return topology;
    }

    private rebuildRows(dense?: LayoutStoreSizeEntry[]) {
        this.offsetVersion++;
        this.rowLayout = new PrefixLayoutStore(this.getRowCount(), this.estimatedSize);
        if (!this.knownSizes.size) return;
        const rows: LayoutStoreSizeEntry[] = [];
        // A dense walk touches at most two cells per known size and avoids collecting row indexes.
        if (this.knownSizes.size * 2 < this.length) {
            const sparseRows = new Set<number>();
            for (const index of this.knownSizes.keys()) sparseRows.add(this.getRowIndex(index));
            for (const row of sparseRows) this.syncRowHeight(row, rows);
        } else {
            for (let row = 0; row < this.rowLayout.length; row++) this.syncRowHeight(row, rows, dense);
        }
        this.rowLayout.replaceKnownSizeEntries(rows);
    }

    private syncRowHeight(rowIndex: number, rows?: LayoutStoreSizeEntry[], dense?: LayoutStoreSizeEntry[]) {
        const start = this.getRowStartIndex(rowIndex);
        const end = this.getRowEndIndex(rowIndex);
        let knownCount = 0;
        let measuredCount = 0;
        let maxKnownSize = 0;

        for (let index = start; index <= end; index++) {
            const entry = dense ? dense[index] : this.knownSizes.get(index);
            if (entry) {
                knownCount++;
                if (entry.type === "measured") measuredCount++;
                maxKnownSize = Math.max(maxKnownSize, entry.size);
            }
        }

        const count = end - start + 1;
        const measured = measuredCount === count;
        const known = knownCount === count || maxKnownSize > this.estimatedSize;
        if (rows) {
            if (known) rows.push({ index: rowIndex, size: maxKnownSize, type: measured ? "measured" : "cached" });
            return false;
        }
        const changed = measured
            ? this.rowLayout.setMeasuredSize(rowIndex, maxKnownSize)
            : known
              ? this.rowLayout.setCachedSize(rowIndex, maxKnownSize)
              : this.rowLayout.clearKnownSize(rowIndex);
        if (changed) this.offsetVersion++;
        return changed;
    }
}

function spanArrayType(numColumns: number) {
    return numColumns < 256 ? Uint8Array : numColumns < 65536 ? Uint16Array : Float64Array;
}

function normalizeNumColumns(numColumns: number) {
    if (!Number.isInteger(numColumns) || numColumns < 1) {
        throw new RangeError(`RowLayoutStore numColumns must be a positive integer. Received ${numColumns}`);
    }
    return numColumns;
}

function normalizeSpan(span: number | undefined, numColumns: number) {
    let normalizedSpan = 1;
    if (span !== undefined && Number.isFinite(span)) {
        normalizedSpan = Math.max(1, Math.min(numColumns, Math.round(span)));
    }
    return normalizedSpan;
}
