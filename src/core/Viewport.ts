import type { DataSource } from "@/data-source";
import type { LayoutProps } from "@/hooks/useViewport";
import { isNative, isWeb } from "@/platform/host";
import type { AlwaysRenderConfig, ColumnWrapperStyle, DataSourceMutationBatch } from "@/types.base";
import { timestamp } from "@/utils/clock";
import { getOptions } from "@/utils/getOptions";
import { abs, finite, max, min } from "@/utils/math";
import { type Anchor, Geometry, inclusive, lastWhere, listLength, sameSizing } from "./Geometry";
import { diagnostics, differs } from "./validation";
import {
    applyShift,
    applyWindow,
    drawBounds,
    endHeld,
    measurementAnchor,
    type NativeSample,
    observeMotion,
    previousRows,
    reached,
    releaseRows,
    scrollLookahead,
    trimAfterJump,
    type WindowUpdate,
    windowBounds,
    windowOffsets,
} from "./window";

export function columnGap(style?: ColumnWrapperStyle) {
    return style?.columnGap ?? style?.gap ?? 0;
}

function geometryFor<T>(inputs: ListInputs<T>, previous?: Geometry<T>) {
    return inputs.layoutInternal?.(Geometry, inputs) ?? new Geometry(inputs, previous);
}

type ResizeReceipts = {
    record(offset: number): void;
    stale(offset: number, current: number, epsilon: number): boolean;
};
export type HeldAnchor = { key: string; index: number; receipts?: ResizeReceipts };

export interface ListInputs<T> extends LayoutProps<T> {
    layoutInternal?: {
        (Base: typeof Geometry<T>, inputs: ListInputs<T>): Geometry<T>;
        restore(
            store: Geometry<T>,
            candidates: Anchor[],
            held: HeldAnchor | undefined,
            fixed: boolean,
            resize: boolean,
        ): ResizeReceipts | undefined;
    };
    data?: readonly T[];
    dataSource?: DataSource<T>;
    synchronous?: boolean | "macos";
    estimateFromRows?: boolean | "visible";
    renderItem?: unknown;
    ItemSeparatorComponent?: unknown;
    cross?: number;
    ios?: boolean;
    native?: boolean;
    nativeAnchor?: boolean | "gesture" | (() => boolean);
    anchorOffset?: number;
    header?: number;
    footer?: number;
    insetStart?: number;
    insetEnd?: number;
    scrollInset?: number;
    /** Set while scrollInset includes the keyboard: the parts that were there before it opened. */
    restingInset?: number;
    neverLift?: boolean;
    /** The part of restingInset that adds to the anchored end space instead of sharing it. */
    fixedInset?: number;
    minimum?: number;
    outside?: number;
    insetTop?: number;
    inverted?: boolean;
}

export interface Row<T> {
    last: boolean;
    lastRow: boolean;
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

// Only a flush bottom alignment can share the end anchor.
export function bottomAlignedIndex(target?: number | IndexTarget) {
    const options = getOptions(target);
    if (options?.viewPosition === 1 && !options.viewOffset && !options.viewPositionFallback && options.index >= 0)
        return options.index;
}

export type Target = IndexTarget | { offset: number } | { end: true; viewOffset?: number };

export interface Frame<T> {
    correction?: number;
    generation: number;
    rows: Row<T>[];
    total: number;
}

export const endTarget = { end: true } as const;

type InputChange<T> = {
    inputs: ListInputs<T>;
    height: number;
    suppressFollow?: boolean;
    edit?: DataSourceMutationBatch;
};

export type Measurement<T> = [Pick<Row<T>, "key" | "fixed" | "index">, number];
type LayoutChange<T> = InputChange<T> | { frame: Frame<T>; measurements: Measurement<T>[] };

// Only a distant scroll prepares a window where its glide starts.
type Approach = { to?: number; start?: number; top?: number; bottom?: number };

type Update<T> =
    | LayoutChange<T>
    | { approach: Approach }
    | { refreshJump: true }
    | { target: Target }
    | { observed: number; nativeSize?: number; speed?: number }
    | WindowUpdate;

// A header pinned at `top` stops when its end reaches the following header.
export function stickyTravel<T>(store: Geometry<T>, index: number, following: number, top: number) {
    return following === Infinity ? following : store.offset(following) - top - store.size(index);
}

class StickyHeaders {
    last?: { index: number; top: number };
    readonly next = new Map<number, number>();
    readonly indices: number[];
    readonly sorted: boolean;
    constructor(
        readonly source: number[],
        readonly length: number,
    ) {
        const indices = source.filter((i) => Number.isInteger(i) && i >= 0 && i < length);
        this.indices = indices;
        this.sorted = indices.every((i, n) => !n || i > indices[n - 1]);
        indices.forEach((i, n) => this.next.set(i, indices[n + 1] ?? Infinity));
    }

    active<T>(store: Geometry<T>, offset: number) {
        return this.indices[this.at(store, offset)] ?? -1;
    }

    at<T>(store: Geometry<T>, offset: number) {
        const indices = this.indices;
        const started = (at: number) => store.offset(indices[at]) <= offset;
        let i = indices.length;
        if (this.sorted) return lastWhere(i, started);
        // In an unordered array the last eligible entry wins.
        while (i-- && !started(i));
        return i;
    }
}

function keepSize<T>(keep: ListInputs<T>["maintainVisibleContentPosition"]) {
    return keep !== false && getOptions(keep)?.size !== false;
}

function appends(edit: DataSourceMutationBatch, length: number) {
    return edit.operations.every((op) => op.type === "update" || (op.type === "splice" && op.index >= length));
}

function eachPin(pin: AlwaysRenderConfig, length: number, include: (id: number | string) => void) {
    for (let i = 0; i < min(pin.top ?? 0, length); i++) include(i);
    for (let i = 0; i < min(pin.bottom ?? 0, length); i++) include(length - 1 - i);
    pin.indices?.forEach(include);
    pin.keys?.forEach(include);
}

export class Viewport<T> {
    inputs!: ListInputs<T>;
    private revision?: number;
    // Imperative navigation can be batched with a parent data or layout update.
    request?: Target;
    split?: boolean;
    jump?: {
        // It replaced an animated scroll that native was still running.
        glide?: boolean;
        origin: number;
        reported?: number;
        sent: number[];
        start: number;
        step: number;
        waiting?: boolean;
    };
    // Writes that native can still apply after their jump was stopped. No page loads until native reports.
    late?: { held: boolean; sent: number[] };
    approach?: Approach;
    // The last direct native step between consecutive observed samples.
    private stride = 0;
    lastStep = 0;
    lastFastFlingAt = -Infinity;
    fling?: boolean;
    // A browser smooth scroll is in progress on web. A scroll write would cancel it.
    browserMotion?: boolean;
    endWrite?: boolean;
    confirmingEnd?: number;
    driven?: boolean;
    nativeEnd?: boolean;
    initialOffset?: number;
    deferred?: { growth: number; late?: boolean; observed?: number };
    // Undefined permits threshold-based following. False records an explicit interruption.
    intent?: boolean;
    nearEnd(growth = 0) {
        return (
            this.endOffset - this.scroll - growth <=
            max(1, this.height * (this.inputs?.maintainScrollAtEndThreshold ?? 0.1))
        );
    }
    animate?: Target;
    // A native animated scroll. The host reports when it lands or stops.
    glide?: { done(y?: number): void; to: number };
    // Until when a new list is still settling at its first position.
    opening?: number;
    // `jump` marks an end that the reader reached, not one that a caller asked for.
    landing?: { target: Target; expires: number; initial?: boolean; jump?: boolean };
    // An offset jump holds its offset until the rows it shows have measured. No row is in place before that.
    private aimed?: boolean;
    geometry = new Geometry<T>();
    height = 0;
    // The generation in which a scrollbar drag began, while it lasts.
    dragging?: number;
    forward?: boolean;
    nativeSize?: number;
    beforeShift?: number;
    shiftFrom?: number;
    // -1 stands for the row at the scroll offset, looked up only when a late layout needs it.
    overlap?: number;
    shift = 0;
    // A mounted host supplies a directional overscan budget and widens it after paint.
    drawLimit?: number;
    seek?: number;
    // The synchronous controller pins both windows until the physical scroll arrives.
    pin?: { source: number; destination: number; landing?: number; owns: boolean };
    // The last native window until a scroll sample, a jump or a change of coordinates.
    sample?: NativeSample;
    resample?: () => void;
    queuedEnd?: boolean;
    private allocated = 0;
    reserve?: number;
    // Native rows that left the window, by key. Each keeps its slot, content and position until reclaimed.
    readonly released = new Map<string, Row<T>>();
    // Empty slots by the type they last rendered.
    private spare = new Map<string | undefined, number[]>();
    lastItemKeys?: string[];
    dataLength = 0;
    get startsAtEnd() {
        const initial = this.inputs?.initialScrollIndex;
        return this.inputs?.initialScrollAtEnd || getOptions(initial)?.viewPosition === 1;
    }
    generation = 0;
    scroll = 0;
    frame: Frame<T> = { generation: 0, rows: [], total: 0 };

