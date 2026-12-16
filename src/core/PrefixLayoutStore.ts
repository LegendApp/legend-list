import {
    assertMoveRange,
    assertMutationRange,
    type LayoutStoreSizeEntry,
    type MutableLayoutStore,
    normalizeLength,
    normalizeSize,
} from "@/core/LayoutStore";
import { isMeasured, Samples, sampleSize } from "@/core/Samples";

const CAPACITY = 128;
type Tree = Run | undefined;

// Each run is either an arbitrary number of estimates or a small packed block.
// Subtree totals exclude gaps so changing the estimate is O(1).
let seed = 1;
class Run extends Samples {
    left?: Run;
    right?: Run;
    priority: number;
    length: number;
    gaps: number;
    local = new Samples();

    constructor(
        public n: number,
        public cells?: Float64Array,
    ) {
        super();
        // Deterministic independent priorities for the implicit treap.
        seed ^= seed << 13;
        seed ^= seed >>> 17;
        seed ^= seed << 5;
        this.priority = seed;
        this.length = n;
        this.gaps = cells ? 0 : n;
        if (cells) {
            for (let i = 0; i < n; i++) this.local.add(cells[i], 1);
            this.refresh();
        }
    }

    refresh() {
        const { left = empty, right = empty, local } = this;
        this.length = left.length + this.n + right.length;
        this.gaps = left.gaps + (this.cells ? 0 : this.n) + right.gaps;
        this.total = left.total + local.total + right.total;
        this.sum = left.sum + local.sum + right.sum;
        this.count = left.count + local.count + right.count;
        this.positive = left.positive + local.positive + right.positive;
        return this;
    }

    prefix(end: number, estimate: number) {
        if (!this.cells) return end * estimate;
        if (end === this.n) return this.local.total;
        let y = 0;
        for (let i = 0; i < end; i++) y += Math.abs(this.cells[i]);
        return y;
    }

    grow(size: number) {
        const cells = this.cells!;
        if (size > cells.length) {
            this.cells = new Float64Array(Math.min(CAPACITY, Math.max(size, cells.length * 2)));
            this.cells.set(cells);
        }
        return this.cells!;
    }
}

const empty = new Run(0);
function gap(n: number) {
    return n ? new Run(n) : undefined;
}
function extent(run: Tree, estimate: number) {
    return run ? run.total + run.gaps * estimate : 0;
}
function merge(a: Tree, b: Tree): Tree {
    if (!a || !b) return a ?? b;
    if (a.priority < b.priority) {
        a.right = merge(a.right, b);
        return a.refresh();
    }
    b.left = merge(a, b.left);
    return b.refresh();
}

// A split through a block copies at most CAPACITY cells. Rejoin newly
// prioritized fragments through merge so all ancestors retain heap order.
function split(root: Tree, index: number): [Tree, Tree] {
    if (!root || !index) return [undefined, root];
    if (index === root.length) return [root, undefined];
    const at = index - (root.left?.length ?? 0);
    if (at <= 0) {
        const [a, b] = split(root.left, index);
        root.left = undefined;
        return [a, merge(b, root.refresh())];
    }
    if (at >= root.n) {
        const [a, b] = split(root.right, at - root.n);
        root.right = undefined;
        return [merge(root.refresh(), a), b];
    }
    const tail = new Run(root.n - at, root.cells?.slice(at, root.n));
    const head = new Run(at, root.cells?.slice(0, at));
    return [merge(root.left, head), merge(tail, root.right)];
}

function join(a: Tree, b: Tree): Tree {
    if (!a || !b) return a ?? b;
    let left = a;
    let right = b;
    while (left.right) left = left.right;
    while (right.left) right = right.left;
    const n = left.n + right.n;
    if (left.cells ? !right.cells || n > CAPACITY : !!right.cells) return merge(a, b);
    const [before] = split(a, a.length - left.n);
    const [, after] = split(b, right.n);
    if (left.cells) left.grow(n).set(right.cells!.subarray(0, right.n), left.n);
    return merge(merge(before, new Run(n, left.cells)), after);
}

