import type { LayoutIndexRange, LayoutStoreSizeEntry, MutableLayoutStore } from "@/core/LayoutStore";

const PIECE_UNKNOWN = 0;
const PIECE_KNOWN = 1;
const SIZE_CACHED = 1;
const SIZE_MEASURED = 2;
const KNOWN_BLOCK_CAPACITY = 128;

type SizeKind = typeof SIZE_CACHED | typeof SIZE_MEASURED;

interface UnknownPiece {
    count: number;
    type: typeof PIECE_UNKNOWN;
}

interface KnownPiece {
    count: number;
    kinds: Uint8Array;
    knownSizeTotal: number;
    measuredCount: number;
    positiveMeasuredCount: number;
    measuredSizeTotal: number;
    sizes: Float64Array;
    type: typeof PIECE_KNOWN;
}

type SequencePiece = KnownPiece | UnknownPiece;

interface SequenceNode {
    knownCount: number;
    knownSizeTotal: number;
    left?: SequenceNode;
    logicalCount: number;
    measuredCount: number;
    positiveMeasuredCount: number;
    measuredSizeTotal: number;
    piece: SequencePiece;
    priority: number;
    right?: SequenceNode;
}

export type PrefixLayoutStoreSizeEntry = LayoutStoreSizeEntry;

export interface PrefixLayoutStoreDebugStats {
    allocatedKnownSlots: number;
    knownBlockCount: number;
    knownCount: number;
    nodeCount: number;
    unknownRunCount: number;
}

let nextNodeId = 1;

export class SparseSequenceLayoutStore implements MutableLayoutStore {
    private estimatedSize: number;
    protected root?: SequenceNode;
    offsetVersion = 0;

    constructor(length: number, estimatedSize: number) {
        normalizeLength(length);
        this.estimatedSize = normalizeSize(estimatedSize);
        this.root = createUnknownNode(length);
    }

    get length() {
        return getLogicalCount(this.root);
    }

    findIndexAtOffset(offset: number) {
        if (Number.isNaN(offset)) return;
        const estimate = this.estimatedSize;
        let node = this.root;
        let logicalIndex = 0;
        let prefixSize = 0;
        while (node) {
            const { left, piece } = node;
            const leftEnd = prefixSize + getEffectiveSize(left, estimate);
            if (!isLessThanOrEqualOffset(leftEnd, offset)) {
                if (!left) return logicalIndex;
                node = left;
            } else {
                logicalIndex += getLogicalCount(left);
                prefixSize = leftEnd + getPieceEffectiveSize(piece, estimate);
                if (!isLessThanOrEqualOffset(prefixSize, offset)) {
                    return logicalIndex + findIndexInPiece(piece, leftEnd, offset, estimate);
                }
                logicalIndex += piece.count;
                node = node.right;
            }
        }
    }

    findIndexRangeAtOffsets(startOffset: number, endOffset: number): LayoutIndexRange | undefined {
        let range: LayoutIndexRange | undefined;
        if (this.length > 0) {
            const start = this.findIndexAtOffset(startOffset) ?? this.length - 1;
            const end = this.findIndexAtOffset(endOffset) ?? this.length - 1;
            range = { end: Math.max(start, end), start };
        }
        return range;
    }

    everyKnownIndex(matches: (index: number) => boolean) {
        const check = (node: SequenceNode | undefined, start: number): boolean => {
            if (!node?.knownCount) return true;
            if (!check(node.left, start)) return false;
            const first = start + getLogicalCount(node.left);
            const end = first + node.piece.count;
            if (node.piece.type === PIECE_KNOWN) {
                for (let i = first; i < end; i++) if (!matches(i)) return false;
            }
            return check(node.right, end);
        };
        return check(this.root, 0);
    }

    findFirstUnmeasuredIndex(fromIndex = 0): number | undefined {
        return findFirstUnresolvedIndex(this.root, 0, fromIndex, true);
    }

    findFirstUnknownIndex(fromIndex = 0): number | undefined {
        return findFirstUnresolvedIndex(this.root, 0, fromIndex, false);
    }