    elements = new Map<number, unknown>();
    activeStickyIndex = -1;
    headers?: StickyHeaders;
    keepsRight?: boolean;
    nativeSticky?: boolean;
    startBuffered = 0;
    endBuffered = -1;
    held?: HeldAnchor;
    // Smaller rows can commit before the host shrinks, when its old size still ends the list too early to keep the
    // visible row in place. Finish once the host reports its new size, unless the list scrolls first.
    cut?: { expires: number; index: number; scroll: number; within: number };
    leading = 0;
    space = 0;
    spaceReady?: boolean;
    /** The viewport height since the keyboard joined scrollInset, or -1 if it has changed. */
    liftHeight?: number;
    private resolveSpace() {
        const { anchoredEndSpace: config, insetEnd = 0, footer = 0 } = this.inputs;
        const g = this.geometry;
        const index = config?.anchorIndex ?? -1;
        this.spaceReady = index < g.length;
        if (index < 0) this.space = 0;
        if (!config || index < 0 || !this.spaceReady) return;
        let remaining = this.height - footer - insetEnd - (config.anchorOffset ?? 0);
        for (let i = index; i < g.length; i++) {
            g.resolve(i);
            const size = g.known(i);
            if (size === undefined) this.spaceReady = false;
            else remaining -= i === index ? min(size, max(0, config.anchorMaxSize ?? Infinity)) : size;
        }
        // Unknown rows may consume more space. Wait for measurements before growing the gap.
        this.space = max(0, this.spaceReady ? remaining : min(this.space, remaining));
    }
    get trailing() {
        return max(this.space, this.inputs?.scrollInset ?? 0);
    }
    get start() {
        const y = this.scroll - this.leading;
        const index = this.geometry.at(y);
        return y + this.height >= 0 && index < this.geometry.length ? index : -1;
    }
    get end() {
        return this.start < 0
            ? -1
            : this.geometry.lastAt(this.scroll + this.height - this.leading, this.scroll - this.leading);
    }
    content = 0;
    awaitingRows?: boolean;
    // Empty space above rows that align to the end.
    slack = 0;
    nativeInset?: number;
    // How far above zero the last scroll command asked to go, beyond any inset that native reports.
    overflow = 0;
    get distance() {
        return this.inputs.drawDistance ?? 250;
    }
    get atEnd() {
        return abs(this.scroll - this.endOffset) < 1;
    }
    // The offset that aligns the two ends, negative for content shorter than the viewport.
    get endOffset() {
        return this.frame.total - this.height;
    }
    get minOffset() {
        return isNative ? 0 - max(this.inputs?.insetTop || this.nativeInset || 0, this.overflow) : 0;
    }
    private resolveExtent() {
        const {
            header = 0,
            footer = 0,
            insetStart = 0,
            insetEnd = 0,
            alignItemsAtEnd,
            minimum = 0,
            outside = 0,
            restingInset,
            fixedInset = 0,
        } = this.inputs;
        const total = this.geometry.total + header + footer + insetStart + insetEnd + this.trailing;
        // The keyboard scrolls short content up. Shrinking the padding too would lift it twice.
        // Native drops part of that scroll if the list resizes meanwhile. Then the padding places the rows
        // until the keyboard closes.
        if (restingInset === undefined) this.liftHeight = undefined;
        else if (this.inputs.neverLift || this.liftHeight === undefined) this.liftHeight = this.height;
        else if (this.liftHeight !== this.height) this.liftHeight = -1;
        const lifted =
            this.liftHeight === this.height ? max(0, this.trailing - fixedInset - max(this.space, restingInset!)) : 0;
        this.slack = alignItemsAtEnd ? max(0, this.height + this.minOffset - total + lifted - outside) : 0;
        this.leading = header + insetStart + this.slack;
        this.content = total + this.slack;
        return max(minimum, this.content) + outside;
    }
    remember() {
        // Early rows can retain the geometry created before the host reported its size.
        this.geometry.history("save", this.revision, this.inputs?.cross);
    }

    reset(mode: "sizes" | "full" = "sizes") {
        if (!this.inputs) return this.frame;
        const { geometry: previous, start: index } = this;
        let target: Target = { offset: this.scroll };
        if (mode === "full") this.held = undefined;
        else if (this.inputs.maintainScrollAtEnd && this.endOffset - this.scroll <= 1) target = endTarget;
        else if (index >= 0)
            target = { index, viewOffset: this.leading + previous.offset(index) - this.scroll, viewPosition: 0 };
        previous.history("clear");
        this.geometry = geometryFor(this.inputs, mode === "sizes" ? previous : undefined);
        if (mode !== "full") this.geometry.inherit(previous, 0);
        this.generation++;
        this.pin = undefined;
        return this.update({ target });
    }
    positionAtIndex = (index: number) => this.geometry.offset(index);

    private itemType(item: T | undefined, index: number) {
        return item === undefined ? undefined : this.inputs.getItemType?.(item, index);
    }

    mutate(source: DataSource<T>, edit: DataSourceMutationBatch) {
        if (this.inputs?.dataSource !== source) return this.frame;
        if (this.revision !== edit.previousRevision) return this.relayout();
        // Content edits from any source rerender retained rows in place and keep every measurement.
        const { operations } = edit;
        if (operations.every((op) => op.type === "update" && op.layout === "preserve")) {
            this.revision = edit.revision;
            const { frame, released } = this;
            let changed = false;
            const refresh = (row: Row<T>) => {
                const { index } = row;
                if (!operations.some((op) => op.type === "update" && index >= op.index && index < op.index + op.count))
                    return row;
                changed = true;
                const item = source.getItem(index);
                return { ...row, item, type: this.itemType(item, index), version: edit.revision };
            };
            const rows = frame.rows.map(refresh);
            // Released native rows keep showing their item, so they update with it.
            if (isNative) for (const [key, row] of released) released.set(key, refresh(row));
            if (changed) this.frame = { ...frame, rows };
            return this.frame;
        }
        return this.relayout({ edit });
    }
    // Lay out the current inputs again, optionally after a source edit.
    relayout(options?: Pick<InputChange<T>, "edit" | "suppressFollow">) {
        return this.update({ height: this.height, inputs: this.inputs, ...options });
    }