function replace(root: Tree, index: number, count: number, withRun?: Run) {
    const [before, rest] = split(root, index);
    const [, after] = split(rest, count);
    return join(join(before, withRun), after);
}

function nextMissing(run: Tree, start: number, from: number, includeCached: boolean): number | undefined {
    if (!run || start + run.length <= from || (includeCached ? run.count === run.length : !run.gaps)) return;
    const left = nextMissing(run.left, start, from, includeCached);
    if (left !== undefined) return left;
    const first = start + (run.left?.length ?? 0);
    if (first + run.n > from) {
        if (!run.cells) return Math.max(first, from);
        if (includeCached && run.local.count < run.n) {
            for (let i = Math.max(0, from - first); i < run.n; i++) if (!isMeasured(run.cells[i])) return first + i;
        }
    }
    return nextMissing(run.right, first + run.n, from, includeCached);
}

function locate(run: Run, index: number, path?: Run[]): [Run, number] {
    for (;;) {
        path?.push(run);
        const local = index - (run.left?.length ?? 0);
        if (local < 0) run = run.left!;
        else if (local < run.n) return [run, local];
        else {
            index = local - run.n;
            run = run.right!;
        }
    }
}

function update(path: Run[]) {
    for (let i = path.length - 1; i >= 0; i--) path[i].refresh();
}

function extend(root: Run, index: number, value: number, prepend: boolean) {
    const path: Run[] = [];
    const [run] = locate(root, index, path);
    if (!run.cells || run.n === CAPACITY) return false;
    const cells = run.grow(run.n + 1);
    if (prepend) cells.copyWithin(1, 0, run.n);
    cells[prepend ? 0 : run.n] = value;
    run.n++;
    run.local.add(value, 1);
    update(path);
    return true;
}

export class PrefixLayoutStore implements MutableLayoutStore {
    protected root: Tree;
    offsetVersion = 0;

    constructor(
        length: number,
        private estimatedSize: number,
    ) {
        this.root = gap(normalizeLength(length));
        normalizeSize(estimatedSize);
    }

    get length() {
        return this.root?.length ?? 0;
    }
    getTotalSize() {
        return extent(this.root, this.estimatedSize);
    }
    getEstimatedSize() {
        return this.estimatedSize;
    }
    getMeasuredCount() {
        return this.root?.count ?? 0;
    }
    getMeasuredAverageSize() {
        return this.root?.count ? this.root.sum / this.root.count : undefined;
    }
    getPositiveMeasuredAverageSize() {
        return this.root?.positive ? this.root.sum / this.root.positive : undefined;
    }

    hasIndex(index: number | undefined): index is number {
        return index !== undefined && Number.isInteger(index) && index >= 0 && index < this.length;
    }
    private assertIndex(index: number) {
        if (!this.hasIndex(index))
            throw new RangeError(`PrefixLayoutStore index ${index} is out of bounds for length ${this.length}`);
    }

    findFirstUnmeasuredIndex(from = 0) {
        return nextMissing(this.root, 0, from, true);
    }
    findFirstUnknownIndex(from = 0) {
        return nextMissing(this.root, 0, from, false);
    }
    everyKnownIndex(matches: (index: number) => boolean) {
        const visit = (run: Tree, start: number): boolean => {
            if (!run || run.gaps === run.length) return true;
            if (!visit(run.left, start)) return false;
            const first = start + (run.left?.length ?? 0);
            if (run.cells) for (let i = first; i < first + run.n; i++) if (!matches(i)) return false;
            return visit(run.right, first + run.n);
        };
        return visit(this.root, 0);
    }

    getSize(index: number) {
        this.assertIndex(index);
        const [run, i] = locate(this.root!, index);
        return run.cells ? Math.abs(run.cells[i]) : this.estimatedSize;
    }