    clearKnownSizes() {
        this.offsetVersion++;
        this.root = createUnknownNode(this.length);
    }

    clearKnownSize(index: number) {
        this.assertIndex(index);
        const size = readKnownSize(this.root!, index);
        if (size === undefined) return false;
        const didChange = size !== this.estimatedSize;
        this.root = replaceRange(this.root, index, 1, createUnknownNode(1));
        if (didChange) this.offsetVersion++;
        return didChange;
    }

    setEstimatedSize(estimatedSize: number) {
        const size = normalizeSize(estimatedSize);
        if (size !== this.estimatedSize) this.offsetVersion++;
        this.estimatedSize = size;
    }

    getEstimatedSize() {
        return this.estimatedSize;
    }

    getMeasuredAverageSize() {
        const measuredCount = this.getMeasuredCount();
        return measuredCount > 0 ? this.root!.measuredSizeTotal / measuredCount : undefined;
    }

    getPositiveMeasuredAverageSize() {
        const count = this.root?.positiveMeasuredCount ?? 0;
        return count > 0 ? this.root!.measuredSizeTotal / count : undefined;
    }

    getMeasuredCount() {
        return this.root?.measuredCount ?? 0;
    }

    hasIndex(index: number | undefined): index is number {
        return index !== undefined && Number.isInteger(index) && index >= 0 && index < this.length;
    }

    getOffset(index: number) {
        this.assertIndex(index);
        let node = this.root!;
        let offset = 0;
        while (true) {
            const left = node.left;
            if (left) {
                if (index < left.logicalCount) {
                    node = left;
                    continue;
                }
                offset += getEffectiveSize(left, this.estimatedSize);
                index -= left.logicalCount;
            }
            const piece = node.piece;
            if (index < piece.count) return offset + getPiecePrefixSize(piece, index, this.estimatedSize);
            offset += getPieceEffectiveSize(piece, this.estimatedSize);
            index -= piece.count;
            node = node.right!;
        }
    }

    getSize(index: number) {
        this.assertIndex(index);
        return readKnownSize(this.root!, index) ?? this.estimatedSize;
    }

    getTotalSize() {
        return getEffectiveSize(this.root, this.estimatedSize);
    }

    forEachLayout(
        startIndex: number,
        endIndex: number,
        callback: (index: number, offset: number, size: number) => void,
        maxOffset?: number,
    ) {
        const start = Math.max(0, Math.trunc(startIndex));
        const end = Math.min(this.length - 1, Math.trunc(endIndex));
        let after = Infinity;
        if (start <= end) {
            const visit = (node: SequenceNode | undefined, baseIndex: number, base: number): boolean => {
                if (!node) return false;
                const pieceStart = baseIndex + getLogicalCount(node.left);
                const pieceEnd = pieceStart + node.piece.count;
                if (start < pieceStart && visit(node.left, baseIndex, base)) return true;
                const first = Math.max(start, pieceStart);
                const last = Math.min(end, pieceEnd - 1);
                // Match getOffset's grouping exactly at fractional viewport boundaries.
                const pieceOffset = base + getEffectiveSize(node.left, this.estimatedSize);
                let prefix = first > last ? 0 : getPiecePrefixSize(node.piece, first - pieceStart, this.estimatedSize);
                for (let index = first; index <= last; index++) {
                    const offset = pieceOffset + prefix;
                    if (maxOffset !== undefined && offset > maxOffset) {
                        after = offset;
                        return true;
                    }
                    const size =
                        node.piece.type === PIECE_KNOWN ? node.piece.sizes[index - pieceStart]! : this.estimatedSize;
                    callback(index, offset, size);
                    prefix =
                        node.piece.type === PIECE_UNKNOWN
                            ? (index - pieceStart + 1) * this.estimatedSize
                            : prefix + size;
                }
                return (
                    end >= pieceEnd &&
                    visit(node.right, pieceEnd, pieceOffset + getPieceEffectiveSize(node.piece, this.estimatedSize))
                );
            };
            visit(this.root, 0, 0);
        }
        return after;
    }

