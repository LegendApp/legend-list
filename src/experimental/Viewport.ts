import type { DataSource } from "@legendapp/list/data-source";
import type {
    AlwaysRenderConfig,
    AnchoredEndSpaceConfig,
    ColumnWrapperStyle,
    MaintainScrollAtEndOptions,
    MaintainVisibleContentPositionConfig,
    StickyHeaderConfig,
} from "@/types.base";
import type { CollectionChange } from "@/types.internal";
import { Geometry } from "./Geometry";

export interface ListInputs<T> {
    data?: readonly T[];
    dataSource?: DataSource<T>;
    dataVersion?: React.Key;
    drawDistance?: number;
    synchronous?: boolean | "macos";
    estimatedItemSize?: number;
    estimateFromRows?: boolean | "visible";
    experimental_hideItemsUntilMeasured?: boolean;
    horizontal?: boolean;
    extraData?: unknown;
    renderItem?: unknown;
    ItemSeparatorComponent?: unknown;
    onItemSizeChanged?: (info: { size: number; previous: number; index: number; itemKey: string; itemData: T }) => void;
    itemsAreEqual?: (previous: T, next: T, index: number, data: readonly T[]) => boolean;
    cross?: number;
    native?: boolean;
    nativeAnchor?: boolean;
    anchorOffset?: number;
    rtl?: boolean;
    columnWrapperStyle?: ColumnWrapperStyle;
    dataKey?: React.Key;
    alignItemsAtEnd?: boolean;
    alwaysRender?: AlwaysRenderConfig;
    stickyHeaderIndices?: number[];
    stickyHeaderConfig?: StickyHeaderConfig;
    anchoredEndSpace?: AnchoredEndSpaceConfig;
    maintainScrollAtEndThreshold?: number;
    header?: number;
    footer?: number;
    insetStart?: number;
    insetEnd?: number;
    scrollInset?: number;
    minimum?: number;
    outside?: number;
    insetTop?: number;
    inverted?: boolean;
    getFixedItemSize?: (item: T, index: number, type: string) => number | undefined;
    getItemType?: (item: T, index: number) => string | undefined;
    initialScrollAtEnd?: boolean;
    initialScrollIndex?: number | IndexTarget;
    initialScrollOffset?: number;
    keyExtractor?: (item: T, index: number) => string;
    maintainScrollAtEnd?: boolean | MaintainScrollAtEndOptions;
    maintainVisibleContentPosition?: boolean | MaintainVisibleContentPositionConfig<T>;
    numColumns?: number;
    overrideItemLayout?: (layout: { span?: number }, item: T, index: number, maxColumns: number) => void;
}

export interface Row<T> {
    fixed: boolean;
    type?: string;
    sticky?: boolean;
    index: number;
    item: T | undefined;
    key: string;
    left: `${number}%`;
    width: `${number}%`;
    slot: number;
    version?: number;
    top: number;
}

export interface IndexTarget {
    index: number;
    viewPosition?: number;
    viewPositionFallback?: "start" | "end";
    viewOffset?: number;
}

export type Target = IndexTarget | { offset: number } | { end: true; viewOffset?: number };

export interface Frame<T> {
    generation: number;
    rows: Row<T>[];
    total: number;
}

type Update<T> =
    | { inputs: ListInputs<T>; height: number; suppressFollow?: boolean; edit?: CollectionChange }
    | { frame: Frame<T>; measurements: [Pick<Row<T>, "key" | "fixed" | "index">, number][] }
    | { target: Target }
    | { observed: number; nativeSize?: number }
    | { generation: number; dragging: boolean }
    | { generation: number; prepare: number | null; currentOffset?: number };

class StickyHeaders {
    readonly next = new Map<number, number>();
    readonly indices: number[];
    readonly sorted: boolean;
    constructor(
        readonly source: number[],
        readonly length: number,
    ) {
        const indices = source.filter((i) => Number.isInteger(i) && i >= 0 && i < length);
        this.indices = indices;
        this.sorted = indices.every((i, n) => n === 0 || i > indices[n - 1]);
        for (let n = 0; n < indices.length; n++) this.next.set(indices[n], indices[n + 1] ?? Infinity);
    }

    at<T>(store: Geometry<T>, offset: number) {
        const indices = this.indices;
        // For an unordered array the last eligible entry wins.
        if (!this.sorted) {
            for (let i = indices.length - 1; i >= 0; i--) if (store.offset(indices[i]) <= offset) return i;
            return -1;
        }
        let lo = 0,
            hi = indices.length;
        while (lo < hi) {
            const mid = (lo + hi) >>> 1;
            if (store.offset(indices[mid]) <= offset) lo = mid + 1;
            else hi = mid;
        }
        return lo - 1;
    }
}