    get followingEnd() {
        return !!this.deferred || (this.intent ?? this.nearEnd());
    }

    // Decide against the old layout. Only the position changes once new sizes are known.
    private shouldFollow(change: LayoutChange<T>, mode: ListInputs<T>["maintainScrollAtEnd"]) {
        const measured = "measurements" in change;
        // Data can arrive before a jump to the end has settled.
        if ((this.fling && (measured || !this.landing?.jump)) || this.approach !== undefined) return false;
        if (this.request || !this.inputs) return false;
        if (isNative && measured && this.endWrite) return true;
        if (!mode || !this.followingEnd) return false;
        const on = getOptions(mode)?.on;
        if (measured) return !on || on.itemLayout;
        if (change.suppressFollow || change.inputs.dataKey !== this.inputs.dataKey) return false;
        if (!on) return true;
        if (change.height !== this.height) return on.layout;
        const next = change.inputs;
        if (next.footer !== this.inputs.footer) return on.footerLayout;
        const ordinary = !!on.dataChange;
        const previous = this.geometry;
        if (on.dataAppend === undefined || on.dataAppend === ordinary || listLength(next) <= previous.length)
            return ordinary;
        const append = change.edit
            ? appends(change.edit, previous.length)
            : next.data &&
              this.inputs.data?.every(
                  (item, index) =>
                      previous.key(index, item) === (next.keyExtractor?.(next.data![index], index) ?? String(index)),
              );
        return append ? on.dataAppend : ordinary;
    }

    private get anchorFromEnd() {
        const { inputs } = this;
        const anchor = getOptions(inputs.maintainVisibleContentPosition)?.anchor;
        return (
            !inputs.anchorOffset && (anchor ? anchor === "end" : inputs.alignItemsAtEnd && inputs.maintainScrollAtEnd)
        );
    }

    private applyData(next: ListInputs<T>, replaced: boolean, edit?: DataSourceMutationBatch) {
        const previous = this.geometry;
        const before = this.inputs;
        const refilling =
            !previous.length && previous.measured && previous.sampled && next.estimateFromRows === "visible";
        const resized = !!before?.cross && before.cross !== next.cross;
        const gap = next.columnWrapperStyle;
        const columnsChanged = next.numColumns !== before?.numColumns;
        const dimensionsChanged =
            (replaced && !(refilling && next.keyExtractor)) ||
            columnsChanged ||
            (gap?.rowGap ?? gap?.gap ?? 0) !== previous.gap ||
            columnGap(gap) !== columnGap(before?.columnWrapperStyle) ||
            differs(before, next, ["horizontal"]);
        const layoutChanged = dimensionsChanged || before?.overrideItemLayout !== next.overrideItemLayout;
        const source = next.dataSource;
        const revision = source?.getRevision();
        // After a reset, keys can still locate the anchor.
        const reset = source !== before?.dataSource || (this.revision !== revision && !edit);
        const structural =
            !before ||
            reset ||
            this.revision !== revision ||
            replaced ||
            differs(before, next, ["data", "dataVersion"]) ||
            listLength(next) !== previous.length;
        if (structural || columnsChanged || before.keyExtractor !== next.keyExtractor) this.lastItemKeys = undefined;
        this.revision = revision;
        this.inputs = next;
        const layout = next.layoutInternal;
        const keep = next.maintainVisibleContentPosition;
        const keepSizes = keepSize(keep);
        if (!keepSizes && this.held?.receipts) this.held = undefined;
        if (
            !structural &&
            !layoutChanged &&
            (!resized || (!next.getFixedItemSize && previous.columns === 1)) &&
            next.getItemType === before.getItemType &&
            sameSizing(before, next)
        ) {
            if (resized) previous.reflow(next);
            return;
        }

        // New callback identities may refresh sizes without invalidating native preparation.
        if (structural) {
            this.generation++;
            this.opening = !previous.length || replaced ? timestamp() + 2000 : 0;
            if (isNative) {
                this.lastFastFlingAt = -Infinity;
                this.pin = this.seek = undefined;
            }
            if (replaced) this.forward = undefined;
        }
        const retainSample =
            (!replaced || refilling) &&
            previous.sampled &&
            before?.estimatedItemSize === next.estimatedItemSize &&
            next.estimateFromRows === "visible";

        const top = this.scroll - this.leading;
        const anchorIndex = this.visible;
        const config = getOptions(keep);
        const pinBottom =
            this.anchorFromEnd &&
            !(
                !config?.anchor &&
                next.native &&
                edit?.operations.every((op) => op.type === "splice" && op.index <= anchorIndex)
            );
        // When every visible key disappears, the next row can still hold the trailing edge in place.
        const boundary = top + this.height;
        const reflow = !!layout && (columnsChanged || resized) && keepSizes && top > 0;
        // Refreshed fixed sizes can move the rows on screen even when the data is the same.
        const refreshed = !structural && !layoutChanged && keepSizes;
        const keepData = (structural || !layout || keepSizes) && (keep === true || config?.data);
        const { held } = this;
        const candidates: Anchor[] = [];
        if (held && !(held.receipts && structural && keepData))
            candidates.push({ ...held, top: previous.offset(held.index) });
        else if (!replaced && (reflow || keepData || refreshed))
            for (const { index, key, item } of this.frame.rows) {
                if (index < anchorIndex) continue;
                const y = previous.offset(index);
                if (
                    (pinBottom ? y < boundary : y <= boundary) &&
                    config?.shouldRestorePosition?.(item!, index, before.data ?? []) !== false
                )
                    candidates.push({ index, key, top: y });
            }
        if (pinBottom) candidates.reverse();
        // Below a row taller than the viewport, the first leading edge can belong to a typing indicator.
        // Rows inserted above it would move the viewport past the end, and an animated follow would jump.
        else if (
            !next.anchorOffset &&
            (isNative || !this.followingEnd || !getOptions(next.maintainScrollAtEnd)?.animated)
        ) {
            // Allow a leading edge up to ten pixels above the viewport.
            const first = candidates.findIndex((row) => inclusive(row.top + 10) >= top);
            if (candidates[first]?.top < boundary) candidates.splice(0, first);
        }

        const { length } = previous;
        const repacked = resized || layoutChanged;
        const operations = edit?.operations;
        const edited = length > 0 && !!operations?.every((op) => op.type !== "reset");
        const reused = edited ? previous.edit(operations) : !resized && !dimensionsChanged && previous.reuse(next);
        const store = reused ? previous : geometryFor(next, retainSample ? previous : undefined);
        store.sampled = retainSample;
        const shift = edited ? 0 : store.length - length;
        if (!replaced) store.inherit(previous, shift, edited);
        const receipts = layout?.restore(store, candidates, held, structural && !keepData, reflow && !this.deferred);
        // Inline span callbacks can change identity without changing the grid.
        const preserve = reused || !repacked || (!resized && !dimensionsChanged && store.sameSpans(previous));
        let anchor = store.reconcile(previous, candidates, shift, preserve && !(source && reset));
        if (diagnostics && before)
            diagnostics.rebuild(
                this,
                before,
                !reset && !dimensionsChanged && !resized ? store.length : 0,
                preserve ? previous.samples : 0,
                reused,
            );
        // A batch can remove a held key and insert it elsewhere.
        if (!anchor && held && edited) {
            const index = store.index(held.key);
            if (index !== undefined) anchor = { index, prior: candidates[0] };
        }
        if (!edit && !reused && (structural || repacked))
            store.history(
                "restore",
                revision,
                next.cross || next.estimatedListSize?.[next.horizontal ? "height" : "width"],
            );
        store.learn();
        if (anchor) {
            const { index } = anchor;
            const prior = anchor.prior.index;
            if (isWeb && index > prior) this.beforeShift = this.frame.total;
            if (this.forward !== undefined) store.keep(previous, index);
            // After a prepend, a new row can occupy the old leading padding.
            // Keep the restored row as the measurement anchor until the next scroll.
            if (
                reflow ||
                (source && pinBottom) ||
                (!held && !next.anchorOffset && (prior > anchorIndex || (top < 0 && index > prior)))
            )
                this.overlap = index;
            if (source && index > prior && previous.measured) store.fill(index - 1);
            // The surviving candidate already carries the restored key, even after a fallback.
            if (held || receipts) this.held = { index, key: anchor.prior.key, receipts };

            if (
                structural &&
                config?.autoscrollToTopThreshold !== undefined &&
                this.scroll <= config.autoscrollToTopThreshold
            )
                this.animate = { offset: 0 };
        } else this.held = undefined;
        this.geometry = store;
        return anchor;
    }

