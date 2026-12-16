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
import { normalizeSpan, PackedRows, type SpanArray, type SpanInput, spanArrayType } from "@/core/packRows";
import { isMeasured, Samples, sampleSize } from "@/core/Samples";
import type { DataSourceOperation } from "@/types.base";

export interface RowLayoutStoreOptions {
    estimatedSize: number;
    length: number;
    numColumns: number;
    spans?: SpanInput;
}

export class RowLayoutStore implements MutableLayoutStore {
    offsetVersion = 0;
    private estimatedSize: number;
    private knownSizes = new Map<number, number>();
    private lengthValue: number;
    private samples = new Samples();
    private numColumns: number;
    private rowLayout: PrefixLayoutStore;
    private spanTopology?: PackedRows;
    private spanInput?: SpanInput;

    constructor(options: RowLayoutStoreOptions) {
        this.lengthValue = normalizeLength(options.length);
        this.estimatedSize = normalizeSize(options.estimatedSize);
        this.numColumns = normalizeNumColumns(options.numColumns);
        this.spanTopology = this.packSpans(options.spans);
        this.rowLayout = new PrefixLayoutStore(this.getRowCount(), this.estimatedSize);
    }

    get spans(): SpanInput | undefined {
        return this.spanTopology?.span;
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
                    callback(i, offset, Math.abs(this.knownSizes.get(i) ?? this.estimatedSize));
                }
            },
            maxOffset,
        );
    }

    getColumn(index: number) {
        this.assertIndex(index);
        return (this.spanTopology?.column[index] ?? index % this.numColumns) + 1;
    }

    getOffset(index: number) {
        this.assertIndex(index);
        return this.rowLayout.getOffset(this.getRowIndex(index));
    }

    getSize(index: number) {
        this.assertIndex(index);
        return Math.abs(this.knownSizes.get(index) ?? this.estimatedSize);
    }

    getSpan(index: number) {
        this.assertIndex(index);
        return this.spanTopology?.span[index] || 1;
    }

    getTotalSize() {
        return this.rowLayout.getTotalSize();
    }

    getMeasuredAverageSize() {
        return this.samples.count > 0 ? this.samples.sum / this.samples.count : undefined;
    }

    getPositiveMeasuredAverageSize() {
        return this.samples.positive > 0 ? this.samples.sum / this.samples.positive : undefined;
    }

    everyKnownIndex(matches: (index: number) => boolean) {
        for (const index of this.knownSizes.keys()) if (!matches(index)) return false;
        return true;
    }

    findFirstUnmeasuredIndex(fromIndex = 0): number | undefined {
        if (fromIndex < this.length && this.samples.count < this.length) {
            let row = this.rowLayout.findFirstUnmeasuredIndex(this.getRowIndex(fromIndex));
            while (row !== undefined) {
                for (
                    let index = Math.max(fromIndex, this.getRowStartIndex(row));
                    index <= this.getRowEndIndex(row);
                    index++
                ) {
                    if (!isMeasured(this.knownSizes.get(index))) return index;
                }
                row = this.rowLayout.findFirstUnmeasuredIndex(row + 1);
            }
        }
        return undefined;
    }

    getMeasuredCount() {
        return this.samples.count;
    }

    getEstimatedSize() {
        return this.estimatedSize;
    }

    hasIndex(index: number | undefined): index is number {
        return index !== undefined && Number.isInteger(index) && index >= 0 && index < this.length;
    }

    replaceKnownSizeEntries(entries: LayoutStoreSizeEntry[], estimatedSize = this.estimatedSize) {
        const normalizedEstimate = normalizeSize(estimatedSize);
        const knownSizes = new Map<number, number>();
        const samples = new Samples();
        let ordered = true;
        for (const entry of entries) {
            const { index, size, type } = entry;
            this.assertIndex(index);
            const value = sampleSize(normalizeSize(size), type === "measured");
            if (index !== knownSizes.size) ordered = false;
            const old = ordered ? undefined : knownSizes.get(index);
            if (old !== undefined) {
                if (isMeasured(old) && !isMeasured(value)) continue;
                samples.add(old, -1);
            }
            samples.add(value, 1);
            knownSizes.set(index, value);
        }
        this.estimatedSize = normalizedEstimate;
        this.knownSizes = knownSizes;
        this.samples = samples;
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
            if (entry !== undefined) {
                this.knownSizes.delete(knownIndex);
                this.samples.add(entry, -1);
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
        let spans = this.spanTopology?.span;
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
            const next = new Map<number, number>();
            this.knownSizes.forEach((entry, index) => {
                let dest = index;
                for (let i = 0; dest >= first && i < operations.length; i++) {
                    dest = transformIndex(dest, operations[i], true);
                }
                if (dest < 0) this.samples.add(entry, -1);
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
        if (sameGrid && spans === this.spanInput && topologyInvalidationIndex === undefined) return;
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
            const row = Math.max(0, (this.spanTopology.row[at] ?? 0) - 1);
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
        return this.write(index, size, false);
    }

    setMeasuredSize(index: number, size: number) {
        return this.write(index, size, true);
    }

    private write(index: number, size: number, measured: boolean) {
        this.assertIndex(index);
        const old = this.knownSizes.get(index);
        if (!measured && isMeasured(old)) return false;
        const value = sampleSize(normalizeSize(size), measured);
        if (Object.is(old, value)) return false;
        if (old !== undefined) this.samples.add(old, -1);
        this.samples.add(value, 1);
        this.knownSizes.set(index, value);
        return this.syncRowHeight(this.getRowIndex(index));
    }

    private assertIndex(index: number) {
        if (!this.hasIndex(index)) {
            throw new RangeError(`RowLayoutStore index ${index} is out of bounds for length ${this.length}`);
        }
    }

    private getRowCount() {
        return this.spanTopology?.first.length ?? Math.ceil(this.length / this.numColumns);
    }

    private getRowEndIndex(rowIndex: number) {
        return this.spanTopology
            ? (this.spanTopology.first[rowIndex + 1] ?? this.length) - 1
            : Math.min(this.length, (rowIndex + 1) * this.numColumns) - 1;
    }

    getRowIndex(index: number) {
        return this.spanTopology?.row[index] ?? Math.floor(index / this.numColumns);
    }

    private getRowStartIndex(rowIndex: number) {
        return this.spanTopology?.first[rowIndex] ?? rowIndex * this.numColumns;
    }

    // Apply a staged override result only after every user callback has returned.
    applySpans(length: number, numColumns: number, start: number, values: SpanInput) {
        const current = this.spanTopology?.span;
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
            this.spanInput = this.spanTopology!.span;
        }
    }

    private packSpans(input?: SpanInput, row?: number, buffer?: SpanArray) {
        this.spanInput = input;
        if (!input) return;
        const rows = row === undefined ? new PackedRows(this.length, this.numColumns, buffer) : this.spanTopology!;
        rows.pack(this.numColumns, input, row);
        return rows;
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
            const value = dense
                ? sampleSize(dense[index].size, dense[index].type === "measured")
                : this.knownSizes.get(index);
            if (value !== undefined) {
                knownCount++;
                if (isMeasured(value)) measuredCount++;
                maxKnownSize = Math.max(maxKnownSize, Math.abs(value));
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

function normalizeNumColumns(numColumns: number) {
    if (!Number.isInteger(numColumns) || numColumns < 1) {
        throw new RangeError(`RowLayoutStore numColumns must be a positive integer. Received ${numColumns}`);
    }
    return numColumns;
}