    replaceKnownSizeEntries(entries: PrefixLayoutStoreSizeEntry[], estimatedSize = this.estimatedSize) {
        const normalizedEstimate = normalizeSize(estimatedSize);
        let ordered = true;
        for (let i = 0; i < entries.length; i++) {
            const entry = entries[i]!;
            this.assertIndex(entry.index);
            normalizeSize(entry.size);
            if (i && entries[i - 1]!.index >= entry.index) ordered = false;
        }

        // Already ordered measurements can go straight into packed runs.
        if (!ordered) {
            const byIndex = new Map<number, LayoutStoreSizeEntry>();
            for (const entry of entries) {
                if (entry.type === "measured" || byIndex.get(entry.index)?.type !== "measured") {
                    byIndex.set(entry.index, entry);
                }
            }
            entries = Array.from(byIndex.values()).sort((a, b) => a.index - b.index);
        }

        let root: SequenceNode | undefined;
        let cursor = 0;
        for (let i = 0; i < entries.length; ) {
            const start = entries[i]!.index;
            if (start > cursor) root = mergeTreesRaw(root, createUnknownNode(start - cursor));
            let count = 1;
            while (count < KNOWN_BLOCK_CAPACITY && entries[i + count]?.index === start + count) count++;
            const sizes = new Float64Array(count);
            const kinds = new Uint8Array(count);
            for (let j = 0; j < count; j++) {
                const entry = entries[i++]!;
                sizes[j] = entry.size;
                kinds[j] = entry.type === "measured" ? SIZE_MEASURED : SIZE_CACHED;
            }
            root = mergeTreesRaw(root, createNode(createKnownPiece(sizes, kinds, count)));
            cursor = start + count;
        }
        if (cursor < this.length) root = mergeTreesRaw(root, createUnknownNode(this.length - cursor));
        this.estimatedSize = normalizedEstimate;
        this.root = root;
        this.offsetVersion++;
    }

    invalidateRange(index: number, count: number) {
        assertMutationRange(this.length, index, count, "invalidateRange");
        if (count > 0) {
            this.root = replaceRange(this.root, index, count, createUnknownNode(count));
            this.offsetVersion++;
        }
    }

    move(from: number, to: number, count: number) {
        assertMoveRange(this.length, from, to, count);
        if (count > 0 && from !== to) {
            const [before, fromIndex] = splitTree(this.root, from);
            const [moved, after] = splitTree(fromIndex, count);
            const withoutMoved = joinTrees(before, after);
            const [atDestination, afterDestination] = splitTree(withoutMoved, to);
            this.root = joinTrees(joinTrees(atDestination, moved), afterDestination);
            this.offsetVersion++;
        }
    }

    resize(length: number) {
        const normalizedLength = normalizeLength(length);
        if (normalizedLength > this.length) {
            this.splice(this.length, 0, normalizedLength - this.length);
        } else if (normalizedLength < this.length) {
            this.splice(normalizedLength, this.length - normalizedLength, 0);
        }
    }

    splice(index: number, deleteCount: number, insertCount: number) {
        assertMutationRange(this.length, index, deleteCount, "splice");
        normalizeLength(insertCount);
        if (deleteCount > 0 || insertCount > 0) {
            this.root = replaceRange(this.root, index, deleteCount, createUnknownNode(insertCount));
            this.offsetVersion++;
        }
    }

    setCachedSize(index: number, size: number) {
        return this.setKnownSize(index, size, SIZE_CACHED);
    }

    setMeasuredSize(index: number, size: number) {
        return this.setKnownSize(index, size, SIZE_MEASURED);
    }