    // Whether a row on screen, or any mounted row, still has an estimated size.
    needsRows(all?: boolean) {
        const { start, end, geometry } = this;
        return this.frame.rows.some(
            (row) => geometry.needsSize(row) && (all || (row.index >= start && row.index <= end)),
        );
    }

    // The row at the scroll offset.
    private get visible() {
        return this.geometry.at(this.scroll - this.leading + (this.inputs.anchorOffset ?? 0));
    }

    // Like a data change, skip rows that start more than ten pixels above the viewport when another row is on screen.
    private get resizeAnchor() {
        const { geometry, height, inputs, leading, scroll, visible } = this;
        if (inputs.anchorOffset) return visible;
        const top = scroll - leading;
        let next = visible;
        while (next < geometry.length && geometry.offset(next) < top - 10) next++;
        return next < geometry.length && geometry.offset(next) < top + height ? next : visible;
    }

    private measure(measurements: Measurement<T>[], anchor: number, follow?: boolean) {
        const { geometry, inputs, frame } = this;
        // After an absolute Android jump, first measurements can arrive from both windows.
        // Only resizes of already measured rows should move the destination.
        const absolute = isNative && this.seek !== undefined && !this.pin;
        const opening = this.forward === undefined;
        const mac = inputs.synchronous === "macos";
        const canHold = !this.pin && !this.held && this.seek === undefined;
        const grid = geometry.columns > 1;
        const gridAnchor = grid && !inputs.getFixedItemSize && !inputs.layoutInternal && canHold && !this.landing;
        // Outside macOS, learn the first screen before absorbing measurements from the buffer.
        const openingEnd =
            opening && follow && canHold && this.atEnd && !inputs.anchoredEndSpace && timestamp() < this.opening!;
        const holdEnd =
            openingEnd &&
            (mac
                ? !this.landing && inputs.showImmediately && inputs.initialScrollAtEnd
                : (gridAnchor || ((!isNative || inputs.synchronous === true) && geometry.sampled)) &&
                  (inputs.initialScrollAtEnd ||
                      bottomAlignedIndex(inputs.initialScrollIndex) === geometry.length - 1) &&
                  !this.needsRows());
        // Only opening estimates need the visible range from before this batch.
        const sample = !grid && inputs.estimateFromRows === "visible" && !geometry.sampled;
        let start = sample || (gridAnchor && openingEnd) ? this.start : -1;
        let end = sample ? this.end : -1;
        // A row touching only the trailing edge can be outside the mounted range at zero overscan.
        if (end > start && !frame.rows.some((row) => row.index === end)) end--;
        if (holdEnd) anchor = geometry.length;
        const oldTop = geometry.offset(anchor);
        let resized = 0;
        let resizedGrid = false;
        let changed: boolean | undefined;
        for (const [{ fixed, index, key }, size] of measurements) {
            if (fixed || !finite(size) || size < 0) continue;
            const known = geometry.known(index);
            // Revealing a row can require a commit even if it matched the estimate.
            if (
                known === undefined &&
                ((isNative && this.fillsFromEnd) ||
                    this.awaitingRows ||
                    inputs.experimental_hideItemsUntilMeasured ||
                    (inputs.anchoredEndSpace && index >= inputs.anchoredEndSpace.anchorIndex))
            )
                changed = true;
            if (known !== size)
                inputs.onItemSizeChanged?.({
                    index,
                    itemData: geometry.item(index)!,
                    itemKey: key,
                    previous: known ?? geometry.estimate,
                    size,
                });
            // A resize can change the maximum by less than the change to the cell.
            if (grid && known !== undefined && known !== size) resizedGrid = true;
            // Only a row before the anchor moves it.
            if (index < anchor) resized += size - (known ?? size);
            if (geometry.measure(index, size, key)) changed = true;
        }
        if (isNative && this.fillsFromEnd && geometry.length) {
            // These sizes moved the end. Learn from the rows that show there, so that a new estimate for the rows
            // above cannot move the end after the list is visible. One tall row can fill the screen.
            this.resolveSpace();
            end = geometry.length - 1;
            start = max(0, min(geometry.at(max(0, this.resolveExtent() - this.height - this.leading)), end - 1));
        }
        const learned = grid
            ? gridAnchor &&
              openingEnd &&
              !holdEnd &&
              !resizedGrid &&
              inputs.initialScrollAtEnd &&
              !this.needsRows() &&
              geometry.learnGridEnd(start, this.height)
            : geometry.learn(start, end, this.height, this.fillsFromEnd);
        if (!learned && !changed) return;
        if (grid && (!gridAnchor || resizedGrid)) return absolute ? resized : geometry.offset(anchor) - oldTop;
        if (holdEnd) geometry.holdTotal(oldTop + resized);
        else if (
            (!mac || (canHold && !this.landing && this.forward === false)) &&
            keepSize(inputs.maintainVisibleContentPosition) &&
            (!opening || (this.landing?.initial && !this.startsAtEnd))
        )
            geometry.hold(
                anchor,
                oldTop + resized,
                opening ? this.startBuffered : undefined,
                (this.landing?.target as IndexTarget)?.index,
            );
        return absolute ? resized : geometry.offset(anchor) - oldTop;
    }

