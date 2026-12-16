import {
    assertMoveRange,
    assertMutationRange,
    type LayoutIndexRange,
    type LayoutStoreSizeEntry,
    type MutableLayoutStore,
    normalizeLength,
    normalizeSize,
    transformMoveIndex,
} from "@/core/LayoutStore";
import { PrefixLayoutStore } from "@/core/PrefixLayoutStore";

interface KnownItemSize {
    measured: boolean;
    size: number;
}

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
        this.knownSizes.clear();
        this.rebuildRowsAndTotals();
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
                    if (!this.knownSizes.get(index)?.measured) return index;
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
        for (const entry of entries) {
            this.assertIndex(entry.index);
            normalizeSize(entry.size);
            const measured = entry.type === "measured";
            if (measured || !knownSizes.get(entry.index)?.measured) {
                knownSizes.set(entry.index, { measured, size: entry.size });
            }
        }
        this.estimatedSize = normalizedEstimate;
        this.knownSizes = knownSizes;
        this.rebuildRowsAndTotals();
    }

    invalidateRange(index: number, count: number) {
        assertMutationRange(this.length, index, count, "invalidateRange");
        const changedRows = new Set<number>();
        this.removeSizes(index, count, changedRows);
        for (const row of changedRows) this.syncRowHeight(row);
    }

    private removeSizes(index: number, count: number, changedRows?: Set<number>) {
        const end = index + count;
        const invalidate = (knownIndex: number) => {
            const entry = this.knownSizes.get(knownIndex);
            if (entry) {
                this.knownSizes.delete(knownIndex);
                if (entry.measured) {
                    this.measuredCount--;
                    this.positiveMeasuredCount -= Number(entry.size > 0);
                    this.measuredSizeTotal -= entry.size;
                }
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
        if (this.measuredCount === 0) {
            this.measuredSizeTotal = 0;
        }
    }

    move(from: number, to: number, count: number) {
        assertMoveRange(this.length, from, to, count);
        if (count > 0 && from !== to) {
            const knownSizes = new Map<number, KnownItemSize>();
            for (const [index, entry] of this.knownSizes) {
                knownSizes.set(transformMoveIndex(index, from, to, count), entry);
            }
            this.knownSizes = knownSizes;
            const spans = this.spanTopology?.spans;
            if (spans) {
                const moved = spans.slice(from, from + count);
                if (to < from) spans.copyWithin(to + count, to, from);
                else spans.copyWithin(from, from + count, to + count);
                spans.set(moved, to);
                this.packSpans(spans, 0);
            }
            this.rebuildRowsAndTotals();
        }
    }

    resize(length: number, spans?: SpanInput, numColumns = this.numColumns, topologyInvalidationIndex?: number) {
        normalizeLength(length);
        normalizeNumColumns(numColumns);
        const before = this.length;
        const sameColumns = numColumns === this.numColumns;
        const sameGrid = sameColumns && length === before;
        if (sameGrid && spans === this.spanTopology?.input && topologyInvalidationIndex === undefined) return;
        if (length < before) this.removeSizes(length, before - length);
        this.lengthValue = length;
        this.numColumns = numColumns;
        if (sameColumns && !spans && !this.spanTopology) {
            // Only the partial row at the join can gain or lose a cell.
            const edge = Math.min(before, length);
            this.resizeRows(Math.floor(edge / numColumns), Math.ceil(edge / numColumns));
            return;
        }
        if (sameGrid && spans && this.spanTopology && topologyInvalidationIndex !== undefined) {
            // A shrinking span can move into the preceding row.
            const at = Math.max(0, Math.min(length - 1, topologyInvalidationIndex));
            const row = Math.max(0, (this.spanTopology.itemRowIndexes[at] ?? 0) - 1);
            this.packSpans(spans, row);
            // Revisit the shorter of the changed tail and the sparse measurement cache.
            if (length - this.getRowStartIndex(row) < this.knownSizes.size) {
                this.resizeRows(row);
                return;
            }
        } else {
            this.spanTopology = this.packSpans(spans);
        }
        this.rebuildRowsAndTotals();
    }

    splice(index: number, deleteCount: number, insertCount: number) {
        assertMutationRange(this.length, index, deleteCount, "splice");
        normalizeLength(insertCount);
        if (deleteCount > 0 || insertCount > 0) {
            const deletedEnd = index + deleteCount;
            if (!this.spanTopology && deletedEnd === this.length) {
                if (deleteCount) this.resize(index);
                if (insertCount) this.resize(index + insertCount);
                return;
            }
            const knownSizes = new Map<number, KnownItemSize>();
            for (const [knownIndex, entry] of this.knownSizes) {
                if (knownIndex < index) {
                    knownSizes.set(knownIndex, entry);
                } else if (knownIndex >= deletedEnd) {
                    knownSizes.set(knownIndex + insertCount - deleteCount, entry);
                }
            }
            this.knownSizes = knownSizes;
            const spans = this.spanTopology?.spans;
            this.lengthValue += insertCount - deleteCount;
            if (spans) {
                const Span = spanArrayType(this.numColumns);
                const next = new Span(this.length);
                next.set(spans.subarray(0, index));
                next.fill(1, index, index + insertCount);
                next.set(spans.subarray(deletedEnd), index + insertCount);
                this.spanTopology = this.packSpans(next, undefined, next);
            }
            this.rebuildRowsAndTotals();
        }
    }

    setEstimatedSize(estimatedSize: number) {
        const normalizedSize = normalizeSize(estimatedSize);
        if (normalizedSize !== this.estimatedSize) {
            this.estimatedSize = normalizedSize;
            if (!this.knownSizes.size || this.knownSizes.size === this.length) {
                this.rowLayout.setEstimatedSize(normalizedSize);
                this.offsetVersion++;
            } else this.rebuildRowsAndTotals();
        }
    }

    setCachedSize(index: number, size: number) {
        this.assertIndex(index);
        const previous = this.knownSizes.get(index);
        if (previous?.measured || previous?.size === size) return false;
        this.knownSizes.set(index, { measured: false, size: normalizeSize(size) });
        return this.syncRowHeight(this.getRowIndex(index));
    }

    setMeasuredSize(index: number, size: number) {
        this.assertIndex(index);
        const normalizedSize = normalizeSize(size);
        const previous = this.knownSizes.get(index);
        if (previous?.measured && previous.size === normalizedSize) return false;
        const rowIndex = this.getRowIndex(index);

        const oldSize = previous?.measured ? previous.size : 0;
        if (!previous?.measured) this.measuredCount++;
        this.measuredSizeTotal += normalizedSize - oldSize;
        this.positiveMeasuredCount += Number(normalizedSize > 0) - Number(oldSize > 0);
        this.knownSizes.set(index, { measured: true, size: normalizedSize });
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

    private resizeRows(first: number, end = this.getRowCount()) {
        this.rowLayout.resize(this.getRowCount());
        for (let row = first; row < end; row++) this.syncRowHeight(row);
        this.offsetVersion++;
    }

    private rebuildRowsAndTotals() {
        this.offsetVersion++;
        this.measuredCount = 0;
        this.positiveMeasuredCount = 0;
        this.measuredSizeTotal = 0;
        this.rowLayout = new PrefixLayoutStore(this.getRowCount(), this.estimatedSize);
        if (!this.knownSizes.size) return;
        const sparseRows = this.knownSizes.size < this.length ? new Set<number>() : undefined;

        for (const [index, entry] of this.knownSizes) {
            sparseRows?.add(this.getRowIndex(index));
            if (entry.measured) {
                this.measuredCount++;
                this.positiveMeasuredCount += Number(entry.size > 0);
                this.measuredSizeTotal += entry.size;
            }
        }
        const rows: LayoutStoreSizeEntry[] = [];
        if (sparseRows) {
            for (const row of sparseRows) this.syncRowHeight(row, rows);
        } else {
            for (let row = 0; row < this.rowLayout.length; row++) this.syncRowHeight(row, rows);
        }
        this.rowLayout.replaceKnownSizeEntries(rows);
    }

    private syncRowHeight(rowIndex: number, rows?: LayoutStoreSizeEntry[]) {
        const start = this.getRowStartIndex(rowIndex);
        const end = this.getRowEndIndex(rowIndex);
        let knownCount = 0;
        let measuredCount = 0;
        let maxKnownSize = 0;

        for (let index = start; index <= end; index++) {
            const entry = this.knownSizes.get(index);
            if (entry) {
                knownCount++;
                if (entry.measured) measuredCount++;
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