    private setKnownSize(index: number, size: number, kind: SizeKind) {
        this.assertIndex(index);
        const normalizedSize = normalizeSize(size);
        const path: SequenceNode[] = [];
        const { piece, offset } = findPieceAtIndex(this.root, index, path);
        const previous = piece.type === PIECE_KNOWN ? piece.sizes[offset]! : this.estimatedSize;
        const changed = previous !== normalizedSize;
        if (piece.type === PIECE_KNOWN) {
            if (!changed && piece.kinds[offset] === kind) return false;
            const wasMeasured = piece.kinds[offset] === SIZE_MEASURED;
            const prior = wasMeasured ? previous : 0;
            const measured = kind === SIZE_MEASURED ? normalizedSize : 0;
            piece.sizes[offset] = normalizedSize;
            piece.kinds[offset] = kind;
            piece.knownSizeTotal += normalizedSize - previous;
            piece.measuredCount += Number(kind === SIZE_MEASURED) - Number(wasMeasured);
            piece.measuredSizeTotal += measured - prior;
            piece.positiveMeasuredCount += Number(measured > 0) - Number(prior > 0);
            updatePath(path);
        } else if (
            piece.count > 1 &&
            ((offset === 0 && index > 0 && extendBlock(this.root, index - 1, normalizedSize, kind, false)) ||
                (offset === piece.count - 1 &&
                    index + 1 < this.length &&
                    extendBlock(this.root, index + 1, normalizedSize, kind, true)))
        ) {
            piece.count--;
            updatePath(path);
        } else {
            const sizes = new Float64Array(1);
            const kinds = new Uint8Array(1);
            sizes[0] = normalizedSize;
            kinds[0] = kind;
            this.root = replaceRange(this.root, index, 1, createNode(createKnownPiece(sizes, kinds, 1)));
        }
        if (changed) this.offsetVersion++;
        return changed;
    }

    private assertIndex(index: number) {
        if (!this.hasIndex(index)) {
            throw new RangeError(`PrefixLayoutStore index ${index} is out of bounds for length ${this.length}`);
        }
    }
}

// Extend either edge of a packed block without splitting the adjacent unknown run.
function extendBlock(root: SequenceNode | undefined, index: number, size: number, kind: SizeKind, prepend: boolean) {
    const path: SequenceNode[] = [];
    const { piece } = findPieceAtIndex(root, index, path);
    if (piece.type !== PIECE_KNOWN || piece.count === KNOWN_BLOCK_CAPACITY) return false;
    ensureKnownPieceCapacity(piece, piece.count + 1);
    if (prepend) {
        piece.sizes.copyWithin(1, 0, piece.count);
        piece.kinds.copyWithin(1, 0, piece.count);
    }
    const at = prepend ? 0 : piece.count;
    piece.sizes[at] = size;
    piece.kinds[at] = kind;
    piece.count++;
    piece.knownSizeTotal += size;
    if (kind === SIZE_MEASURED) {
        piece.measuredCount++;
        piece.positiveMeasuredCount += Number(size > 0);
        piece.measuredSizeTotal += size;
    }
    updatePath(path);
    return true;
}

// Keep the existing internal name as the compatibility seam while the implementation is a
// packed implicit sparse sequence tree rather than an absolute-index prefix tree.
export { SparseSequenceLayoutStore as PrefixLayoutStore };

export class DebugPrefixLayoutStore extends SparseSequenceLayoutStore {
    getDebugStats(): PrefixLayoutStoreDebugStats {
        const stats: PrefixLayoutStoreDebugStats = {
            allocatedKnownSlots: 0,
            knownBlockCount: 0,
            knownCount: this.root?.knownCount ?? 0,
            nodeCount: 0,
            unknownRunCount: 0,
        };
        visitNodes(this.root, (node) => {
            stats.nodeCount++;
            if (node.piece.type === PIECE_KNOWN) {
                stats.knownBlockCount++;
                stats.allocatedKnownSlots += node.piece.sizes.length;
            } else {
                stats.unknownRunCount++;
            }
        });
        return stats;
    }
}

function findFirstUnresolvedIndex(
    node: SequenceNode | undefined,
    index: number,
    fromIndex: number,
    includeCached: boolean,
): number | undefined {
    if (
        !node ||
        index + node.logicalCount <= fromIndex ||
        (includeCached ? node.measuredCount : node.knownCount) === node.logicalCount
    ) {
        return undefined;
    }
    const left = findFirstUnresolvedIndex(node.left, index, fromIndex, includeCached);
    if (left !== undefined) return left;
    index += getLogicalCount(node.left);
    const piece = node.piece;
    if (index + piece.count > fromIndex) {
        if (piece.type === PIECE_UNKNOWN) return Math.max(index, fromIndex);
        if (includeCached && piece.measuredCount < piece.count) {
            for (let offset = Math.max(0, fromIndex - index); offset < piece.count; offset++) {
                if (piece.kinds[offset] !== SIZE_MEASURED) return index + offset;
            }
        }
    }
    return findFirstUnresolvedIndex(node.right, index + piece.count, fromIndex, includeCached);
}