    getOffset(index: number) {
        this.assertIndex(index);
        let run = this.root!;
        let top = 0;
        for (;;) {
            const i = index - (run.left?.length ?? 0);
            if (i < 0) run = run.left!;
            else {
                top += extent(run.left, this.estimatedSize);
                if (i < run.n) return top + run.prefix(i, this.estimatedSize);
                top += run.prefix(run.n, this.estimatedSize);
                index = i - run.n;
                run = run.right!;
            }
        }
    }

    findIndexAtOffset(offset: number) {
        if (Number.isNaN(offset)) return;
        const estimate = this.estimatedSize;
        let top = 0;
        let index = 0;
        let run = this.root;
        while (run) {
            const start = top + extent(run.left, estimate);
            if (!passed(start, offset)) {
                if (!run.left) return index;
                run = run.left;
                continue;
            }
            index += run.left?.length ?? 0;
            top = start + run.prefix(run.n, estimate);
            if (!passed(top, offset)) {
                let i = 0;
                if (run.cells) {
                    // Sum locally just as getOffset does after a long estimated gap.
                    let y = 0;
                    for (; i < run.n - 1; i++) {
                        y += Math.abs(run.cells[i]);
                        if (!passed(start + y, offset)) break;
                    }
                } else if (estimate) {
                    i = Math.min(run.n - 1, Math.max(0, Math.floor((offset - start) / estimate)));
                    while (i + 1 < run.n && passed(start + (i + 1) * estimate, offset)) i++;
                    while (i > 0 && !passed(start + i * estimate, offset)) i--;
                }
                return index + i;
            }
            index += run.n;
            run = run.right;
        }
    }

    findIndexRangeAtOffsets(top: number, bottom: number) {
        if (!this.length) return;
        const start = this.findIndexAtOffset(top) ?? this.length - 1;
        return { end: Math.max(start, this.findIndexAtOffset(bottom) ?? this.length - 1), start };
    }

    forEachLayout(
        startIndex: number,
        endIndex: number,
        callback: (index: number, offset: number, size: number) => void,
        maxOffset = Infinity,
    ) {
        const start = Math.max(0, Math.trunc(startIndex));
        const end = Math.min(this.length - 1, Math.trunc(endIndex));
        const estimate = this.estimatedSize;
        const walk = (run: Tree, base: number, top: number): number => {
            if (!run) return Infinity;
            const first = base + (run.left?.length ?? 0);
            if (start < first) {
                const after = walk(run.left, base, top);
                if (after !== Infinity) return after;
            }
            const y = top + extent(run.left, estimate);
            const last = Math.min(run.n - 1, end - first);
            let i = Math.max(0, start - first);
            if (i <= last) {
                let prefix = run.prefix(i, estimate);
                for (; i <= last; i++) {
                    const pos = y + prefix;
                    if (pos > maxOffset) return pos;
                    const size = run.cells ? Math.abs(run.cells[i]) : estimate;
                    callback(first + i, pos, size);
                    prefix = run.cells ? prefix + size : (i + 1) * estimate;
                }
            }
            return end < first + run.n ? Infinity : walk(run.right, first + run.n, y + run.prefix(run.n, estimate));
        };
        return start <= end ? walk(this.root, 0, 0) : Infinity;
    }

    setEstimatedSize(size: number) {
        if (normalizeSize(size) !== this.estimatedSize) this.offsetVersion++;
        this.estimatedSize = size;
    }

    clearKnownSizes() {
        this.root = gap(this.length);
        this.offsetVersion++;
    }
    clearKnownSize(index: number) {
        this.assertIndex(index);
        const [run, i] = locate(this.root!, index);
        if (!run.cells) return false;
        const changed = Math.abs(run.cells[i]) !== this.estimatedSize;
        this.root = replace(this.root, index, 1, gap(1));
        if (changed) this.offsetVersion++;
        return changed;
    }
    setCachedSize(index: number, size: number) {
        return this.write(index, sampleSize(normalizeSize(size), false));
    }
    setMeasuredSize(index: number, size: number) {
        return this.write(index, sampleSize(normalizeSize(size), true));
    }

