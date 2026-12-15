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