export class Viewport<T> {
    inputs!: ListInputs<T>;
    private revision?: number;
    // Imperative navigation can be batched with a parent data or layout update.
    request?: Target;
    // Latest native receipt while a paced trip also renders ahead of the scroll view.
    motionOffset?: number;
    jump?: { origin: number; paced?: number; sent: number[]; waitingForSize?: boolean };
    fling?: Target;
    endWrite?: boolean;
    initialOffset?: number;
    deferred?: { growth: number };
    // Undefined permits threshold-based following. False records an explicit interruption.
    intent?: boolean;
    nearEnd(growth = 0) {
        return (
            this.frame.total - this.height - this.scroll - growth <=
            Math.max(1, this.height * (this.inputs?.maintainScrollAtEndThreshold ?? 0.1))
        );
    }
    animate?: Target;
    landing?: { target: Target; expires: number; initial?: boolean };
    geometry = new Geometry<T>();
    private measured = new Map<string, number>();
    private paused?: Map<number, number>;
    height = 0;
    private dragGeneration?: number;
    private forward?: boolean;
    private overlap?: number;
    shift = 0;
    // A mounted host supplies a directional overscan budget and widens it after paint.
    drawLimit?: number;
    private pending?: { source: number; destination: number; landing?: number };
    queuedEnd = false;
    get endHeld() {
        const p = this.pending;
        return this.inputs?.synchronous === "macos" && p && p.landing === undefined && p.destination < p.source - 1;
    }
    allocated = 0;
    get startsAtEnd() {
        const initial = this.inputs?.initialScrollIndex;
        return this.inputs?.initialScrollAtEnd || (typeof initial === "object" && initial?.viewPosition === 1);
    }
    generation = 0;
    scroll = 0;
    frame: Frame<T> = { generation: 0, rows: [], total: 0 };

    elements = new Map<number, unknown>();
    last(index: number) {
        return this.geometry.row(index) === this.geometry.row(this.geometry.length - 1);
    }
    activeStickyIndex = -1;
    headers?: StickyHeaders;
    startBuffered = 0;
    endBuffered = -1;
    held?: { key: string; offset: number };
    leading = 0;
    space = 0;
    spaceReady = false;
    private resolveSpace() {
        const { anchoredEndSpace: config, insetEnd = 0, footer = 0 } = this.inputs;
        const g = this.geometry;
        if (!config || config.anchorIndex < 0) {
            this.space = 0;
            this.spaceReady = true;
            return;
        }
        const index = config.anchorIndex;
        this.spaceReady = index < g.length;
        if (!this.spaceReady) return;
        let remaining = this.height - footer - insetEnd - (config.anchorOffset ?? 0);
        for (let i = index; i < g.length; i++) {
            if (g.known(i) === undefined) g.resolve(i);
            const size = g.known(i);
            if (size === undefined) this.spaceReady = false;
            else remaining -= i === index ? Math.min(size, Math.max(0, config.anchorMaxSize ?? Infinity)) : size;
        }
        // Unknown rows may consume more space. Wait for measurements before growing the gap.
        this.space = Math.max(0, this.spaceReady ? remaining : Math.min(this.space, remaining));
    }
    get trailing() {
        return Math.max(this.space, this.inputs?.scrollInset ?? 0);
    }
    get start() {
        const index = this.geometry.at(this.scroll - this.leading);
        return index < this.geometry.length && this.positionAtIndex(index) <= this.scroll + this.height - this.leading
            ? index
            : -1;
    }
    get end() {
        const store = this.geometry;
        if (this.start < 0) return -1;
        return (
            Math.min(store.length, store.first(store.row(store.at(this.scroll + this.height - this.leading)) + 1)) - 1
        );
    }
    content = 0;
    awaitingRows = false;
    nativeInset?: number;
    get minOffset() {
        const inset = this.inputs?.insetTop || this.nativeInset;
        return inset ? -inset : 0;
    }
    get extent() {
        const { header = 0, footer = 0, insetStart = 0, insetEnd = 0, alignItemsAtEnd } = this.inputs ?? {};
        const total = this.geometry.total + header + footer + insetStart + insetEnd + this.trailing;
        const { minimum = 0, outside = 0 } = this.inputs ?? {};
        const pad = alignItemsAtEnd ? Math.max(0, this.height - total - outside) : 0;
        this.leading = header + insetStart + pad;
        this.content = total + pad;
        return Math.max(minimum, this.content) + outside;
    }
    remember() {
        this.geometry.remember(this.measured);
    }

    reset(mode: "sizes" | "full" = "sizes") {
        if (!this.inputs) return this.frame;
        const previous = this.geometry;
        const index = this.start;
        let target: Target = { offset: this.scroll };
        if (mode === "full") this.held = undefined;
        else if (this.inputs.maintainScrollAtEnd && this.frame.total - this.height - this.scroll <= 1)
            target = { end: true };
        else if (index >= 0)
            target = { index, viewOffset: this.leading + previous.offset(index) - this.scroll, viewPosition: 0 };
        previous.forget();
        this.measured.clear();
        this.paused = undefined;
        this.geometry = new Geometry(
            mode === "full" ? this.inputs : { ...this.inputs, estimatedItemSize: previous.estimate },
        );
        this.generation++;
        this.pending = undefined;
        return this.update({ target });
    }
    positionAtIndex = (index: number) => this.geometry.offset(index);