function createUnknownNode(count: number) {
    return count > 0 ? createNode({ count, type: PIECE_UNKNOWN }) : undefined;
}

const empty = {
    knownCount: 0,
    knownSizeTotal: 0,
    logicalCount: 0,
    measuredCount: 0,
    measuredSizeTotal: 0,
    positiveMeasuredCount: 0,
};

function createNode(piece: SequencePiece): SequenceNode {
    return updateNode({ ...empty, left: undefined, piece, priority: getNodePriority(nextNodeId++), right: undefined });
}

function updateNode(node: SequenceNode) {
    const { left = empty, piece, right = empty } = node;
    const known = piece.type === PIECE_KNOWN ? piece : empty;
    node.logicalCount = left.logicalCount + piece.count + right.logicalCount;
    node.knownCount = left.knownCount + (piece.type === PIECE_KNOWN ? piece.count : 0) + right.knownCount;
    node.knownSizeTotal = left.knownSizeTotal + known.knownSizeTotal + right.knownSizeTotal;
    node.measuredCount = left.measuredCount + known.measuredCount + right.measuredCount;
    node.positiveMeasuredCount = left.positiveMeasuredCount + known.positiveMeasuredCount + right.positiveMeasuredCount;
    node.measuredSizeTotal = left.measuredSizeTotal + known.measuredSizeTotal + right.measuredSizeTotal;
    return node;
}

function getLogicalCount(node: SequenceNode | undefined) {
    return node ? node.logicalCount : 0;
}

function getEffectiveSize(node: SequenceNode | undefined, estimatedSize: number) {
    return node ? node.knownSizeTotal + (node.logicalCount - node.knownCount) * estimatedSize : 0;
}

function getPieceEffectiveSize(piece: SequencePiece, estimatedSize: number) {
    return piece.type === PIECE_KNOWN ? piece.knownSizeTotal : piece.count * estimatedSize;
}

function getPiecePrefixSize(piece: SequencePiece, count: number, estimatedSize: number) {
    if (piece.type === PIECE_UNKNOWN) return count * estimatedSize;
    let size = 0;
    const sizes = piece.sizes;
    for (let i = 0; i < count; i++) size += sizes[i]!;
    return size;
}

function readKnownSize(node: SequenceNode, index: number) {
    const { piece, offset } = findPieceAtIndex(node, index);
    return piece.type === PIECE_KNOWN ? piece.sizes[offset] : undefined;
}

function findPieceAtIndex(root: SequenceNode | undefined, index: number, path?: SequenceNode[]) {
    // All callers have already checked the logical index.
    let node = root!;
    while (true) {
        if (path) path.push(node);
        const left = getLogicalCount(node.left);
        if (index < left) {
            node = node.left!;
        } else if (index < left + node.piece.count) {
            return { offset: index - left, piece: node.piece };
        } else {
            index -= left + node.piece.count;
            node = node.right!;
        }
    }
}

function updatePath(path: SequenceNode[]) {
    for (let index = path.length - 1; index >= 0; index--) {
        updateNode(path[index]!);
    }
}

function ensureKnownPieceCapacity(piece: KnownPiece, count: number) {
    if (piece.sizes.length < count) {
        const sizes = new Float64Array(KNOWN_BLOCK_CAPACITY);
        const kinds = new Uint8Array(KNOWN_BLOCK_CAPACITY);
        sizes.set(piece.sizes.subarray(0, piece.count));
        kinds.set(piece.kinds.subarray(0, piece.count));
        piece.sizes = sizes;
        piece.kinds = kinds;
    }
}