    // Record host motion, returning true when the existing window still covers it.
    private observe(offset: number, end: number, event?: { nativeSize?: number; speed?: number }) {
        const { inputs, scroll, headers, pin, deferred, leading, height, geometry } = this;

        const delta = offset - scroll;
        if (!deferred) {
            // Before a glide leaves the end, the host can still report the end again, rounded up.
            if (isNative && this.glide && offset - this.glide.to > 1) this.intent = undefined;
            else if (delta > 0 && end - offset <= 1) this.intent = inputs.maintainScrollAtEnd ? true : undefined;
            // A report from before a prepend can move backward while a glide follows the end.
            else if (delta < 0 && this.intent && !(isNative && (this.glide || this.confirmingEnd === end))) {
                // Android can report keyboard motion before the smaller inset.
                if (!isNative || !this.driven || inputs.ios || end - offset > this.trailing + height)
                    this.intent = undefined;
            }
        }

        const local = offset - leading;
        if (abs(delta) > 1) {
            this.aimed = false;
        }
        if (event) {
            if (abs(delta) > 1) {
                if (this.held?.receipts) this.held = undefined;
                if (this.landing?.initial) this.landing = undefined;
            }
            this.stride = observeMotion(this, offset, delta, event.nativeSize, event.speed);
            if (this.scrollWithin(offset, true)) return true;
            if (!this.split && (isWeb || (!pin && (!headers || this.nativeSticky))) && offset >= 0 && offset <= end) {
                // Pinned and retained rows can sit outside the contiguous draw window.
                const { rows } = this.frame;
                const last = headers ? headers.last : rows.at(-1 - this.pins);
                const { top, bottom } = drawBounds(this, local);
                if (
                    last &&
                    bottom > last.top &&
                    (last.index === geometry.length - 1 || bottom <= geometry.offset(last.index + 1)) &&
                    (headers ? this.startBuffered : rows[0].index) === geometry.at(top) &&
                    (!headers || headers.active(geometry, local) === this.activeStickyIndex)
                ) {
                    if (headers) this.overlap = -1;
                    this.scroll = offset;
                    return true;
                }
            }
        } else if (!deferred) this.forward = delta > 0;
        // New fixed sizes above an overlapping window can move the surviving rows.
        // Leave overscroll to the native bounce.
        if (
            !pin &&
            offset >= this.minOffset &&
            offset <= end &&
            delta < height &&
            inputs.getFixedItemSize &&
            this.startBuffered >= 0 &&
            geometry.offset(this.startBuffered) < local + height
        ) {
            this.overlap = delta >= 0 ? geometry.at(local) : min(this.start, geometry.at(local + height - 0.001));
        }
        if (isNative && pin?.landing !== undefined && reached(offset, pin.source, pin.landing)) this.pin = undefined;
        return false;
    }