    mutate(source: DataSource<T>, edit: CollectionChange) {
        if (this.inputs?.dataSource !== source) return this.frame;
        if (this.revision !== edit.previousRevision) return this.update({ height: this.height, inputs: this.inputs });
        if (edit.content) {
            this.revision = edit.revision;
            let rows: Row<T>[] | undefined;
            const frame = this.frame;
            for (let i = 0; i < frame.rows.length; i++) {
                const row = frame.rows[i];
                if (!edit.content.has(row.index)) continue;
                rows ??= frame.rows.slice();
                rows[i] = { ...row, item: source.getItem(row.index), version: edit.revision };
            }
            if (rows) this.frame = { ...frame, rows };
            return this.frame;
        }
        return this.update({ edit, height: this.height, inputs: this.inputs });
    }

    update(change: Update<T>) {
        if (!this.inputs && !("inputs" in change)) {
            if ("target" in change) this.request = change.target;
            return this.frame;
        }
        const previous = this.geometry;
        const oldEnd = Math.max(0, this.frame.total - this.height);
        const mode = ("inputs" in change ? change.inputs : this.inputs)?.maintainScrollAtEnd;
        const on = typeof mode === "object" && mode.on;
        let following =
            !("suppressFollow" in change && change.suppressFollow) &&
            !!this.inputs &&
            !!mode &&
            (!!this.deferred || (this.intent ?? this.nearEnd()));
        if (following && on) {
            if ("inputs" in change) {
                const next = change.inputs;
                if (change.height !== this.height) following = !!on.layout;
                else if (next.footer !== this.inputs.footer) following = !!on.footerLayout;
                else {
                    following = !!on.dataChange;
                    if (
                        on.dataAppend !== undefined &&
                        (next.dataSource?.getLength() ?? next.data?.length ?? 0) > previous.length
                    ) {
                        const append = change.edit
                            ? change.edit.operations.every(
                                  (op) => op.type === "update" || (op.type === "splice" && op.index >= previous.length),
                              )
                            : next.data &&
                              this.inputs.data?.every(
                                  (item, index) =>
                                      previous.key(index, item) ===
                                      (next.keyExtractor?.(next.data![index], index) ?? String(index)),
                              );
                        if (append) following = on.dataAppend;
                    }
                }
            } else following = !!on.itemLayout;
        }
        if (this.endWrite && "measurements" in change) following = true;
        if (this.fling) following = false;
        if (!mode || "target" in change) this.queuedEnd = false;
        const priorLeading = this.leading;
        const incoming = "observed" in change ? change.observed : this.scroll;
        let offset = this.scroll;
        let restored: number | undefined;
        let target = this.request;
        if (!("measurements" in change)) this.overlap = undefined;

        if ("inputs" in change) {
            const next = change.inputs;
            const before = this.inputs;
            const replaced = !!before && next.dataKey !== before.dataKey;
            if (
                this.landing?.initial &&
                !next.initialScrollAtEnd &&
                (next.data !== before?.data || next.dataVersion !== before?.dataVersion || change.edit)
            )
                this.landing = undefined;
            if (replaced) {
                this.queuedEnd = false;
                this.intent = undefined;
                this.deferred = undefined;
                following = false;
                this.animate = undefined;
                this.landing = undefined;
                this.held = undefined;
                offset = 0;
            }
            const refilling = !!this.paused && previous.sampled && next.estimateFromRows === "visible";
            const repacked =
                (replaced && !(refilling && next.keyExtractor)) ||
                (before?.cross !== next.cross && !!before?.cross) ||
                next.horizontal !== before?.horizontal ||
                next.columnWrapperStyle !== before?.columnWrapperStyle ||
                next.numColumns !== before?.numColumns ||
                next.overrideItemLayout !== before?.overrideItemLayout;
            const source = next.dataSource;
            const revision = source?.getRevision();
            const structural =
                source !== before?.dataSource ||
                this.revision !== revision ||
                replaced ||
                next.data !== before?.data ||
                next.dataVersion !== before?.dataVersion ||
                (source?.getLength() ?? next.data?.length) !== previous.length;
            const changed =
                structural ||
                repacked ||
                (next.extraData !== before?.extraData && !!next.getFixedItemSize) ||
                next.keyExtractor !== before.keyExtractor ||
                next.getFixedItemSize !== before.getFixedItemSize ||
                next.getItemType !== before.getItemType;
            const reset = source !== before?.dataSource || (this.revision !== revision && !change.edit?.relocate);
            this.revision = revision;
            this.inputs = next;
            this.height = change.height;
            if (
                changed ||
                next.estimatedItemSize !== before?.estimatedItemSize ||
                next.estimateFromRows !== before?.estimateFromRows
            ) {
                // New callback identities may refresh sizes without invalidating native preparation.
                if (structural || !before) {
                    this.generation++;
                    this.pending = undefined;
                    if (replaced) this.forward = undefined;
                }
                const retainSample =
                    (!replaced || refilling) &&
                    previous.sampled &&
                    before?.estimatedItemSize === next.estimatedItemSize &&
                    next.estimateFromRows === "visible";
                const appendOnly = change.edit?.operations.every(
                    (op) => op.type === "splice" && op.index >= previous.length,
                );
                const reused = !repacked && !this.held && previous.reuse(next, this.measured, appendOnly);
                const store = reused
                    ? previous
                    : new Geometry(retainSample ? { ...next, estimatedItemSize: previous.estimate } : next);
                store.sampled = retainSample;
                const anchorIndex = previous.at(offset - priorLeading + (next.anchorOffset ?? 0));
                const keep = next.maintainVisibleContentPosition;
                const restore = !replaced && (this.held || keep === true || (typeof keep === "object" && keep.data));
                const candidates = restore
                    ? this.frame.rows.filter((row) =>
                          this.held
                              ? row.key === this.held.key
                              : row.index >= anchorIndex &&
                                previous.offset(row.index) + priorLeading <= offset + this.height &&
                                (typeof keep !== "object" ||
                                    keep.shouldRestorePosition?.(row.item!, row.index, before.data ?? []) !== false),
                      )
                    : [];
                const pinBottom =
                    next.maintainScrollAtEnd &&
                    next.alignItemsAtEnd &&
                    !next.anchorOffset &&
                    !(
                        next.native &&
                        change.edit?.operations.every((op) => op.type === "splice" && op.index <= anchorIndex)
                    );
                if (pinBottom) candidates.reverse();
                else if (!next.anchorOffset && candidates.length > 1) {
                    // Allow a leading edge up to ten pixels above the viewport.
                    const first = candidates.findIndex(
                        (row) => previous.offset(row.index) + priorLeading >= offset - 10,
                    );
                    if (first > 0) candidates.splice(0, first);
                }
                const positions = new Map<string, number>();
                const retained = reused ? this.measured : new Map<string, number>();
                const paused = this.paused;
                this.paused = undefined;
                function retain(key: string, prior: number, index: number) {
                    if (!repacked && (!next.getFixedItemSize || !store.resolve(index))) {
                        retained.set(key, index);
                        store.measure(index, paused?.get(prior) ?? previous.size(prior));
                    }
                }
                if (source) {
                    const relocate = change.edit?.relocate;
                    if (!reset && !repacked && !reused) {
                        if (relocate) store.carry(previous, relocate);
                        for (const [key, prior] of this.measured) {
                            const index = relocate ? relocate(prior, "size") : prior;
                            if (index >= 0) retain(key, prior, index);
                        }
                    }
                    for (const row of candidates) {
                        const index = reset ? source.getIndex(row.key) : (relocate?.(row.index, "anchor") ?? row.index);
                        if (
                            index !== undefined &&
                            index >= 0 &&
                            index < store.length &&
                            store.key(index, undefined, true) === row.key
                        ) {
                            positions.set(row.key, index);
                            break;
                        }
                    }
                } else if (!store.length && !repacked && this.measured.size) {
                    // Preserve measurements through a transient empty page without retaining the old items.
                    this.paused = paused ?? new Map();
                    if (!paused)
                        for (const index of this.measured.values()) this.paused.set(index, previous.size(index));
                } else if ((!repacked && !reused && this.measured.size) || candidates.length) {
                    // Verify the two common positions first. A mixed edit or deletion may still need a scan.
                    const shift = store.length - previous.length;
                    const missing = new Set<string>();
                    const locate = (key: string, prior: number) => {
                        const matches = (i: number) =>
                            i >= 0 && i < store.length && store.key(i, store.item(i), true) === key;
                        if (matches(prior)) return prior;
                        if (shift && matches(prior + shift)) return prior + shift;
                        missing.add(key);
                    };
                    if (!repacked && !reused) {
                        for (const [key, prior] of this.measured) {
                            const index = locate(key, prior);
                            if (index !== undefined) retain(key, prior, index);
                        }
                    }
                    for (const row of candidates) {
                        const index = locate(row.key, row.index);
                        if (index !== undefined) {
                            positions.set(row.key, index);
                            break;
                        }
                    }
                    for (let i = 0; missing.size && i < store.length; i++) {
                        const key = store.key(i, store.item(i));
                        if (!missing.delete(key)) continue;
                        const prior = this.measured.get(key);
                        if (prior !== undefined) retain(key, prior, i);
                        positions.set(key, i);
                    }
                }
                if (!source && !reused && (structural || repacked)) store.restore();
                store.learn();
                const anchor = candidates.find((row) => positions.has(row.key));
                if (anchor) {
                    const index = positions.get(anchor.key)!;
                    restored = index;
                    if ((source && pinBottom) || (!this.held && !next.anchorOffset && anchor.index > anchorIndex))
                        this.overlap = index;
                    if (source && index > anchor.index && this.measured.size) store.fill(index - 1);
                    offset += store.offset(index) - previous.offset(anchor.index);
                } else if (this.held) {
                    const index = store.index(this.held.key);
                    if (index === undefined) this.held = undefined;
                    else offset = store.offset(index) + priorLeading + this.held.offset;
                }
                this.geometry = store;
                if (!this.paused) this.measured = retained;
                if (
                    anchor &&
                    typeof keep === "object" &&
                    keep.autoscrollToTopThreshold !== undefined &&
                    this.scroll <= keep.autoscrollToTopThreshold
                )
                    this.animate = { offset: 0 };
                if (!target && (!previous.length || replaced) && store.length) {
                    const initial = next.initialScrollIndex;
                    if (next.initialScrollAtEnd) target = { end: true };
                    else if (initial !== undefined) {
                        const viewOffset = next.initialScrollOffset;
                        target =
                            typeof initial === "number"
                                ? { index: initial, viewOffset, viewPosition: viewOffset === undefined ? undefined : 0 }
                                : { viewPosition: 0, ...initial };
                    } else if (next.initialScrollOffset !== undefined) {
                        this.initialOffset = next.initialScrollOffset;
                        target = { offset: this.initialOffset };
                    }
                    if (target && !("offset" in target) && ("index" in target || !next.maintainScrollAtEnd))
                        this.landing = { expires: performance.now() + 2000, initial: true, target };
                }
            }
        } else if ("measurements" in change) {
            if (change.frame !== this.frame) return this.frame;
            const anchor =
                (this.held && previous.index(this.held.key)) ??
                this.overlap ??
                previous.at(offset - this.leading + (this.inputs.anchorOffset ?? 0));
            const oldTop = previous.offset(anchor);
            const sample = !previous.sampled && this.inputs.estimateFromRows === "visible";
            const start = sample ? this.start : -1;
            let end = sample ? this.end : -1;
            // A row touching only the trailing edge can be outside the mounted range at zero overscan.
            if (end > start && !this.frame.rows.some((row) => row.index === end)) end--;
            let changed = false;
            for (const [row, size] of change.measurements) {
                if (row.fixed || !Number.isFinite(size) || size < 0) continue;
                const known = previous.known(row.index);
                if (
                    known === undefined &&
                    (this.awaitingRows ||
                        this.inputs.experimental_hideItemsUntilMeasured ||
                        (this.inputs.anchoredEndSpace && row.index >= this.inputs.anchoredEndSpace.anchorIndex))
                )
                    changed = true;
                if (known !== size && this.inputs.onItemSizeChanged) {
                    this.inputs.onItemSizeChanged({
                        index: row.index,
                        itemData: previous.item(row.index)!,
                        itemKey: row.key,
                        previous: known ?? previous.estimate,
                        size,
                    });
                }
                this.measured.set(row.key, row.index);
                if (previous.measure(row.index, size)) changed = true;
            }
            if (!previous.learn(start, end, this.height) && !changed) return this.frame;
            const keep = this.inputs.maintainVisibleContentPosition;
            if (
                !this.fling &&
                anchor < previous.length &&
                (this.held || (keep !== false && (typeof keep !== "object" || keep.size !== false)))
            ) {
                offset += previous.offset(anchor) - oldTop;
                restored = anchor;
            }
        } else if ("target" in change) {
            this.initialOffset = undefined;
            this.pending = undefined;
            if (this.landing?.initial) this.landing = undefined;
            target = change.target;
            if ("offset" in target && this.inputs.native && target.offset !== offset)
                this.forward = target.offset > offset;
        } else if ("observed" in change) {
            if (this.landing?.initial && Math.abs(change.observed - offset) > 1) this.landing = undefined;
            offset = change.observed;
            if (this.inputs.synchronous && offset !== this.scroll) this.drawLimit = Infinity;
            if (!this.endHeld && offset < this.scroll - 1) this.queuedEnd = false;
            if (offset !== this.scroll) this.forward = offset > this.scroll;
            if (!this.deferred) {
                if (offset > this.scroll && oldEnd - offset <= 1) this.intent = mode ? true : undefined;
                else if (offset < this.scroll && this.intent) this.intent = undefined;
            }
            const pin = this.pending;
            if (this.scrollWithin(offset, true)) return this.frame;
            if (!pin && !this.inputs.stickyHeaderIndices?.length && !this.inputs.alwaysRender) {
                const rows = this.frame.rows;
                const last = rows[rows.length - 1];
                const { top, bottom } = this.bounds(offset - this.leading);
                if (
                    last &&
                    offset >= 0 &&
                    offset <= oldEnd &&
                    bottom > last.top &&
                    (last.index === previous.length - 1 || bottom <= previous.offset(last.index + 1)) &&
                    rows[0]?.index === previous.at(top)
                ) {
                    this.scroll = offset;
                    return this.frame;
                }
            }
            // Resolving new fixed sizes above an overlapping window moves every surviving row.
            if (
                !pin &&
                offset < this.scroll + this.height &&
                this.inputs.getFixedItemSize &&
                this.startBuffered >= 0 &&
                previous.offset(this.startBuffered) + this.leading < offset + this.height
            ) {
                restored = this.overlap =
                    offset >= this.scroll
                        ? previous.at(offset - this.leading)
                        : Math.min(this.start, previous.at(offset + this.height - this.leading - 0.001));
            }
            if (pin?.landing !== undefined && reached(offset, pin.source, pin.landing)) this.pending = undefined;
        } else if ("dragging" in change) {
            if (change.generation !== this.generation || change.dragging === (this.dragGeneration === this.generation))
                return this.frame;
            if (change.dragging) this.drawLimit = Infinity;
            this.dragGeneration = change.dragging ? this.generation : undefined;
            if (this.pending || change.dragging) return this.frame;
        } else {
            if (change.generation !== this.generation || (change.prepare === null && !this.pending)) return this.frame;
            const { prepare, currentOffset } = change;
            const pin = this.pending;
            if (
                prepare === null &&
                this.endHeld &&
                pin &&
                currentOffset !== undefined &&
                currentOffset < pin.source - 1
            ) {
                this.queuedEnd = false;
                this.intent = false;
            }
            if (prepare !== null) {
                // A native seek can arrive before the first post-paint buffer expansion.
                if (this.inputs.synchronous) this.drawLimit = Infinity;
                this.pending = { destination: prepare, source: currentOffset ?? offset };
            } else if (pin && currentOffset !== undefined && !reached(offset, pin.source, currentOffset)) {
                // The controller can acknowledge a landing before the host reports its scroll.
                pin.landing = currentOffset;
            } else {
                this.pending = undefined;
            }
        }

        const store = this.geometry;
        if ("inputs" in change || "measurements" in change) this.resolveSpace();
        const total = this.extent;
        if ("inputs" in change && priorLeading && previous.length && this.scroll >= priorLeading && !target)
            offset += this.leading - priorLeading;
        if (this.landing && ("measurements" in change || "inputs" in change)) {
            if (performance.now() < this.landing.expires) target ??= this.landing.target;
            else this.landing = undefined;
        }
        if (target && "end" in target && this.inputs.getFixedItemSize && !this.inputs.dataSource) {
            // A taller row just above the final viewport can shift the end beyond the mounted content.
            for (let i = Math.max(store.length - 20, 0); i < store.length; i++) store.resolve(i);
        }
        if (target) offset = this.destination(target);
        if (
            this.inputs.dataSource &&
            this.measured.size &&
            Math.abs(offset - this.minOffset) <= 1 &&
            ((target && this.scroll > this.minOffset + 1) ||
                ("observed" in change &&
                    this.scroll - offset > this.height &&
                    Math.abs((change.nativeSize ?? 0) - total) < 0.5))
        )
            store.fill(0, this.bounds(offset - this.leading).bottom);
        let follow =
            !target &&
            !this.animate &&
            following &&
            (!this.pending || !!this.inputs.synchronous) &&
            ("inputs" in change || "measurements" in change);
        if (this.deferred && ("inputs" in change || "measurements" in change)) {
            // Only defer growth that the visible anchor has not already absorbed.
            if (follow)
                this.deferred.growth = Math.max(
                    0,
                    this.deferred.growth + total - this.height - oldEnd - (offset - this.scroll),
                );
            follow = false;
        }
        // A macOS scrollbar jump can claim the next scroll after the tail has grown.
        if (follow && this.inputs.synchronous === "macos" && total - this.height > offset) {
            this.queuedEnd = true;
            follow = false;
        }
        if (follow && typeof mode === "object" && mode.animated && total - this.height > offset) {
            this.animate = { end: true };
            follow = false;
        }
        let edit = "inputs" in change ? change.edit : undefined;
        // A fixed-size callback can move the end while discovering rows in this window.
        for (;;) {
            const extent = store.revision ? this.extent : total;
            const end = Math.max(this.minOffset, extent - this.height);
            // Raw offsets can reach native zero. Row alignment excludes blank space added by a minimum size.
            let limit = Math.max(0, end);
            if (target && "index" in target) limit = this.content + (this.inputs.outside ?? 0) - this.height;
            if (target && "end" in target) offset = end - (target.viewOffset ?? 0);
            else if (follow) offset = end;
            this.scroll = Math.max(this.minOffset, Math.min(offset, limit));
            const revision = store.revision;
            const anchor = restored !== undefined && !target && !follow ? store.offset(restored) : undefined;
            const frame = this.publish(extent, end, edit);
            edit = undefined;
            if (revision === store.revision) {
                if (
                    this.inputs.nativeAnchor &&
                    (this.overlap !== undefined || this.deferred || this.inputs.dataSource) &&
                    restored !== undefined &&
                    !target &&
                    !follow
                )
                    this.shift += this.scroll - incoming;
                if (target || follow) this.intent = mode && end - this.scroll <= 1 ? true : undefined;
                return frame;
            }
            // Fixed rows discovered above the anchor change its new position during this pass.
            if (target && "index" in target) offset = this.destination(target);
            else if (anchor !== undefined) offset += store.offset(restored!) - anchor;
        }
    }