function findIndexInPiece(piece: SequencePiece, prefixSize: number, offset: number, estimatedSize: number) {
    let index = 0;
    if (piece.type === PIECE_KNOWN) {
        // Accumulate inside the piece, as getOffset does. Adding small sizes to a distant
        // absolute offset one at a time can make a row miss its own boundary.
        const { sizes, count } = piece;
        let end = 0;
        for (; index + 3 < count; index += 4) {
            const next = end + sizes[index]! + sizes[index + 1]! + sizes[index + 2]! + sizes[index + 3]!;
            if (prefixSize + next > offset) break;
            end = next;
        }
        for (; index < count; index++) {
            end += sizes[index]!;
            if (!isLessThanOrEqualOffset(prefixSize + end, offset)) return index;
        }
        return count - 1;
    } else if (estimatedSize > 0) {
        index = Math.max(0, Math.min(piece.count - 1, Math.floor((offset - prefixSize) / estimatedSize)));
        while (index < piece.count - 1 && isLessThanOrEqualOffset(prefixSize + (index + 1) * estimatedSize, offset)) {
            index++;
        }
        while (index > 0 && !isLessThanOrEqualOffset(prefixSize + index * estimatedSize, offset)) {
            index--;
        }
    }
    return index;
}

function replaceRange(
    root: SequenceNode | undefined,
    index: number,
    count: number,
    replacement: SequenceNode | undefined,
) {
    const [before, fromIndex] = splitTree(root, index);
    const [, after] = splitTree(fromIndex, count);
    return joinTrees(joinTrees(before, replacement), after);
}

function splitTree(
    root: SequenceNode | undefined,
    leftLogicalCount: number,
): [SequenceNode | undefined, SequenceNode | undefined] {
    if (!root || leftLogicalCount === 0) return [undefined, root];
    if (leftLogicalCount === root.logicalCount) return [root, undefined];

    const leftCount = getLogicalCount(root.left);
    if (leftLogicalCount < leftCount) {
        const [before, after] = splitTree(root.left, leftLogicalCount);
        root.left = after;
        return [before, updateNode(root)];
    }
    if (leftLogicalCount > leftCount + root.piece.count) {
        const [before, after] = splitTree(root.right, leftLogicalCount - leftCount - root.piece.count);
        root.right = before;
        return [updateNode(root), after];
    }
    if (leftLogicalCount === leftCount) {
        const before = root.left;
        root.left = undefined;
        return [before, updateNode(root)];
    }
    if (leftLogicalCount === leftCount + root.piece.count) {
        const after = root.right;
        root.right = undefined;
        return [updateNode(root), after];
    }

    const pieceOffset = leftLogicalCount - leftCount;
    const [leftPiece, rightPiece] = splitPiece(root.piece, pieceOffset);
    return [joinTrees(root.left, createNode(leftPiece)), joinTrees(createNode(rightPiece), root.right)];
}

function splitPiece(piece: SequencePiece, count: number): [SequencePiece, SequencePiece] {
    return piece.type === PIECE_UNKNOWN
        ? [
              { count, type: PIECE_UNKNOWN },
              { count: piece.count - count, type: PIECE_UNKNOWN },
          ]
        : [
              createKnownPiece(piece.sizes.slice(0, count), piece.kinds.slice(0, count), count),
              createKnownPiece(
                  piece.sizes.slice(count, piece.count),
                  piece.kinds.slice(count, piece.count),
                  piece.count - count,
              ),
          ];
}

function joinTrees(left: SequenceNode | undefined, right: SequenceNode | undefined): SequenceNode | undefined {
    if (!left) {
        return right;
    }
    if (!right) {
        return left;
    }

    let first = right;
    while (first.left) first = first.left;
    if (mergeIntoLast(left, first.piece)) right = removeFirst(right);
    return mergeTreesRaw(left, right);
}

function removeFirst(node: SequenceNode): SequenceNode | undefined {
    if (!node.left) return node.right;
    node.left = removeFirst(node.left);
    return updateNode(node);
}

