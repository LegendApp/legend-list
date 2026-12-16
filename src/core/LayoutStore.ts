import type { PrefixLayoutStore } from "@/core/PrefixLayoutStore";
import type { RowLayoutStore } from "@/core/RowLayoutStore";

export type ActiveLayoutStore = PrefixLayoutStore | RowLayoutStore;

export interface RowSpanCacheInput {
    data: unknown;
    dataKey: unknown;
    dataVersion: unknown;
    extraData: unknown;
    numColumns: number;
    overrideItemLayout: unknown;
}

// Only the list's active store needs publication and estimation state. The
// row-height tree inside a grid stays a standalone sequence.
export type ListLayout = ActiveLayoutStore & {
    containerVersion?: number;
    didFlushInitialEstimate: boolean;
    pendingEstimateMeasurements: number;
    positionListenerOffsets?: Map<string, number>;
    propEstimatedSize: number;
    spanInputs?: RowSpanCacheInput;
    snap?: {
        indices: number[];
        version: number;
        contentSize?: number;
        scrollLength: number;
        rtlMode?: string;
    };
};

export function createListLayout(store: ActiveLayoutStore, propEstimatedSize = store.getEstimatedSize()): ListLayout {
    return Object.assign(store, { didFlushInitialEstimate: false, pendingEstimateMeasurements: 0, propEstimatedSize });
}

export function sameSpanInputs(prev: RowSpanCacheInput | undefined, next: RowSpanCacheInput) {
    return (
        !!prev &&
        prev.data === next.data &&
        Object.is(prev.dataKey, next.dataKey) &&
        Object.is(prev.dataVersion, next.dataVersion) &&
        Object.is(prev.extraData, next.extraData) &&
        prev.numColumns === next.numColumns &&
        prev.overrideItemLayout === next.overrideItemLayout
    );
}

export interface LayoutIndexRange {
    end: number;
    start: number;
}

export interface LayoutStoreSizeEntry {
    index: number;
    size: number;
    type: "cached" | "measured";
}

export interface LayoutStore {
    readonly length: number;
    findIndexRangeAtOffsets(startOffset: number, endOffset: number): LayoutIndexRange | undefined;
    // Returns the first offset beyond maxOffset, or Infinity if the range was exhausted.
    forEachLayout(
        startIndex: number,
        endIndex: number,
        callback: (index: number, offset: number, size: number) => void,
        maxOffset?: number,
    ): number;
    getColumn?(index: number): number;
    getSpan?(index: number): number;
    getOffset(index: number): number;
    getSize(index: number): number;
    getTotalSize(): number;
    hasIndex(index: number | undefined): index is number;
}

export interface MutableLayoutStore extends LayoutStore {
    invalidateRange(index: number, count: number): void;
    move(from: number, to: number, count: number): void;
    splice(index: number, deleteCount: number, insertCount: number): void;
}

export function transformMoveIndex(index: number, from: number, to: number, count: number) {
    if (index >= from && index < from + count) return to + index - from;
    const afterRemoval = index >= from + count ? index - count : index;
    return afterRemoval >= to ? afterRemoval + count : afterRemoval;
}

export function assertMoveRange(length: number, from: number, to: number, count: number) {
    assertMutationRange(length, from, count, "move");
    if (!Number.isInteger(to) || to < 0 || to > length - count) {
        throw new RangeError(`LayoutStore move destination ${to} is invalid for length ${length} and count ${count}`);
    }
}

export function assertMutationRange(length: number, index: number, count: number, operation: string) {
    if (!Number.isInteger(index) || !Number.isInteger(count) || index < 0 || count < 0 || index + count > length) {
        throw new RangeError(`LayoutStore ${operation} range ${index}:${count} is invalid for length ${length}`);
    }
}

export function normalizeLength(length: number) {
    if (!Number.isInteger(length) || length < 0) {
        throw new RangeError(`LayoutStore length must be a non-negative integer. Received ${length}`);
    }
    return length;
}

export function normalizeSize(size: number) {
    if (!Number.isFinite(size) || size < 0) {
        throw new RangeError(`Layout size must be a finite non-negative number. Received ${size}`);
    }
    return size;
}