    destination(target: Target) {
        const store = this.geometry;
        if (target && "index" in target && store.length) {
            const index = Math.max(0, Math.min(Math.trunc(target.index), store.length - 1));
            store.resolveTarget(index, this.landing?.initial);
            const space = this.height - store.size(index);
            const alignment =
                space < 0 && target.viewPositionFallback
                    ? Number(target.viewPositionFallback === "end")
                    : (target.viewPosition ?? Number(index === store.length - 1));
            return this.leading + store.offset(index) - alignment * space - (target.viewOffset ?? 0);
        } else if (target && "offset" in target) {
            return target.offset;
        }
        return "end" in target
            ? Math.max(this.minOffset, this.frame.total - this.height) - (target.viewOffset ?? 0)
            : 0;
    }

    refresh() {
        this.frame = { ...this.frame };
        return this.frame;
    }

    // Keep at least half a draw distance ahead before moving the native window.
    scrollWithin(offset: number, observed = false) {
        const { rows, total } = this.frame;
        const distance = this.inputs.drawDistance ?? 250;
        if (
            !this.inputs.native ||
            !rows.length ||
            Math.abs(offset - this.scroll) >= distance ||
            (observed && (this.drawLimit !== Infinity || (this.inputs.numColumns ?? 1) > 1)) ||
            this.inputs.stickyHeaderIndices?.length ||
            this.inputs.alwaysRender ||
            this.pending ||
            this.landing ||
            this.motionOffset !== undefined ||
            this.fling ||
            this.initialOffset !== undefined ||
            offset < 0 ||
            offset + this.height > total ||
            offset === this.scroll
        )
            return false;
        const first = rows[0],
            last = rows[rows.length - 1];
        const top = offset - this.leading;
        const margin = Math.min(distance, this.drawLimit ?? Infinity) / 2;
        if (
            top < first.top + (offset < this.scroll ? margin : 0) ||
            top + this.height + (offset > this.scroll ? margin : 0) > last.top + this.geometry.size(last.index)
        )
            return false;
        // A delayed measurement above the reused window still needs native compensation.
        this.overlap = this.geometry.at(top + (this.inputs.anchorOffset ?? 0));
        this.forward = offset > this.scroll;
        this.scroll = offset;
        if (!observed)
            this.intent = this.inputs.maintainScrollAtEnd && total - offset - this.height <= 1 ? true : undefined;
        return true;
    }