// Only the two boundary pieces can newly fit together. Leave both trees intact on a miss.
function mergeIntoLast(node: SequenceNode, right: SequencePiece): boolean {
    const left = node.piece;
    if (node.right) {
        if (!mergeIntoLast(node.right, right)) return false;
    } else if (left.type === PIECE_UNKNOWN && right.type === PIECE_UNKNOWN) {
        left.count += right.count;
    } else if (
        left.type === PIECE_KNOWN &&
        right.type === PIECE_KNOWN &&
        left.count + right.count <= KNOWN_BLOCK_CAPACITY
    ) {
        ensureKnownPieceCapacity(left, left.count + right.count);
        left.sizes.set(right.sizes.subarray(0, right.count), left.count);
        left.kinds.set(right.kinds.subarray(0, right.count), left.count);
        left.count += right.count;
        left.knownSizeTotal += right.knownSizeTotal;
        left.measuredCount += right.measuredCount;
        left.measuredSizeTotal += right.measuredSizeTotal;
        left.positiveMeasuredCount += right.positiveMeasuredCount;
    } else {
        return false;
    }
    updateNode(node);
    return true;
}

function createKnownPiece(sizes: Float64Array, kinds: Uint8Array, count: number): KnownPiece {
    let knownSizeTotal = 0;
    let measuredCount = 0;
    let positiveMeasuredCount = 0;
    let measuredSizeTotal = 0;
    for (let index = 0; index < count; index++) {
        const size = sizes[index]!;
        knownSizeTotal += size;
        if (kinds[index] === SIZE_MEASURED) {
            measuredCount++;
            positiveMeasuredCount += Number(size > 0);
            measuredSizeTotal += size;
        }
    }
    return {
        count,
        kinds,
        knownSizeTotal,
        measuredCount,
        measuredSizeTotal,
        positiveMeasuredCount,
        sizes,
        type: PIECE_KNOWN,
    };
}

function mergeTreesRaw(left: SequenceNode | undefined, right: SequenceNode | undefined): SequenceNode | undefined {
    if (!left || !right) return left ?? right;
    if (left.priority < right.priority) {
        left.right = mergeTreesRaw(left.right, right);
        return updateNode(left);
    }
    right.left = mergeTreesRaw(left, right.left);
    return updateNode(right);
}

function visitNodes(node: SequenceNode | undefined, visit: (current: SequenceNode) => void) {
    if (node) {
        visitNodes(node.left, visit);
        visit(node);
        visitNodes(node.right, visit);
    }
}

function getNodePriority(id: number) {
    let value = (id + 0x9e3779b9) >>> 0;
    value = Math.imul(value ^ (value >>> 16), 0x85ebca6b) >>> 0;
    value = Math.imul(value ^ (value >>> 13), 0xc2b2ae35) >>> 0;
    return (value ^ (value >>> 16)) >>> 0;
}

function assertMoveRange(length: number, from: number, to: number, count: number) {
    assertMutationRange(length, from, count, "move");
    if (!Number.isInteger(to) || to < 0 || to > length - count) {
        throw new RangeError(
            `PrefixLayoutStore move destination ${to} is invalid for length ${length} and count ${count}`,
        );
    }
}

function assertMutationRange(length: number, index: number, count: number, operation: string) {
    if (!Number.isInteger(index) || !Number.isInteger(count) || index < 0 || count < 0 || index + count > length) {
        throw new RangeError(`PrefixLayoutStore ${operation} range ${index}:${count} is invalid for length ${length}`);
    }
}

function normalizeLength(length: number) {
    if (!Number.isInteger(length) || length < 0) {
        throw new RangeError(`PrefixLayoutStore length must be a non-negative integer. Received ${length}`);
    }
    return length;
}

function normalizeSize(size: number) {
    if (!Number.isFinite(size) || size < 0) {
        throw new RangeError(`Layout size must be a finite non-negative number. Received ${size}`);
    }
    return size;
}

function isLessThanOrEqualOffset(prefixSize: number, offset: number) {
    return (
        prefixSize <= offset ||
        (Number.isFinite(prefixSize) &&
            Number.isFinite(offset) &&
            Math.abs(prefixSize - offset) <= Number.EPSILON * Math.max(1, Math.abs(prefixSize), Math.abs(offset)) * 16)
    );
}