    private write(index: number, value: number) {
        this.assertIndex(index);
        const path: Run[] = [];
        const root = this.root!;
        const [run, i] = locate(root, index, path);
        const old = run.cells?.[i] ?? this.estimatedSize;
        const changed = Math.abs(old) !== Math.abs(value);
        if (run.cells) {
            if (Object.is(old, value)) return false;
            run.local.add(old, -1);
            run.local.add(value, 1);
            run.cells[i] = value;
            update(path);
        } else if (
            run.n > 1 &&
            ((i === 0 && index > 0 && extend(root, index - 1, value, false)) ||
                (i === run.n - 1 && index + 1 < this.length && extend(root, index + 1, value, true)))
        ) {
            run.n--;
            update(path);
        } else this.root = replace(root, index, 1, new Run(1, Float64Array.of(value)));
        if (changed) this.offsetVersion++;
        return changed;
    }

    replaceKnownSizeEntries(entries: LayoutStoreSizeEntry[], estimate = this.estimatedSize) {
        normalizeSize(estimate);
        let ordered = true;
        for (let i = 0; i < entries.length; i++) {
            const { index, size } = entries[i];
            this.assertIndex(index);
            normalizeSize(size);
            if (i && entries[i - 1].index >= index) ordered = false;
        }
        if (!ordered) {
            const unique = new Map<number, LayoutStoreSizeEntry>();
            for (const e of entries)
                if (e.type === "measured" || unique.get(e.index)?.type !== "measured") unique.set(e.index, e);
            entries = [...unique.values()].sort((a, b) => a.index - b.index);
        }
        let root: Tree;
        let cursor = 0;
        for (let i = 0; i < entries.length; ) {
            const first = entries[i].index;
            root = merge(root, gap(first - cursor));
            let count = 1;
            while (count < CAPACITY && entries[i + count]?.index === first + count) count++;
            const cells = new Float64Array(count);
            for (let j = 0; j < count; j++) {
                const e = entries[i++];
                cells[j] = sampleSize(e.size, e.type === "measured");
            }
            root = merge(root, new Run(count, cells));
            cursor = first + count;
        }
        this.root = merge(root, gap(this.length - cursor));
        this.estimatedSize = estimate;
        this.offsetVersion++;
    }

    resize(length: number) {
        normalizeLength(length);
        const at = Math.min(length, this.length);
        this.splice(at, this.length - at, length - at);
    }
    splice(index: number, remove: number, insert: number) {
        assertMutationRange(this.length, index, remove, "splice");
        normalizeLength(insert);
        if (remove || insert) {
            this.root = replace(this.root, index, remove, gap(insert));
            this.offsetVersion++;
        }
    }
    invalidateRange(index: number, count: number) {
        assertMutationRange(this.length, index, count, "invalidateRange");
        this.splice(index, count, count);
    }
    move(from: number, to: number, count: number) {
        assertMoveRange(this.length, from, to, count);
        if (!count || from === to) return;
        const [left, rest] = split(this.root, from);
        const [moved, right] = split(rest, count);
        const [before, after] = split(join(left, right), to);
        this.root = join(join(before, moved), after);
        this.offsetVersion++;
    }
}

export class DebugPrefixLayoutStore extends PrefixLayoutStore {
    getDebugStats() {
        const stats = {
            allocatedKnownSlots: 0,
            knownBlockCount: 0,
            knownCount: this.length - (this.root?.gaps ?? 0),
            nodeCount: 0,
            unknownRunCount: 0,
        };
        const visit = (run: Tree) => {
            if (!run) return;
            stats.nodeCount++;
            if (run.cells) {
                stats.knownBlockCount++;
                stats.allocatedKnownSlots += run.cells.length;
            } else stats.unknownRunCount++;
            visit(run.left);
            visit(run.right);
        };
        visit(this.root);
        return stats;
    }
}
function passed(prefixSize: number, offset: number) {
    return (
        prefixSize <= offset ||
        (Number.isFinite(prefixSize) &&
            Number.isFinite(offset) &&
            Math.abs(prefixSize - offset) <= Number.EPSILON * Math.max(1, Math.abs(prefixSize), Math.abs(offset)) * 16)
    );
}
