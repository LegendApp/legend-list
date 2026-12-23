import { transformIndex } from "@/core/transformIndex";
import type { DataSource } from "@/data-source";
import type {
    AlwaysRenderConfig,
    AnchoredEndSpaceConfig,
    ColumnWrapperStyle,
    DataSourceMutationBatch,
    MaintainScrollAtEndOptions,
    MaintainVisibleContentPositionConfig,
    StickyHeaderConfig,
} from "@/types.base";
import type { CollectionChange } from "@/types.internal";
import { timestamp } from "./clock";
import { Geometry, listLength, sameSizing } from "./Geometry";
import { getOptions } from "./getOptions";
import { isNative } from "./host";
import { abs, finite, max, min } from "./math";
import {
    applyShift,
    applyWindow,
    drawBounds,
    endHeld,
    measurementAnchor,
    type NativeSample,
    observeMotion,
    reached,
    releaseRows,
    scrollLookahead,
    trimAfterJump,
    type WindowUpdate,
    windowBounds,
    windowOffsets,
} from "./window";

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
    ios?: boolean;
    native?: boolean;
    recycleItems?: boolean;
    positionComponentInternal?: unknown;
    hasItemLayoutAnimationInternal?: boolean;
    nativeAnchor?: boolean | "gesture";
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

export type Target = IndexTarget | { offset: number } | { end: true; viewOffset?: number };

export interface Frame<T> {
    measurementCorrection?: number;
    generation: number;
    rows: Row<T>[];
    total: number;
}

const endTarget = { end: true } as const;

type InputChange<T> = { inputs: ListInputs<T>; height: number; suppressFollow?: boolean; edit?: CollectionChange };

export type Measurement<T> = [Pick<Row<T>, "key" | "fixed" | "index">, number];
type LayoutChange<T> = InputChange<T> | { frame: Frame<T>; measurements: Measurement<T>[] };

type Approach = { start: number; top: number; bottom: number };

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

function keepSize<T>(keep: ListInputs<T>["maintainVisibleContentPosition"]) {
    return keep !== false && getOptions(keep)?.size !== false;
}