    private bounds(offset: number) {
        const pin = this.pending;
        const compact =
            this.inputs.synchronous === "macos" &&
            (this.dragGeneration === this.generation || (pin && Math.abs(pin.destination - pin.source) > this.height));
        const requested = this.inputs.drawDistance ?? 250;
        const buffer = compact ? 0 : Math.min(this.drawLimit ?? requested, requested);
        let top = offset - buffer;
        let bottom = offset + this.height + buffer;
        if (this.drawLimit !== undefined && buffer > 0) {
            const bias = (this.forward ?? offset < Math.max(50, buffer)) ? buffer / 2 : -buffer / 2;
            top += bias;
            bottom += bias;
            // Once the first rows paint, use each step's unused leading buffer at the end.
            if (top < 0 && this.drawLimit > 50 && requested > 50)
                bottom = Math.max(bottom, this.height + 2 * buffer + (this.inputs.estimatedItemSize ?? 0) + 0.001);
        }
        if (this.motionOffset !== undefined && offset === this.scroll - this.leading) {
            const slack = this.height * 3;
            if (this.scroll > this.motionOffset) top = Math.min(top, offset - slack);
            else bottom = Math.max(bottom, offset + this.height + slack);
        }
        top = Math.max(0, top);
        // Known native rows at the viewport boundary can be committed without extra measurements.
        if (this.inputs.native && this.inputs.getFixedItemSize && !this.inputs.synchronous && !buffer) bottom += 0.001;
        return { bottom, top };
    }