    update(change: Update<T>) {
        const input = "inputs" in change ? change : undefined;
        if (!this.inputs && !input) {
            if ("target" in change) this.request = change.target;
            return this.frame;
        }
        const measured = "measurements" in change ? change : undefined;
        const observed = "observed" in change ? change : undefined;
        if ("target" in change || (observed && abs(observed.observed - this.scroll) >= 1)) this.cut = undefined;
        const layout = input ?? measured;
        const refill = input && !input.edit && input.inputs === this.inputs;
        if (isNative && !observed && !measured) this.lastStep = this.stride = 0;
        const previous = this.geometry;
        const oldEnd = max(0, this.endOffset);
        const mode = (input?.inputs ?? this.inputs)?.maintainScrollAtEnd;
        const follow = layout && this.shouldFollow(layout, mode);
        if (isNative && (!mode || "target" in change)) this.queuedEnd = false;
        const priorLeading = this.leading;
        const priorHeader = this.inputs?.header;
        const priorStart = this.minOffset;
        const replaced = !!input && !!this.inputs && input.inputs.dataKey !== this.inputs.dataKey;
        let incoming = observed?.observed ?? this.scroll;
        let offset = incoming;
        let restored: number | undefined;
        let target = this.request;
        let sameData = false;
        // A window can arrive between a data change or scroll event and measurement of its new rows.
        const hostUpdate = isNative && "generation" in change;
        const windowUpdate = hostUpdate && "window" in change && !("prepare" in change);
        // Growth at the end must not move the screen before an animated follow starts.
        const visible = () => (measured && !follow ? this.resizeAnchor : this.visible);
        if (!measured && !hostUpdate) this.overlap = undefined;
        else if (this.overlap === -1 || (measured && this.overlap === this.visible)) this.overlap = visible();

        if (input) {
            const next = input.inputs;
            const before = this.inputs;
            if (
                this.landing?.initial &&
                !next.initialScrollAtEnd &&
                (input.edit || differs(before, next, ["data", "dataVersion"]))
            )
                this.landing = undefined;
            // New rows must not carry a reader who jumped to the end on to the new end.
            if (!follow && this.landing?.jump && listLength(next) > this.geometry.length) this.landing = undefined;
            if (replaced) {
                if (isNative) this.queuedEnd = this.nativeEnd = this.openedAtEnd = false;
                this.intent = this.deferred = this.beforeShift = this.animate = this.landing = this.held = undefined;
                offset = priorStart;
            }
            const { cut, generation } = this;
            const hostResized = input.height !== this.height;
            this.height = input.height;
            const anchor = this.applyData(next, replaced, input.edit);
            sameData = generation === this.generation;
            if (hostResized || !sameData) this.cut = undefined;
            const resume =
                hostResized && sameData && !!cut && abs(cut.scroll - incoming) < 1 && timestamp() < cut.expires;
            if (resume || anchor) {
                restored = resume ? cut.index : anchor!.index;
                const y = this.geometry.offset(restored);
                if (resume) offset = y + cut.within;
                // Subtract first, so a row that did not move leaves the offset exactly as it was.
                else offset += y - anchor!.prior.top;
                if (offset !== incoming) this.aimed = false;
                // A prepend moves the requested window with the rows while the gesture is active.
                if (isNative && this.sample && this.deferred) {
                    this.sample.generation = this.generation;
                    this.sample.offset += offset - incoming;
                }
            }
            if (!target && (!previous.length || replaced) && this.geometry.length) {
                const { initialScrollIndex: initial, initialScrollOffset: viewOffset } = next;
                if (next.initialScrollAtEnd) target = endTarget;
                else if (initial !== undefined)
                    target =
                        typeof initial === "number"
                            ? {
                                  index: initial,
                                  viewOffset,
                                  viewPosition: viewOffset === undefined && this.geometry.length > 1 ? undefined : 0,
                              }
                            : { viewPosition: 0, ...initial };
                else if (viewOffset !== undefined) {
                    this.initialOffset = viewOffset;
                    target = { offset: viewOffset };
                }
                if (target && !("offset" in target) && ("index" in target || !next.maintainScrollAtEnd))
                    this.landing = { expires: timestamp() + 2000, initial: true, target };
            }
        } else if (measured) {
            if (measured.frame !== this.frame) return this.frame;
            const bottom = offset + this.height - this.leading;
            const anchor =
                this.held?.index ??
                (this.anchorFromEnd && bottom > 0
                    ? previous.lastAt(bottom - 0.001)
                    : measurementAnchor(this, this.overlap ?? visible()));
            const landing = this.aimed && this.needsRows();
            const moved = this.measure(measured.measurements, anchor, follow);
            if (moved === undefined) return this.frame;
            // AppKit defers end following until the next frame. A second, top-row correction
            // would make a late report of the old end look like a reversal.
            if (
                (isNative || !this.browserMotion || this.held?.receipts) &&
                !this.fling &&
                !(isNative && (this.pin?.owns || (this.inputs.synchronous === "macos" && (this.pin || follow)))) &&
                anchor < previous.length &&
                (this.held || (!landing && keepSize(this.inputs.maintainVisibleContentPosition)))
            ) {
                if (isNative && this.seek !== undefined) this.seek += moved;
                offset += moved;
                if (isNative && this.sample) this.sample.offset += moved;
                restored = anchor;
            }
        } else if ((isNative && "approach" in change) || "target" in change) {
            this.beforeShift = this.initialOffset = undefined;
            if (isNative) {
                this.lastFastFlingAt = -Infinity;
                this.pin = this.seek = this.sample = undefined;
            }
            if (this.landing?.initial) this.landing = undefined;
            if (isNative && "approach" in change) {
                this.approach = change.approach;
                restored = this.overlap ??= this.start;
            } else target = (change as { target: Target }).target;
            this.aimed = target && "offset" in target;
        } else if (observed || hostUpdate) {
            if (hostUpdate) {
                // Count a host-confirmed offset as motion only once.
                const confirmed = applyWindow(this, change);
                if (confirmed === undefined) return this.frame;
                if (!windowUpdate) this.overlap = undefined;
                offset = incoming = confirmed;
            }
            if (observed || (windowUpdate && offset !== this.scroll)) {
                this.overlap = undefined;
                if (this.observe(offset, oldEnd, observed)) return this.frame;
            } else if (windowUpdate && this.deferred && this.inputs.getFixedItemSize) {
                // A wider buffer can reveal new sizes before the next scroll event.
                this.overlap ??= this.start;
            }
            restored = this.overlap;
        }

        const { geometry: store, inputs, height, minOffset } = this;
        // UIKit keeps its offset when the top inset changes, which leaves a list at its start under the inset.
        if (isNative && input && !this.deferred && abs(offset - priorStart) < 1) offset += minOffset - priorStart;
        if (layout) this.resolveSpace();
        const layoutRevision = store.revision;
        const total = this.resolveExtent();
        if (input && !replaced && this.scroll > 0 && previous.length && this.scroll >= priorLeading && !target) {
            if (priorHeader === inputs.header || keepSize(inputs.maintainVisibleContentPosition))
                offset += this.leading - priorLeading;
        }
        // An opening end target must not scroll into keyboard space when lifting is disabled.
        if (inputs.neverLift && this.landing?.initial && "end" in this.landing.target) this.landing = undefined;
        if (layout && this.landing && !(isNative && this.landing.initial && this.pin?.owns)) {
            if (timestamp() < this.landing.expires) target ??= this.landing.target;
            else this.landing = undefined;
        }
        if (target && "end" in target && inputs.getFixedItemSize && !inputs.dataSource) {
            // A taller row just above the final viewport can shift the end beyond the mounted content.
            for (let i = max(store.length - 20, 0); i < store.length; i++) store.resolve(i);
        }
        if (target) offset = this.destination(target);
        if (
            inputs.dataSource &&
            store.measured &&
            abs(offset - minOffset) <= 1 &&
            ((target && this.scroll > minOffset + 1) ||
                (observed && this.scroll - offset > height && abs((observed.nativeSize ?? 0) - total) < 0.5))
        )
            store.fill(0, drawBounds(this, offset - this.leading).bottom);
        let anchorEnd = false;
        if (follow && !target && !this.animate && (!this.pin || inputs.synchronous)) {
            const end = total - height;
            if (isNative && this.deferred) {
                // The anchor may already have absorbed part of the growth during a drag.
                this.deferred.growth = max(0, this.deferred.growth + end - oldEnd - (offset - this.scroll));
            } else if (isNative && end > offset && (inputs.synchronous === "macos" || endHeld(this))) {
                // A scrollbar jump or native animation can still leave the end without a drag.
                this.queuedEnd = true;
            } else if (
                end > offset &&
                (isNative && timestamp() < this.opening! ? undefined : getOptions(mode)?.animated)
            ) {
                this.animate = endTarget;
            } else {
                target = endTarget;
                // Android clamps a shrinking extent itself. Grow the anchor in the same
                // Fabric commit as the rows instead of waiting for onContentSizeChange.
                anchorEnd =
                    isNative && !!(this.nativeEnd || this.openedAtEnd) && end > incoming && (!!measured || !!input);
            }
        }
        // A delayed measurement or buffer expansion can run after UIKit has moved again.
        if (isNative && (measured || refill) && !target && !this.pin && offset === incoming) this.resample?.();
        // Rows above can still measure after an Android opening is revealed at its end.
        if (isNative && this.openedAtEnd && measured && !this.deferred && oldEnd - incoming <= 1) {
            const end = total - height;
            anchorEnd ||= end > incoming && (target ? "end" in target : end - offset <= 1);
        }
        let changeToPublish = input;
        // A fixed-size callback can move the end while discovering rows in this window.
        for (;;) {
            const extent = store.revision === layoutRevision ? total : this.resolveExtent();
            const end = max(minOffset, extent - height);
            // Raw offsets can reach native zero. Row alignment excludes blank space added by a minimum size.
            let limit = max(0, end);
            if (target && "index" in target) limit = this.content + (inputs.outside ?? 0) - height;
            else if (target && "end" in target) offset = end - (target.viewOffset ?? 0);
            this.scroll = max(minOffset, min(offset, limit));
            const revision = store.revision;
            const anchor = restored !== undefined && !target ? store.offset(restored) : undefined;
            if (sameData && anchor !== undefined && offset > this.scroll)
                this.cut = {
                    expires: timestamp() + 500,
                    index: restored!,
                    scroll: this.scroll,
                    within: offset - anchor,
                };
            const frame = this.publish(
                extent,
                end,
                changeToPublish,
                !!measured && this.scroll === incoming,
                !target && (observed ? this.scroll === incoming : "window" in change),
            );
            changeToPublish = undefined;
            // An array samples its first rows. A source can only use the rows this window already read.
            if (inputs.dataSource && this.forward === undefined) store.learn(this.start, this.end, height);
            if (revision === store.revision) {
                if (isNative && this.scroll !== incoming) {
                    if (inputs.ios && measured && !target) frame.correction = this.scroll;
                    const { shift } = this;
                    if (inputs.nativeAnchor) applyShift(this, incoming, anchorEnd, anchor !== undefined, !!input);
                    // A separate write has to land before the anchor can move from the end again.
                    if (this.scroll > incoming && this.shift === shift) this.openedAtEnd = false;
                }
                if (target) this.intent = mode && end - this.scroll <= 1 ? true : undefined;
                return frame;
            }
            // Fixed rows discovered above the anchor change its new position during this pass.
            if (target && "index" in target) offset = this.destination(target);
            else if (anchor !== undefined) {
                if (this.forward !== undefined && inputs.synchronous !== "macos") store.hold(restored!, anchor);
                const moved = store.offset(restored!) - anchor;
                offset += moved;
                if (isNative && this.sample) this.sample.offset += moved;
            }
        }
    }

    destination(target: Target) {
        const store = this.geometry;
        if ("offset" in target) return target.offset;
        if ("end" in target) return max(this.minOffset, this.endOffset) - (target.viewOffset ?? 0);
        if (!store.length) return 0;
        const index = max(0, min(Math.trunc(target.index), store.length - 1));
        store.resolveRows(index, this.landing?.initial);
        const space = this.height - store.size(index);
        const fallback = target.viewPositionFallback;
        const alignment =
            space < 0 && fallback ? +(fallback === "end") : (target.viewPosition ?? +(index === store.length - 1));
        // Initial bottom alignment leaves room for padding and a footer that may measure later.
        const implicitOffset =
            this.landing?.initial && this.landing.target === target && alignment === 1 && !fallback
                ? -(this.inputs.insetEnd ?? 0) - (this.inputs.footer ?? 0)
                : 0;
        return this.leading + store.offset(index) - alignment * space - (target.viewOffset ?? implicitOffset);
    }