function appends(edit: CollectionChange, length: number) {
    return edit.operations.every((op) => op.type === "splice" && op.index >= length);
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
    jump?: { origin: number; reported?: number; sent: number[]; start: number; waitingForSize?: boolean };
    approach?: Approach;
    // The last direct native step between consecutive observed samples.
    private stride = 0;
    lastStep = 0;
    lastFastFlingAt = -Infinity;
    fling?: boolean;
    // A browser smooth scroll is in progress on web. A scroll write would cancel it.
    browserMotion?: boolean;
    endWrite?: boolean;
    nativeEnd?: boolean;
    initialOffset?: number;
    deferred?: { growth: number; observed?: number };
    // Undefined permits threshold-based following. False records an explicit interruption.
    intent?: boolean;
    nearEnd(growth = 0) {
        return (
            this.endOffset - this.scroll - growth <=
            max(1, this.height * (this.inputs?.maintainScrollAtEndThreshold ?? 0.1))
        );
    }
    animate?: Target;
    landing?: { target: Target; expires: number; initial?: boolean };
    geometry = new Geometry<T>();
    height = 0;
    dragGeneration?: number;
    forward?: boolean;
    nativeSize?: number;
    beforePrepend?: number;
    overlap?: number;
    shift = 0;
    // A mounted host supplies a directional overscan budget and widens it after paint.
    drawLimit?: number;
    seek?: number;
    trackSeek(offset: number) {
        if (!this.pin && this.seek !== undefined && abs(offset - this.seek) > 1) this.seek = undefined;
    }
    // The synchronous controller pins both windows until the physical scroll arrives.
    pin?: { source: number; destination: number; landing?: number; ownsOffset: boolean };
    // The last native window until a scroll sample, a jump or a change of coordinates.
    sample?: NativeSample;
    refreshSample?: () => void;
    queuedEnd?: boolean;
    private allocated = 0;
    commandPool?: number;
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
    nativeSticky?: boolean;
    // Only the native fallback positions the active header on each scroll.
    get hostSticky() {
        return !isNative || this.nativeSticky;
    }
    startBuffered = 0;
    endBuffered = -1;
    held?: { key: string; index: number };
    leading = 0;
    space = 0;
    spaceReady?: boolean;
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
            else remaining -= i === index ? min(size, max(0, config.anchorMaxSize ?? Infinity)) : size;
        }
        // Unknown rows may consume more space. Wait for measurements before growing the gap.
        this.space = max(0, this.spaceReady ? remaining : min(this.space, remaining));
    }
    get trailing() {
        return max(this.space, this.inputs?.scrollInset ?? 0);
    }
    get start() {
        const index = this.geometry.at(this.scroll - this.leading);
        return index < this.geometry.length && this.positionAtIndex(index) <= this.scroll + this.height - this.leading
            ? index
            : -1;
    }
    get end() {
        return this.start < 0 ? -1 : this.geometry.lastAt(this.scroll + this.height - this.leading);
    }
    content = 0;
    awaitingRows?: boolean;
    nativeInset?: number;
    // The offset that aligns the two ends, negative for content shorter than the viewport.
    get distance() {
        return this.inputs.drawDistance ?? 250;
    }
    get atEnd() {
        return abs(this.scroll - this.endOffset) < 1;
    }
    get endOffset() {
        return this.frame.total - this.height;
    }
    get minOffset() {
        if (!isNative) return 0;
        return 0 - (this.inputs?.insetTop || this.nativeInset || 0);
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
        } = this.inputs ?? {};
        const total = this.geometry.total + header + footer + insetStart + insetEnd + this.trailing;
        const pad = alignItemsAtEnd ? max(0, this.height - total - outside) : 0;
        this.leading = header + insetStart + pad;
        this.content = total + pad;
        return max(minimum, this.content) + outside;
    }
    remember() {
        this.geometry.remember();
    }

    reset(mode: "sizes" | "full" = "sizes") {
        if (!this.inputs) return this.frame;
        const previous = this.geometry;
        const index = this.start;
        let target: Target = { offset: this.scroll };
        if (mode === "full") this.held = undefined;
        else if (this.inputs.maintainScrollAtEnd && this.endOffset - this.scroll <= 1) target = endTarget;
        else if (index >= 0)
            target = { index, viewOffset: this.leading + previous.offset(index) - this.scroll, viewPosition: 0 };
        previous.forget();
        this.geometry = new Geometry(
            mode === "full" ? this.inputs : { ...this.inputs, estimatedItemSize: previous.estimate },
        );
        this.geometry.inherit(previous, 0);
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
        if (this.revision !== edit.previousRevision) return this.update({ height: this.height, inputs: this.inputs });
        // Content edits from any source rerender retained rows in place and keep every measurement.
        const { operations } = edit;
        if (operations.every((op) => op.type === "update" && op.layout === "preserve")) {
            this.revision = edit.revision;
            let rows: Row<T>[] | undefined;
            const frame = this.frame;
            const refresh = (row: Row<T>) => {
                if (
                    !operations.some(
                        (op) => op.type === "update" && row.index - op.index >= 0 && row.index - op.index < op.count,
                    )
                )
                    return;
                const item = source.getItem(row.index);
                return { ...row, item, type: this.itemType(item, row.index), version: edit.revision };
            };
            for (let i = 0; i < frame.rows.length; i++) {
                const row = refresh(frame.rows[i]);
                if (!row) continue;
                rows ??= frame.rows.slice();
                rows[i] = row;
            }
            // Released native rows keep showing their item, so they update with it.
            for (const prior of isNative ? this.released.values() : []) {
                const row = refresh(prior);
                if (!row) continue;
                this.released.set(row.key, row);
                rows ??= frame.rows.slice();
            }
            if (rows) this.frame = { ...frame, rows };
            return this.frame;
        }
        // Apply each edit in order to find the new position of a retained row.
        const relocate: CollectionChange["relocate"] = operations.some((op) => op.type === "reset")
            ? undefined
            : (index, purpose) => {
                  for (const op of operations) {
                      if (
                          purpose === "render" &&
                          op.type === "update" &&
                          index >= op.index &&
                          index < op.index + op.count
                      )
                          return -1;
                      index = transformIndex(index, op, purpose !== "anchor");
                      if (index < 0) break;
                  }
                  return index;
              };
        return this.update({ edit: { ...edit, relocate }, height: this.height, inputs: this.inputs });
    }

    get followingEnd() {
        return !!this.deferred || (this.intent ?? this.nearEnd());
    }

    // Decide against the old layout. Only the position changes once new sizes are known.
    private shouldFollow(change: LayoutChange<T>, mode: ListInputs<T>["maintainScrollAtEnd"]) {
        if (this.fling || this.approach !== undefined || this.request || !this.inputs) return false;
        if ("measurements" in change && this.endWrite) return true;
        if (!mode || !this.followingEnd) return false;
        const on = getOptions(mode)?.on;
        if ("measurements" in change) return !on || !!on.itemLayout;
        if (change.suppressFollow || change.inputs.dataKey !== this.inputs.dataKey) return false;
        if (!on) return true;
        if (change.height !== this.height) return !!on.layout;
        const next = change.inputs;
        if (next.footer !== this.inputs.footer) return !!on.footerLayout;
        const ordinary = !!on.dataChange;
        const previous = this.geometry;
        if (on.dataAppend === undefined || on.dataAppend === ordinary || listLength(next) <= previous.length)
            return ordinary;
        const append = change.edit
            ? change.edit.operations.every(
                  (op) => op.type === "update" || (op.type === "splice" && op.index >= previous.length),
              )
            : next.data &&
              this.inputs.data?.every(
                  (item, index) =>
                      previous.key(index, item) === (next.keyExtractor?.(next.data![index], index) ?? String(index)),
              );
        return append ? on.dataAppend : ordinary;
    }

    private get anchorFromEnd() {
        const {
            maintainVisibleContentPosition: keep,
            maintainScrollAtEnd,
            alignItemsAtEnd,
            anchorOffset,
        } = this.inputs;
        const anchor = getOptions(keep)?.anchor;
        return !anchorOffset && (anchor ? anchor === "end" : alignItemsAtEnd && maintainScrollAtEnd);
    }

    private applyData(next: ListInputs<T>, replaced: boolean, edit?: CollectionChange) {
        const previous = this.geometry;
        const before = this.inputs;
        const refilling =
            !previous.length && previous.hasMeasurements && previous.sampled && next.estimateFromRows === "visible";
        const resized = !!before?.cross && before.cross !== next.cross;
        const columnsChanged = next.numColumns !== before?.numColumns;
        const layoutChanged =
            (replaced && !(refilling && next.keyExtractor)) ||
            next.horizontal !== before?.horizontal ||
            next.columnWrapperStyle !== before?.columnWrapperStyle ||
            columnsChanged ||
            next.overrideItemLayout !== before?.overrideItemLayout;
        const source = next.dataSource;
        const revision = source?.getRevision();
        // After a reset, keys can still locate the anchor.
        const reset = source !== before?.dataSource || (this.revision !== revision && !edit);
        const structural =
            !before ||
            reset ||
            this.revision !== revision ||
            replaced ||
            next.data !== before.data ||
            next.dataVersion !== before.dataVersion ||
            (source?.getLength() ?? next.data?.length) !== previous.length;
        if (structural || columnsChanged) this.lastItemKeys = undefined;
        this.revision = revision;
        this.inputs = next;
        if (
            !structural &&
            !layoutChanged &&
            (!resized || (!next.getFixedItemSize && (next.numColumns ?? 1) === 1)) &&
            next.getItemType === before.getItemType &&
            sameSizing(before, next)
        ) {
            if (resized) previous.reflow(next);
            return;
        }

        // New callback identities may refresh sizes without invalidating native preparation.
        if (structural) {
            this.lastFastFlingAt = -Infinity;
            this.generation++;
            this.pin = this.seek = undefined;
            if (replaced) this.forward = undefined;
        }
        const retainSample =
            (!replaced || refilling) &&
            previous.sampled &&
            before?.estimatedItemSize === next.estimatedItemSize &&
            next.estimateFromRows === "visible";

        const top = this.scroll - this.leading;
        const anchorIndex = previous.at(top + (next.anchorOffset ?? 0));
        const keep = next.maintainVisibleContentPosition;
        const config = getOptions(keep);
        const pinBottom =
            this.anchorFromEnd &&
            !(
                !config?.anchor &&
                isNative &&
                edit?.operations.every((op) => op.type === "splice" && op.index <= anchorIndex)
            );
        // When every visible key disappears, the next row can still hold the trailing edge in place.
        const boundary = top + this.height;
        const candidates = this.held
            ? [this.held]
            : !replaced && (keep === true || config?.data)
              ? this.frame.rows.filter(
                    (row) =>
                        row.index >= anchorIndex &&
                        (pinBottom ? previous.offset(row.index) < boundary : previous.offset(row.index) <= boundary) &&
                        config?.shouldRestorePosition?.(row.item!, row.index, before.data ?? []) !== false,
                )
              : [];
        if (pinBottom) candidates.reverse();
        else if (!next.anchorOffset && candidates.length > 1) {
            // Allow a leading edge up to ten pixels above the viewport.
            const first = candidates.findIndex((row) => previous.offset(row.index) >= top - 10);
            if (first > 0 && previous.offset(candidates[first].index) < boundary) candidates.splice(0, first);
        }

        const oldLength = previous.length;
        const appendOnly = edit && appends(edit, oldLength);
        const repacked = resized || layoutChanged;
        const reused = !repacked && previous.reuse(next, appendOnly);
        const store = reused
            ? previous
            : new Geometry(retainSample ? { ...next, estimatedItemSize: previous.estimate } : next);
        store.sampled = retainSample;
        store.inherit(previous, store.length - oldLength, edit?.relocate);
        let anchor = store.reconcile(
            previous,
            candidates,
            store.length - oldLength,
            !repacked && !(source && reset),
            edit?.relocate,
        );
        // A batch can remove a held key and insert it elsewhere.
        if (!anchor && this.held && edit?.relocate) {
            const index = store.index(this.held.key);
            if (index !== undefined) anchor = { index, prior: this.held.index };
        }
        if (!source && !reused && (structural || repacked)) store.restore();
        store.learn();
        if (anchor) {
            const { index, prior } = anchor;
            if (store !== previous && this.forward !== undefined) store.keep(previous, index, prior);
            // After a prepend, a new row can occupy the old leading padding.
            // Keep the restored row as the measurement anchor until the next scroll.
            if (
                (source && pinBottom) ||
                (!this.held && !next.anchorOffset && (prior > anchorIndex || (top < 0 && index > prior)))
            )
                this.overlap = index;
            if (source && index > prior && previous.hasMeasurements) store.fill(index - 1);
            if (this.held) this.held.index = index;
            if (config?.autoscrollToTopThreshold !== undefined && this.scroll <= config.autoscrollToTopThreshold)
                this.animate = { offset: 0 };
        } else this.held = undefined;
        const position = anchor && {
            advanced: anchor.index > anchor.prior,
            index: anchor.index,
            prior: previous.offset(anchor.prior),
        };
        if (typeof reused === "function") reused();
        this.geometry = store;
        return position;
    }

    private measure(measurements: Measurement<T>[], anchor: number) {
        const { geometry, inputs, frame } = this;
        const sample = !geometry.sampled && inputs.estimateFromRows === "visible";
        const start = sample ? this.start : -1;
        let end = sample ? this.end : -1;
        // A row touching only the trailing edge can be outside the mounted range at zero overscan.
        if (end > start && !frame.rows.some((row) => row.index === end)) end--;
        // After an absolute Android jump, first measurements can arrive from both windows.
        // Only resizes of already measured rows should move the destination.
        const absolute = this.seek !== undefined && !this.pin;
        const oldTop = geometry.offset(anchor);
        let resized = 0;
        let changed: boolean | undefined;
        for (const [{ fixed, index, key }, size] of measurements) {
            if (fixed || !finite(size) || size < 0) continue;
            const known = geometry.known(index);
            // Revealing a row can require a commit even if it matched the estimate.
            if (
                known === undefined &&
                (this.awaitingRows ||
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
            const prior = known !== undefined && known !== size ? geometry.offset(anchor) : undefined;
            if (geometry.measure(index, size, key)) changed = true;
            if (prior !== undefined) resized += geometry.offset(anchor) - prior;
        }
        if (!geometry.learn(start, end, this.height) && !changed) return;
        // Once scrolling, only a real resize moves the row the reader is looking at.
        const opening = this.forward === undefined;
        if (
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
    private observe(offset: number, size: number | undefined, end: number, speed?: number) {
        const { inputs, scroll, headers, pin, deferred, leading, height, geometry } = this;

        const delta = offset - scroll;
        const step = abs(delta);
        if (step > 1 && this.landing?.initial) this.landing = undefined;
        if (delta < -1 && !endHeld(this)) this.queuedEnd = false;
        if (this.fling) this.approach = undefined;

        this.stride = observeMotion(this, offset, delta, size, speed);
        if (!deferred) {
            if (delta > 0 && end - offset <= 1) this.intent = inputs.maintainScrollAtEnd ? true : undefined;
            else if (delta < 0 && this.intent) this.intent = undefined;
        }

        if (this.scrollWithin(offset, true)) return true;
        const local = offset - leading;
        if (!this.split && !pin && (!headers || this.hostSticky) && offset >= 0 && offset <= end) {
            // Pinned and retained rows can sit outside the contiguous draw window.
            const { rows } = this.frame;
            const last = headers ? headers.last : rows[rows.length - 1 - this.extraPins];
            const { top, bottom } = drawBounds(this, local);
            if (
                last &&
                bottom > last.top &&
                (last.index === geometry.length - 1 || bottom <= geometry.offset(last.index + 1)) &&
                (headers ? this.startBuffered : rows[0].index) === geometry.at(top) &&
                (!headers || (headers.indices[headers.at(geometry, local)] ?? -1) === this.activeStickyIndex)
            ) {
                if (headers) this.overlap = geometry.at(local + (inputs.anchorOffset ?? 0));
                this.scroll = offset;
                return true;
            }
        }
        // New fixed sizes above an overlapping window can move the surviving rows.
        // Leave overscroll to the native bounce.
        if (
            !pin &&
            offset >= this.minOffset &&
            offset <= end &&
            delta < height &&
            inputs.getFixedItemSize &&
            this.startBuffered >= 0 &&
            geometry.offset(this.startBuffered) + leading < offset + height
        ) {
            this.overlap =
                delta >= 0 ? geometry.at(local) : min(this.start, geometry.at(offset + height - leading - 0.001));
        }
        if (pin?.landing !== undefined && reached(offset, pin.source, pin.landing)) this.pin = undefined;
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
        const layout = input ?? measured;
        const refill = input && !input.edit && input.inputs === this.inputs;
        if (!observed && !measured) this.lastStep = this.stride = 0;
        const previous = this.geometry;
        const oldEnd = max(0, this.endOffset);
        const mode = (input?.inputs ?? this.inputs)?.maintainScrollAtEnd;
        const follow = !!layout && this.shouldFollow(layout, mode);
        if (!mode || "target" in change) this.queuedEnd = false;
        const priorLeading = this.leading;
        const priorHeader = this.inputs?.header;
        const incoming = observed ? observed.observed : this.scroll;
        let offset = this.scroll;
        let restored: number | undefined;
        let beforePrepend: number | undefined;
        let target = this.request;
        if (!measured) this.overlap = undefined;

        if (input) {
            const next = input.inputs;
            const before = this.inputs;
            const replaced = !!before && next.dataKey !== before.dataKey;
            if (
                this.landing?.initial &&
                !next.initialScrollAtEnd &&
                (next.data !== before?.data || next.dataVersion !== before?.dataVersion || input.edit)
            )
                this.landing = undefined;
            if (replaced) {
                this.queuedEnd = this.nativeEnd = false;
                this.intent = this.deferred = this.beforePrepend = this.animate = this.landing = this.held = undefined;
                offset = 0;
            }
            this.height = input.height;
            const anchor = this.applyData(next, replaced, input.edit);
            if (anchor) {
                if (anchor.advanced && !isNative) this.beforePrepend = this.frame.total;
                if (isNative && anchor.advanced && next.ios && !next.synchronous && this.deferred)
                    beforePrepend = this.frame.total;
                restored = anchor.index;
                offset += this.geometry.offset(anchor.index) - anchor.prior;
            }
            if (!target && (!previous.length || replaced) && this.geometry.length) {
                const initial = next.initialScrollIndex;
                if (next.initialScrollAtEnd) target = endTarget;
                else if (initial !== undefined) {
                    const viewOffset = next.initialScrollOffset;
                    const viewPosition = viewOffset === undefined && this.geometry.length > 1 ? undefined : 0;
                    target =
                        typeof initial === "number"
                            ? { index: initial, viewOffset, viewPosition }
                            : { viewPosition: 0, ...initial };
                } else if (next.initialScrollOffset !== undefined) {
                    this.initialOffset = next.initialScrollOffset;
                    target = { offset: this.initialOffset };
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
                    : measurementAnchor(this, this.overlap, offset));
            const moved = this.measure(measured.measurements, anchor);
            if (moved === undefined) return this.frame;
            const keep = this.inputs.maintainVisibleContentPosition;
            // AppKit defers end following until the next frame. A second, top-row correction
            // would make a late report of the old end look like a reversal.
            if (
                !this.fling &&
                (isNative || !this.browserMotion) &&
                !(
                    isNative &&
                    (this.pin?.ownsOffset || (this.inputs.synchronous === "macos" && (this.pin || follow)))
                ) &&
                anchor < previous.length &&
                (this.held || keepSize(keep))
            ) {
                if (isNative && this.seek !== undefined) this.seek += moved;
                offset += moved;
                if (isNative && this.sample) this.sample.offset += moved;
                restored = anchor;
            }
        } else if ((isNative && "approach" in change) || "target" in change) {
            this.lastFastFlingAt = -Infinity;
            this.beforePrepend = this.initialOffset = undefined;
            if (isNative) this.pin = this.seek = this.sample = undefined;
            if (this.landing?.initial) this.landing = undefined;
            if (isNative && "approach" in change) this.approach = change.approach;
            else target = (change as { target: Target }).target;
        } else if (observed) {
            offset = observed.observed;
            this.trackSeek(offset);
            if (this.observe(offset, observed.nativeSize, oldEnd, observed.speed)) return this.frame;
            restored = this.overlap;
        } else if (isNative && "generation" in change) {
            const confirmed = applyWindow(this, change);
            if (confirmed === undefined) return this.frame;
            offset = confirmed;
        }

        const { geometry: store, inputs, height, minOffset } = this;
        if (layout) this.resolveSpace();
        const layoutRevision = store.revision;
        const total = this.resolveExtent();
        if (input && this.scroll > 0 && previous.length && this.scroll >= priorLeading && !target) {
            const keep = inputs.maintainVisibleContentPosition;
            if (priorHeader === inputs.header || keepSize(keep)) offset += this.leading - priorLeading;
        }
        if (layout && this.landing && !(isNative && this.landing.initial && this.pin?.ownsOffset)) {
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
            store.hasMeasurements &&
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
            } else if (end > offset && getOptions(mode)?.animated) {
                this.animate = endTarget;
            } else {
                target = endTarget;
                // Android clamps a shrinking extent itself. Grow the anchor in the same
                // Fabric commit as the rows instead of waiting for onContentSizeChange.
                anchorEnd = isNative && !!this.nativeEnd && end > incoming && (!!measured || !!input?.edit);
            }
        }
        // A delayed measurement or buffer expansion can run after UIKit has moved again.
        if (isNative && (measured || refill) && !target && !this.pin && offset === incoming) this.refreshSample?.();
        let changeToPublish = input;
        // A fixed-size callback can move the end while discovering rows in this window.
        for (;;) {
            const extent = store.revision === layoutRevision ? total : this.resolveExtent();
            const end = max(minOffset, extent - height);
            // Raw offsets can reach native zero. Row alignment excludes blank space added by a minimum size.
            let limit = max(0, end);
            if (target && "index" in target) limit = this.content + (inputs.outside ?? 0) - height;
            if (target && "end" in target) offset = end - (target.viewOffset ?? 0);
            this.scroll = max(minOffset, min(offset, limit));
            const revision = store.revision;
            const anchor = restored !== undefined && !target ? store.offset(restored) : undefined;
            const frame = this.publish(
                extent,
                end,
                changeToPublish,
                !!measured && this.scroll === incoming,
                !target && (observed ? this.scroll === incoming : "window" in change),
            );
            changeToPublish = undefined;
            if (revision === store.revision) {
                if (isNative && inputs.ios && measured && !target && this.scroll !== incoming)
                    frame.measurementCorrection = this.scroll;
                if (isNative && inputs.nativeAnchor)
                    applyShift(this, incoming, beforePrepend, extent, anchorEnd, anchor !== undefined);
                if (target) this.intent = mode && end - this.scroll <= 1 ? true : undefined;
                return frame;
            }
            // Fixed rows discovered above the anchor change its new position during this pass.
            if (target && "index" in target) offset = this.destination(target);
            else if (anchor !== undefined) {
                if (this.forward !== undefined) store.hold(restored!, anchor);
                offset += store.offset(restored!) - anchor;
            }
        }
    }

    destination(target: Target) {
        const store = this.geometry;
        if ("offset" in target) return target.offset;
        if ("end" in target) return max(this.minOffset, this.endOffset) - (target.viewOffset ?? 0);
        if (store.length) {
            const index = max(0, min(Math.trunc(target.index), store.length - 1));
            store.resolveTarget(index, this.landing?.initial);
            const space = this.height - store.size(index);
            const alignment =
                space < 0 && target.viewPositionFallback
                    ? Number(target.viewPositionFallback === "end")
                    : (target.viewPosition ?? Number(index === store.length - 1));
            // Initial bottom alignment leaves room for padding and a footer that may measure later.
            const implicitOffset =
                this.landing?.initial &&
                this.landing.target === target &&
                alignment === 1 &&
                !target.viewPositionFallback
                    ? -(this.inputs.insetEnd ?? 0) - (this.inputs.footer ?? 0)
                    : 0;
            return this.leading + store.offset(index) - alignment * space - (target.viewOffset ?? implicitOffset);
        }
        return 0;
    }

    refresh() {
        this.frame = { ...this.frame };
        return this.frame;
    }

    // Pin-only rows follow the regular window and sticky headers. Keep the frame if
    // every requested row is mounted and every extra row still has a reason to stay.
    private extraPins = 0;
    pinsFit(pin?: AlwaysRenderConfig) {
        if (!pin) return !this.extraPins;
        const { rows } = this.frame;
        const wanted = new Set<number | string>();
        eachPin(pin, this.geometry.length, (id) => wanted.add(id));
        for (let i = 0; i < rows.length; i++) {
            const byIndex = wanted.delete(rows[i].index);
            const byKey = wanted.delete(rows[i].key);
            if (!byIndex && !byKey && i >= rows.length - this.extraPins) return false;
        }
        return !wanted.size;
    }

    scrollWithin(offset: number, observed = false) {
        const { inputs, height, scroll, drawLimit } = this;
        const { rows, total } = this.frame;
        const distance = this.distance;
        const step = abs(offset - scroll);
        if (
            rows.length === this.extraPins ||
            this.split ||
            step >= distance ||
            (observed && (drawLimit !== Infinity || (isNative && (inputs.numColumns ?? 1) > 1))) ||
            inputs.stickyHeaderIndices?.length ||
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
            last = rows[rows.length - 1 - this.extraPins];
        const top = offset - this.leading;
        // The host can advance another step before replacement rows commit.
        // Pinned windows do not retain adjacent rows, so keep the full margin ahead.
        const margin = observed
            ? max(inputs.alwaysRender ? distance : distance / 2, step + this.stride, scrollLookahead(this))
            : min(distance, drawLimit ?? Infinity) / 2;
        if (
            top < first.top + (offset < scroll ? margin : 0) ||
            top + height + (offset > scroll ? margin : 0) > last.top + this.geometry.size(last.index)
        )
            return false;
        // A delayed measurement above the reused window still needs native compensation.
        this.overlap = this.geometry.at(top + (inputs.anchorOffset ?? 0));
        this.scroll = offset;
        if (!observed) this.intent = inputs.maintainScrollAtEnd && total - offset - height <= 1 ? true : undefined;
        return true;
    }

    bufferedBounds(offset: number, buffer: number) {
        const { inputs, height, drawLimit } = this;
        let top = offset - buffer;
        let bottom = offset + height + buffer;
        if (isNative && inputs.horizontal && inputs.getFixedItemSize && !offset) return { bottom, top };
        if (drawLimit !== undefined && buffer > 0) {
            const bias = (this.forward ?? offset < max(50, buffer)) ? buffer / 2 : -buffer / 2;
            top += bias;
            bottom += bias;
            if (this.forward) bottom += this.stride;
            else top -= this.stride;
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
        const { numColumns = 1, alwaysRender: pin, stickyHeaderIndices: sticky, stickyHeaderConfig } = inputs;
        const store = this.geometry;
        const rows: Row<T>[] = [];
        // Scrolling and measurement keep the item and its slot. Sticky rows can change role in place.
        const reuse = !change && previous.generation === this.generation;
        let retainedCount = 0;
        const available = new Map<number | string, Row<T>>();
        for (const row of previous.rows) available.set(reuse ? row.index : row.key, row);
        const released = this.released;
        const android = isNative && inputs.synchronous === true && !inputs.ios;
        const pool = android ? previous.rows.length + released.size : this.allocated;
        const append = (index: number, y: number) => {
            const retained = reuse && available.get(index);
            if (retained) {
                available.delete(index);
                if (!retained.sticky && abs(retained.top - y) < 1e-7) {
                    rows.push(retained);
                    retainedCount++;
                } else rows.push({ ...retained, sticky: undefined, top: y });
                return;
            }
            const item = store.item(index);
            const key = store.key(index, item, true);
            // A released row that returns keeps its slot and mounted content.
            const prior = available.get(key) ?? (isNative ? released.get(key) : undefined);
            if (!available.delete(key) && isNative) released.delete(key);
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
            numColumns === 1 &&
            !pin &&
            !this.split &&
            windows.length === 1;
        // Android protects both ends of a raw scrollTo until native confirms the move.
        const command = isNative && android && this.pin?.ownsOffset;
        if (isNative && command) this.commandPool ??= pool;
        // A split frame can have a gap even when its first and last rows cover the new bounds.
        this.split = isNative && windows.length > 1;
        if (isNative && this.split) windows.sort((a, b) => a - b);
        let through = -1;
        for (const start of windows) {
            const { top, bottom } = windowBounds(this, start, scroll, end, measured, command);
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
                numColumns === 1 &&
                store.length > edit.previousLength &&
                appends(edit, edit.previousLength)
            )
                first--;
            if (start === scroll) {
                this.startBuffered = first < store.length ? first : -1;
                this.endBuffered = first < store.length ? store.lastAt(bottom) : -1;
            }
            store.visit(max(through + 1, first), bottom, append);
            through = rows.at(-1)?.index ?? through;
        }
        const forward = this.forward ?? !this.startsAtEnd;
        const first = rows[0]?.index;
        const previousSticky = this.activeStickyIndex;
        this.activeStickyIndex = -1;
        const mounted = pin || headers ? new Set(rows.map((row) => row.index)) : undefined;
        this.extraPins = 0;
        if (mounted) {
            const include = (i: number | undefined) => {
                if (i === undefined || !Number.isInteger(i) || i < 0 || i >= store.length || mounted.has(i)) return;
                mounted.add(i);
                append(i, store.offset(i));
            };
            let nextTop = Infinity;
            if (headers) {
                headers.last = rows.at(-1);
                // The preceding header may have a different height from its estimate.
                // Resolve the pair even when a fling skipped the entire section.
                for (const y of windows) {
                    if (isNative && !jump && y !== scroll && y !== approach) continue;
                    const pos = headers.at(store, y - leading);
                    if (pos < 0) continue;
                    const current = headers.indices[pos];
                    if (!isNative || y !== approach) include(headers.indices[pos - 1]);
                    include(current);
                    if (!isNative || y === scroll) {
                        this.activeStickyIndex = current;
                        const next = headers.indices[pos + 1];
                        if (!this.nativeSticky && next !== undefined) nextTop = store.offset(next);
                    }
                }
            }
            const current = this.activeStickyIndex;
            if (pin) {
                const base = rows.length;
                eachPin(pin, store.length, (id) => include(typeof id === "string" ? store.index(id) : id));
                this.extraPins = rows.length - base;
            }
            if (current >= 0 && !this.nativeSticky) {
                const i = rows.findIndex((entry) => entry.index === current);
                const line = scroll + (stickyHeaderConfig?.offset ?? 0) - leading;
                const top = this.hostSticky ? rows[i].top : min(line, nextTop - store.size(current));
                rows[i] = { ...rows[i], sticky: true, top };
            }
        }
        // Keep adjacent rows in spare slots. An animated scroll can also keep its
        // source as it mounts the destination, bounded to one buffered viewport.
        if (retainAdjacent && first !== undefined && available.size) {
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
                    if (index < 0 || index >= store.length || !available.has(reuse ? index : store.key(index))) break;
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
            retainAdjacent &&
            (!headers || this.nativeSticky) &&
            previousSticky === this.activeStickyIndex &&
            total === previous.total &&
            retainedCount === rows.length &&
            !available.size &&
            rows[0] === previous.rows[0]
        )
            return previous;

        let free: Map<string | undefined, number[]> | undefined;
        const reclaim = releaseRows(
            this,
            available,
            (row) => {
                free ??= new Map();
                this.discard(row.slot, row.type, free);
            },
            reuse,
            edit,
            android,
        );
        // Reanimated can still be moving the outgoing view. Give it a render without a row
        // before assigning the slot to another key, as the original container pool does.
        const immediate = isNative && inputs.recycleItems && inputs.hasItemLayoutAnimationInternal ? undefined : free;
        let next = this.allocated;
        // Pair outgoing and incoming rows in the same order in either scroll direction.
        for (let i = 0; i < rows.length; i++) {
            const row = rows[forward ? i : rows.length - 1 - i];
            if (row.slot < 0)
                row.slot =
                    immediate?.get(row.type)?.pop() ??
                    (reclaim ? reclaim(row.type) : this.take(row.type, true)) ??
                    next++;
        }
        if (free) for (const [type, unused] of free) for (const slot of unused) this.discard(slot, type);
        if (isNative && !this.split && this.commandPool !== undefined) trimAfterJump(this, rows.length);
        this.allocated = next;
        this.frame = { generation: this.generation, rows, total };
        return this.frame;
    }

    describe(
        index: number,
        y: number,
        item: T | undefined,
        key: string,
        prior: Row<T> | undefined,
        edit?: CollectionChange,
    ): Row<T> {
        const { numColumns = 1, data, itemsAreEqual } = this.inputs;
        const store = this.geometry;
        const type = this.itemType(item, index);
        if (
            prior &&
            item !== undefined &&
            prior.item !== undefined &&
            data &&
            itemsAreEqual?.(prior.item, item, index, data)
        )
            item = prior.item;
        return {
            fixed: store.resolve(index, item, type ?? ""),
            index,
            item,
            key,
            last: index >= store.length - numColumns,
            // The final physical row can contain fewer items than the last numColumns keys.
            lastRow: index >= (store.length ? store.first(store.row(store.length - 1)) : 0),
            left: `${(store.column(index) * 100) / numColumns}%`,
            slot: prior && type === prior.type ? prior.slot : -1,
            top: y,
            type,
            version:
                edit && prior && (!edit.relocate || edit.relocate(prior.index, "render") === -1)
                    ? edit.revision
                    : prior?.version,
            width: `${(store.span(index) * 100) / numColumns}%`,
        };
    }

    // An empty slot by the type it last rendered. Its next row renders from scratch.
    discard(slot: number, type: string | undefined, pool = this.spare) {
        const spare = pool.get(type);
        if (spare) spare.push(slot);
        else pool.set(type, [slot]);
    }

    take(type: string | undefined, fallback = false) {
        if (!this.spare.size) return;
        if (fallback && !this.spare.has(type)) type = this.spare.keys().next().value;
        const spare = this.spare.get(type);
        if (spare?.length === 1) this.spare.delete(type);
        return spare?.pop();
    }
}