    private publish(total: number, end: number, edit?: CollectionChange) {
        const { numColumns = 1, alwaysRender: pin, stickyHeaderIndices: sticky, stickyHeaderConfig } = this.inputs;
        const store = this.geometry;
        const rows: Row<T>[] = [];
        const available = new Map(this.frame.rows.map((row) => [row.key, row]));
        const append = (index: number, y: number, column: number, span: number) => {
            let item = store.item(index);
            const key = store.key(index, item, true);
            const type = item === undefined ? undefined : this.inputs.getItemType?.(item, index);
            const prior = available.get(key);
            if (
                prior &&
                item !== undefined &&
                prior.item !== undefined &&
                this.inputs.data &&
                this.inputs.itemsAreEqual?.(prior.item, item, index, this.inputs.data)
            )
                item = prior.item;
            const slot = prior && type === prior.type ? prior.slot : -1;
            if (slot >= 0) available.delete(key);
            const fixed = store.resolve(index, item);
            rows.push({
                fixed,
                index,
                item,
                key,
                left: `${(column * 100) / numColumns}%`,
                slot,
                top: y,
                type,
                version:
                    edit && prior && (!edit.relocate || edit.relocate(prior.index, "render") === -1)
                        ? edit.revision
                        : prior?.version,
                width: `${(span * 100) / numColumns}%`,
            });
        };
        if (!sticky?.length) this.headers = undefined;
        else if (this.headers?.source !== sticky || this.headers.length !== store.length)
            this.headers = new StickyHeaders(sticky, store.length);
        const headers = this.headers;
        const windows = [this.scroll];
        if (this.pending) windows.push(this.pending.source, this.pending.destination);
        else if (this.motionOffset !== undefined) windows.push(this.motionOffset);
        else if (this.jump) {
            const last = this.jump.sent.at(-1);
            windows.push(this.jump.origin);
            if (last !== undefined && last !== this.jump.origin && last !== this.scroll) windows.push(last);
        }
        if (windows.length > 1) windows.sort((a, b) => a - b);
        let through = -1;
        for (const start of windows) {
            const projected = this.jump && start !== this.scroll;
            const at = Math.max(0, Math.min(start, end)) - this.leading;
            const { top, bottom } = projected ? { bottom: at + this.height, top: at } : this.bounds(at);
            const first = store.at(top);
            if (start === this.scroll) {
                this.startBuffered = first < store.length ? first : -1;
                this.endBuffered =
                    first < store.length
                        ? Math.min(store.length, store.first(store.row(store.at(bottom)) + 1)) - 1
                        : -1;
            }
            const index = Math.max(through + 1, first);
            if (index < store.length)
                store.visit(
                    store.first(store.row(index)) < index ? store.first(store.row(index) + 1) : index,
                    bottom,
                    append,
                );
            through = rows.at(-1)?.index ?? through;
        }
        this.activeStickyIndex = -1;
        if (pin || headers) {
            const mounted = new Set(rows.map((row) => row.index));
            const include = (i: number | undefined) => {
                if (i === undefined || !Number.isInteger(i) || i < 0 || i >= store.length || mounted.has(i)) return;
                mounted.add(i);
                append(i, store.offset(i), store.column(i), store.span(i));
            };
            let nextTop = Infinity;
            if (headers) {
                // The preceding header may have a different height from its estimate.
                // Resolve the pair even when a fling skipped the entire section.
                for (const y of windows) {
                    if (!this.jump && y !== this.scroll) continue;
                    const pos = headers.at(store, y - this.leading);
                    if (pos < 0) continue;
                    const current = headers.indices[pos];
                    include(headers.indices[pos - 1]);
                    include(current);
                    if (y === this.scroll) {
                        this.activeStickyIndex = current;
                        const next = headers.indices[pos + 1];
                        if (next !== undefined) nextTop = store.offset(next);
                    }
                }
            }
            const current = this.activeStickyIndex;
            for (let i = 0; i < Math.min(pin?.top ?? 0, store.length); i++) include(i);
            for (let i = 0; i < Math.min(pin?.bottom ?? 0, store.length); i++) include(store.length - 1 - i);
            pin?.indices?.forEach(include);
            pin?.keys?.forEach((key) => include(store.index(key)));
            if (current >= 0) {
                const row = rows.find((entry) => entry.index === current)!;
                row.sticky = true;
                const line = this.scroll + (stickyHeaderConfig?.offset ?? 0) - this.leading;
                row.top = Math.min(line, nextTop - store.size(current));
            }
        }
        const free = new Map<string | undefined, number[]>();
        for (const { type, slot } of available.values()) {
            if (!free.has(type)) free.set(type, []);
            free.get(type)!.push(slot);
        }
        let next = this.allocated;
        // Allocate from the leading edge of the motion, including a first mount at the tail.
        const forward = this.forward ?? !this.startsAtEnd;
        for (let i = 0; i < rows.length; i++) {
            const row = rows[forward ? i : rows.length - 1 - i];
            if (row.slot < 0) row.slot = free.get(row.type)?.pop() ?? next++;
        }
        this.allocated = next;
        this.frame = { generation: this.generation, rows, total };
        return this.frame;
    }
}

function reached(offset: number, source: number, landing: number) {
    return (offset - landing) * Math.sign(landing - source) >= -1;
}