    refresh() {
        this.frame = { ...this.frame };
        return this.frame;
    }

    fillsFromEnd?: boolean;
    // An Android opening was revealed at its end and the reader has not moved it yet.
    openedAtEnd?: boolean;
    // Pin-only rows follow the regular window and sticky headers. Keep the frame if
    // every requested row is mounted and every extra row still has a reason to stay.
    private pins = 0;
    pinsFit(pin?: AlwaysRenderConfig) {
        if (!pin) return !this.pins;
        const { rows } = this.frame;
        const wanted = new Set<number | string>();
        eachPin(pin, this.geometry.length, (id) => wanted.add(id));
        return (
            rows.every(({ index, key }, i) => {
                const byIndex = wanted.delete(index);
                return wanted.delete(key) || byIndex || i < rows.length - this.pins;
            }) && !wanted.size
        );
    }

    scrollWithin(offset: number, observed = false) {
        const { inputs, height, scroll, drawLimit, distance, headers } = this;
        const { rows, total } = this.frame;
        const step = abs(offset - scroll);
        if (
            rows.length === this.pins ||
            this.split ||
            step >= distance ||
            (observed && (drawLimit !== Infinity || (isNative && (inputs.numColumns ?? 1) > 1))) ||
            // The fallback moves the header in JS. Small native buffers need the full directional lead.
            (headers &&
                (!observed ||
                    inputs.horizontal ||
                    (isNative && (!this.nativeSticky || distance <= 2 * this.geometry.estimate)))) ||
            (!observed && inputs.alwaysRender) ||
            this.pin ||
            this.landing ||
            this.fling ||
            this.initialOffset !== undefined ||
            offset < 0 ||
            offset + height > total ||
            offset === scroll
        )
            return false;
        const first = rows[0],
            last = headers ? headers.last : rows.at(-1 - this.pins);
        const top = offset - this.leading;
        // The host can advance another step before replacement rows commit.
        // Keep the full margin ahead of pinned rows and sticky section transitions.
        const margin = observed
            ? max(inputs.alwaysRender || headers ? distance : distance / 2, step + this.stride, scrollLookahead(this))
            : min(distance, drawLimit ?? Infinity) / 2;
        if (
            !last ||
            top < first.top + (offset < scroll ? margin : 0) ||
            top + height + (offset > scroll ? margin : 0) > last.top + this.geometry.size(last.index) ||
            (headers && headers.active(this.geometry, top) !== this.activeStickyIndex)
        )
            return false;
        // A delayed measurement above the reused window still needs native compensation.
        this.overlap = -1;
        this.cut = undefined;
        this.scroll = offset;
        if (!observed) this.intent = inputs.maintainScrollAtEnd && total - offset - height <= 1 ? true : undefined;
        return true;
    }

    bounds(offset: number, buffer: number) {
        const { inputs, height, drawLimit } = this;
        let top = offset - buffer;
        let bottom = offset + height + buffer;
        if (isNative && inputs.horizontal && inputs.getFixedItemSize && !offset) return { bottom, top };
        if (drawLimit !== undefined && buffer > 0) {
            const bias = (this.forward ?? offset < max(50, buffer)) ? buffer / 2 : -buffer / 2;
            top += bias;
            bottom += bias;
            if (isNative) {
                if (this.forward) bottom += this.stride;
                else top -= this.stride;
            }
            // Once the first rows paint, use each step's unused leading buffer at the end.
            if (top < 0 && drawLimit > 50 && this.distance > 50)
                bottom = max(bottom, height + 2 * buffer + (inputs.estimatedItemSize ?? 0) + 0.001);
        }
        return { bottom, top };
    }

    private publish(
        total: number,
        end: number,
        change: InputChange<T> | undefined,
        measured: boolean,
        observed: boolean,
    ) {
        const { height, jump, inputs, leading, frame: previous } = this;
        const approach = this.approach?.start;
        const windows = windowOffsets(this);
        const scroll = windows[0];
        const edit = change?.edit;
        const { alwaysRender: pin, stickyHeaderIndices: sticky, stickyHeaderConfig, layoutInternal: layout } = inputs;
        const store = this.geometry;
        const { columns } = store;
        const rows: Row<T>[] = [];
        // Scrolling and measurement keep the item and its slot. Sticky rows can change role in place.
        const reuse = !change && previous.generation === this.generation;
        let retainedCount = 0;
        let added = false;
        const forward = this.forward ?? !this.startsAtEnd;
        // Slots are a stack. List rows in reverse of the order we'll assign them.
        const available = previousRows(previous.rows, reuse, forward, !layout && !pin && !sticky?.length);
        const released = this.released;
        const pool =
            isNative && inputs.synchronous === true && !inputs.ios
                ? previous.rows.length + released.size
                : this.allocated;
        const append = (index: number, y: number) => {
            const retained = reuse && available.get(index);
            if (retained) {
                available.delete(index);
                const left = layout ? store.left(index) : retained.left;
                const same = left === retained.left && !retained.sticky && abs(retained.top - y) < 1e-7;
                retainedCount += +same;
                rows.push(same ? retained : { ...retained, left, sticky: undefined, top: y });
                return;
            }
            added = true;
            const item = store.item(index);
            const key = store.key(index, item, true);
            // A released row that returns keeps its slot and mounted content.
            const prior = available.get(key) ?? (isNative ? released.get(key) : undefined);
            if (prior && !available.delete(key)) released.delete(key);
            const row = this.describe(index, y, item, key, prior, edit);
            // The key shows in one place. Its old slot holds nothing it can reuse.
            if (prior && row.slot < 0) this.discard(prior.slot, prior.type);
            rows.push(row);
        };
        if (!sticky?.length) this.headers = undefined;
        else if (this.headers?.source !== sticky || this.headers.length !== store.length)
            this.headers = new StickyHeaders(sticky, store.length);
        const headers = this.headers;
        // Pages can arrive before the web buffer expands again after a large scroll step.
        const retainAdjacent =
            (isNative
                ? reuse && inputs.recycleItems
                : !headers && (reuse || (edit ? edit.operations.every((op) => op.type === "update") : this.fling))) &&
            columns === 1 &&
            !pin &&
            (isWeb || (!this.split && windows.length === 1));
        // A split frame can have a gap even when its first and last rows cover the new bounds.
        this.split = !!layout || (isNative && windows.length > 1);
        if (isNative) windows.sort((a, b) => a - b);
        let through = -1;
        for (const start of windows) {
            const { top, bottom } = windowBounds(this, start, scroll, end, measured, pool);
            let first = store.at(top);
            // The first measurement of an appended message can pull this row back into the buffer.
            if (
                edit &&
                inputs.maintainScrollAtEnd &&
                scroll === end &&
                !pin &&
                !headers &&
                first > 0 &&
                first === this.startBuffered + 1 &&
                columns === 1 &&
                store.length > edit.previousLength &&
                appends(edit, edit.previousLength)
            )
                first--;
            if (start === scroll) {
                // A command can move the list away from its end before it shows.
                if (isNative && this.fillsFromEnd && columns === 1 && end - scroll <= 1) first = fillFromEnd(this, top);
                const empty = first >= store.length;
                this.startBuffered = empty ? -1 : first;
                this.endBuffered = empty ? -1 : store.lastAt(bottom, top);
            }
            store.visit(max(through + 1, first), bottom, append, top, rows);
            through = rows.at(-1)?.index ?? through;
        }
        const first = rows[0]?.index;
        const previousSticky = this.activeStickyIndex;
        this.activeStickyIndex = -1;
        const mounted = pin || headers ? new Set(rows.map((row) => row.index)) : undefined;
        this.pins = 0;
        if (mounted) {
            const include = (value: number | undefined) => {
                const i = value!;
                if (!Number.isInteger(i) || i < 0 || i >= store.length || mounted.has(i)) return;
                mounted.add(i);
                append(i, store.offset(i));
            };
            if (headers) {
                headers.last = rows.at(-1);
                // The preceding header may have a different height from its estimate.
                // Resolve the pair even when a fling skipped the entire section.
                for (const y of windows) {
                    if (isNative && !jump && !this.late && y !== scroll && y !== approach) continue;
                    const pos = headers.at(store, y - leading);
                    if (pos < 0) continue;
                    const current = headers.indices[pos];
                    if (isWeb || y !== approach) include(headers.indices[pos - 1]);
                    include(current);
                    if (isWeb || y === scroll) {
                        this.activeStickyIndex = current;
                    }
                }
            }
            const current = this.activeStickyIndex;
            if (pin) {
                const base = rows.length;
                eachPin(pin, store.length, (id) => include(typeof id === "string" ? store.index(id) : id));
                this.pins = rows.length - base;
            }
            if (current >= 0 && !this.nativeSticky) {
                const i = rows.findIndex((entry) => entry.index === current);
                rows[i] = { ...rows[i], sticky: true };
                // Only the native fallback positions the active header on each scroll.
                if (isNative)
                    rows[i].top = min(
                        scroll + (stickyHeaderConfig?.offset ?? 0) - leading,
                        stickyTravel(store, current, headers!.next.get(current)!, 0),
                    );
            }
        }
        // Keep adjacent rows in spare slots. An animated scroll can also keep its
        // source as it mounts the destination, bounded to one buffered viewport.
        if (retainAdjacent && first !== undefined) {
            const start = min(scroll - leading, store.total - height);
            const distance = this.distance;
            const limit = distance > 0 ? height + 2 * distance : 0;
            const capacity = this.fling ? max(pool, rows.length * 2) : pool;
            for (const step of forward ? [-1, 1] : [1, -1]) {
                let index = step < 0 ? first : through;
                if (rows.length >= capacity) break;
                if (step < 0) rows.reverse();
                while (rows.length < capacity) {
                    index += step;
                    if (mounted?.has(index)) continue;
                    if (index < 0 || index >= store.length || !available.get(reuse ? index : store.key(index))) break;
                    const top = store.offset(index);
                    if (top < start - limit || top >= start + height + limit) break;
                    append(index, top);
                }
                if (step < 0) rows.reverse();
            }
        }
        // Recycled views are ordered by slot. A row can leave the buffer but
        // stay mounted unchanged, even if its position in this array changes.
        if (
            observed &&
            (retainAdjacent || layout) &&
            (!headers || this.nativeSticky) &&
            previousSticky === this.activeStickyIndex &&
            total === previous.total &&
            retainedCount === rows.length &&
            rows.length === previous.rows.length &&
            rows[0] === previous.rows[0]
        )
            return previous;

        // A resize can reposition every row without releasing or assigning a single slot.
        if (isNative || added || rows.length !== previous.rows.length) {
            const free = new Map<string | undefined, number[]>();
            const reclaim = releaseRows(this, available, (row) => this.discard(row.slot, row.type, free), reuse, edit);
            // Reanimated can still be moving the outgoing view. Give it a render without a row
            // before assigning the slot to another key, as the original container pool does.
            const immediate =
                isNative && inputs.recycleItems && inputs.hasItemLayoutAnimationInternal ? undefined : free;
            let next = this.allocated;
            // Give every incoming row a chance to reuse its own type before another type takes its slot.
            let unmatched: Row<T>[] | undefined;
            for (const row of forward ? rows : [...rows].reverse()) {
                if (row.slot >= 0) continue;
                const slot =
                    immediate?.get(row.type)?.pop() ?? (isNative ? reclaim!(row.type) : this.take(row.type, true));
                if (slot !== undefined) row.slot = slot;
                else if (isNative && reuse && this.released.size) {
                    unmatched ??= [];
                    unmatched.push(row);
                } else row.slot = next++;
            }
            if (unmatched) {
                for (const row of unmatched) row.slot = reclaim!(row.type, true) ?? next++;
            }
            free.forEach((unused, type) => unused.forEach((slot) => this.discard(slot, type)));
            if (isNative && !this.split) trimAfterJump(this, rows.length);
            this.allocated = next;
        }
        this.frame = { generation: this.generation, rows, total };
        return this.frame;
    }

    describe(
        index: number,
        y: number,
        item: T | undefined,
        key: string,
        prior: Row<T> | undefined,
        edit?: DataSourceMutationBatch,
    ): Row<T> {
        const { data, itemsAreEqual } = this.inputs;
        const store = this.geometry;
        const { columns } = store;
        const type = this.itemType(item, index);
        const last = index >= store.length - columns;
        const old = prior?.item;
        if (old !== undefined && item !== undefined && data && itemsAreEqual?.(old, item, index, data)) item = old;
        return {
            fixed: store.resolve(index, item, type ?? ""),
            index,
            item,
            key,
            last,
            // The final physical row can contain fewer items than the other rows.
            lastRow: columns > 1 ? store.row(index) === store.row(store.length - 1) : last,
            left: store.left(index),
            slot: prior && type === prior.type ? prior.slot : -1,
            top: y,
            type,
            version: edit && prior && !(store.relocate?.(prior.index)! >= 0) ? edit.revision : prior?.version,
            width: columns > 1 ? `${(store.span(index) * 100) / columns}%` : "100%",
        };
    }

    // An empty slot by the type it last rendered. Its next row renders from scratch.
    discard(slot: number, type: string | undefined, pool = this.spare) {
        if (!pool.get(type)?.push(slot)) pool.set(type, [slot]);
    }

    take(type: string | undefined, fallback = false) {
        const { spare } = this;
        if (fallback && !spare.has(type)) type = spare.keys().next().value;
        const slots = spare.get(type);
        const slot = slots?.pop();
        if (!slots?.length) spare.delete(type);
        return slot;
    }
}

// A low estimate would mount many tall rows that never show. While the end is hidden, fill up from the last row
// by the sizes measured so far. Each pass adds at most as many rows as have a size, and one row of each new
// type for each type that has one.
function fillFromEnd<T>({ geometry: store, inputs }: Viewport<T>, top: number) {
    const types = new Map<string, { count: number; sum: number }>();
    const added = new Set<string>();
    let first = store.length;
    let count = 0;
    let pending = 0;
    let sum = 0;
    let filled = -store.gap;
    while (first > 0 && filled < store.total - top) {
        const index = first - 1;
        store.resolve(index);
        let size = store.known(index);
        const item = inputs.getItemType && store.item(index);
        const type = (item !== undefined && inputs.getItemType?.(item, index)) || "default";
        const kind = types.get(type);
        if (size === undefined) {
            if (pending && (pending >= count || (!kind && (added.has(type) || added.size >= types.size)))) break;
            if (!kind) added.add(type);
            pending++;
            size = kind ? kind.sum / kind.count : count ? sum / count : store.estimate;
        } else if (!pending) {
            if (kind) {
                kind.count++;
                kind.sum += size;
            } else types.set(type, { count: 1, sum: size });
            count++;
            sum += size;
        }
        filled += size + store.gap;
        first = index;
    }
    return first;
}
