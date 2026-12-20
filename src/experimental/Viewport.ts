import type { ListDataSource } from "@legendapp/list/data-source";
import { transformIndex } from "@/core/transformIndex";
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
import { Geometry, sameSizing } from "./Geometry";

export interface ListInputs<T> {
    data?: readonly T[];
    dataSource?: ListDataSource<T>;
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
    | { generation: number; dragging: boolean }
    | { generation: number; window: NativeSample; confirm?: boolean }
    | {
          generation: number;
          prepare: number | null;
          currentOffset?: number;
          animated?: boolean;
          window?: NativeSample;
          confirm?: boolean;
      };

// Rows a native window needs around its confirmed offset, for a viewport of the given size.
type NativeSample = {
    generation: number;
    offset: number;
    before: number;
    after: number;
    viewport: number;
    speed?: number;
};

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

function eachPin(pin: AlwaysRenderConfig, length: number, include: (id: number | string) => void) {
    for (let i = 0; i < Math.min(pin.top ?? 0, length); i++) include(i);
    for (let i = 0; i < Math.min(pin.bottom ?? 0, length); i++) include(length - 1 - i);
    pin.indices?.forEach(include);
    pin.keys?.forEach(include);
}

export class Viewport<T> {
    inputs!: ListInputs<T>;
    private revision?: number;
    // Imperative navigation can be batched with a parent data or layout update.
    request?: Target;
    private split = false;
    jump?: { origin: number; sent: number[]; waitingForSize?: boolean };
    // While React commits the newest target, native can still display the preceding write.
    get previousJump() {
        const sent = this.jump?.sent;
        return sent?.at(sent.at(-1) === this.scroll ? -2 : -1);
    }
    approach?: Approach;
    // The last direct native step between consecutive observed samples.
    private stride = 0;
    lastFastFlingAt = -Infinity;
    fling = false;
    // A browser smooth scroll is in progress on web. A scroll write would cancel it.
    browserMotion = false;
    endWrite?: boolean;
    nativeEnd = false;
    initialOffset?: number;
    deferred?: { growth: number; observed?: number };
    // Undefined permits threshold-based following. False records an explicit interruption.
    intent?: boolean;
    nearEnd(growth = 0) {
        return (
            this.endOffset - this.scroll - growth <=
            Math.max(1, this.height * (this.inputs?.maintainScrollAtEndThreshold ?? 0.1))
        );
    }
    animate?: Target;
    landing?: { target: Target; expires: number; initial?: boolean };
    geometry = new Geometry<T>();
    height = 0;
    private dragGeneration?: number;
    private forward?: boolean;
    private nativeSize?: number;
    beforePrepend?: number;
    private overlap?: number;
    shift = 0;
    // A mounted host supplies a directional overscan budget and widens it after paint.
    drawLimit?: number;
    // The synchronous controller pins both windows until the physical scroll arrives.
    private pin?: { source: number; destination: number; landing?: number; ownsOffset: boolean };
    // The last native window until a scroll sample, a jump or a change of coordinates.
    sample?: NativeSample;
    refreshSample?: () => void;
    queuedEnd = false;
    get endHeld() {
        const p = this.pin;
        return (
            p &&
            (p.ownsOffset || this.inputs?.synchronous === "macos") &&
            p.landing === undefined &&
            p.destination < p.source - 1
        );
    }
    private allocated = 0;
    private commandPool?: number;
    // Native rows that left the window, by key. Each keeps its slot, content and position until reclaimed.
    readonly released = new Map<string, Row<T>>();
    // Empty slots by the type they last rendered.
    private spare = new Map<string | undefined, number[]>();
    private placed?: { revision: number; store: Geometry<T> };
    private dataLength = 0;
    get startsAtEnd() {
        const initial = this.inputs?.initialScrollIndex;
        return this.inputs?.initialScrollAtEnd || (typeof initial === "object" && initial?.viewPosition === 1);
    }
    generation = 0;
    scroll = 0;
    frame: Frame<T> = { generation: 0, rows: [], total: 0 };

    elements = new Map<number, unknown>();
    activeStickyIndex = -1;
    headers?: StickyHeaders;
    nativeSticky = false;
    // Only the native fallback positions the active header on each scroll.
    get hostSticky() {
        return this.nativeSticky || !this.inputs.native;
    }
    startBuffered = 0;
    endBuffered = -1;
    held?: { key: string; index: number };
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
        return this.start < 0 ? -1 : this.geometry.lastAt(this.scroll + this.height - this.leading);
    }
    content = 0;
    awaitingRows = false;
    nativeInset?: number;
    // The offset that aligns the two ends, negative for content shorter than the viewport.
    get endOffset() {
        return this.frame.total - this.height;
    }
    get minOffset() {
        const inset = this.inputs?.insetTop || this.nativeInset;
        return inset ? -inset : 0;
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
        const pad = alignItemsAtEnd ? Math.max(0, this.height - total - outside) : 0;
        this.leading = header + insetStart + pad;
        this.content = total + pad;
        return Math.max(minimum, this.content) + outside;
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

    mutate(source: ListDataSource<T>, edit: DataSourceMutationBatch) {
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
            for (const prior of this.released.values()) {
                const row = refresh(prior);
                if (!row) continue;
                this.released.set(row.key, row);
                rows ??= frame.rows.slice();
            }
            if (rows) this.frame = { ...frame, rows };
            return this.frame;
        }
        // The public operations describe the same row changes for every source.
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
        const on = typeof mode === "object" && mode.on;
        if ("measurements" in change) return !on || !!on.itemLayout;
        if (change.suppressFollow || change.inputs.dataKey !== this.inputs.dataKey) return false;
        if (!on) return true;
        if (change.height !== this.height) return !!on.layout;
        const next = change.inputs;
        if (next.footer !== this.inputs.footer) return !!on.footerLayout;
        const ordinary = !!on.dataChange;
        const previous = this.geometry;
        if (
            on.dataAppend === undefined ||
            on.dataAppend === ordinary ||
            (next.dataSource?.getLength() ?? next.data?.length ?? 0) <= previous.length
        )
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

    private applyData(next: ListInputs<T>, replaced: boolean, edit?: CollectionChange) {
        const previous = this.geometry;
        const before = this.inputs;
        const refilling =
            !previous.length && previous.hasMeasurements && previous.sampled && next.estimateFromRows === "visible";
        const resized = !!before?.cross && before.cross !== next.cross;
        const layoutChanged =
            (replaced && !(refilling && next.keyExtractor)) ||
            next.horizontal !== before?.horizontal ||
            next.columnWrapperStyle !== before?.columnWrapperStyle ||
            next.numColumns !== before?.numColumns ||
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
            this.pin = undefined;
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
        const candidates = this.held
            ? [this.held]
            : !replaced && (keep === true || (typeof keep === "object" && keep.data))
              ? this.frame.rows.filter(
                    (row) =>
                        row.index >= anchorIndex &&
                        previous.offset(row.index) <= top + this.height &&
                        (typeof keep !== "object" ||
                            keep.shouldRestorePosition?.(row.item!, row.index, before.data ?? []) !== false),
                )
              : [];
        const pinBottom =
            next.maintainScrollAtEnd &&
            next.alignItemsAtEnd &&
            !next.anchorOffset &&
            !(next.native && edit?.operations.every((op) => op.type === "splice" && op.index <= anchorIndex));
        if (pinBottom) candidates.reverse();
        else if (!next.anchorOffset && candidates.length > 1) {
            // Allow a leading edge up to ten pixels above the viewport.
            const first = candidates.findIndex((row) => previous.offset(row.index) >= top - 10);
            if (first > 0) candidates.splice(0, first);
        }

        const oldLength = previous.length;
        const appendOnly = edit?.operations.every((op) => op.type === "splice" && op.index >= oldLength);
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
            // After a prepend, a new row can occupy the old leading padding.
            // Keep the restored row as the measurement anchor until the next scroll.
            if (
                (source && pinBottom) ||
                (!this.held && !next.anchorOffset && (prior > anchorIndex || (top < 0 && index > prior)))
            )
                this.overlap = index;
            if (source && index > prior && previous.hasMeasurements) store.fill(index - 1);
            if (this.held) this.held.index = index;
            if (
                typeof keep === "object" &&
                keep.autoscrollToTopThreshold !== undefined &&
                this.scroll <= keep.autoscrollToTopThreshold
            )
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

    private measure(measurements: Measurement<T>[]) {
        const { geometry, inputs, frame } = this;
        const sample = !geometry.sampled && inputs.estimateFromRows === "visible";
        const start = sample ? this.start : -1;
        let end = sample ? this.end : -1;
        // A row touching only the trailing edge can be outside the mounted range at zero overscan.
        if (end > start && !frame.rows.some((row) => row.index === end)) end--;
        let changed = false;
        for (const [{ fixed, index, key }, size] of measurements) {
            if (fixed || !Number.isFinite(size) || size < 0) continue;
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
            if (geometry.measure(index, size, key)) changed = true;
        }
        return geometry.learn(start, end, this.height) || changed;
    }

    // Record host motion, returning true when the existing window still covers it.
    private observe(offset: number, size: number | undefined, end: number, speed?: number) {
        const { inputs, scroll, headers, pin, deferred, leading, height, geometry } = this;
        const { ios, native, synchronous, drawDistance = 250 } = inputs;
        const delta = offset - scroll;
        const step = Math.abs(delta);
        this.sample = undefined;
        if (step > 1 && this.landing?.initial) this.landing = undefined;
        if (synchronous && delta) this.drawLimit = Infinity;
        if (delta < -1 && !this.endHeld) this.queuedEnd = false;
        if (this.fling) this.approach = undefined;

        // Android can draw a second step before the first step's rows mount.
        const ahead =
            synchronous === true ||
            (native && !synchronous && !headers && !inputs.alwaysRender && step > drawDistance / 4);
        this.stride = ahead && !ios && !this.fling && !pin && !this.jump && step < drawDistance ? step : 0;
        // A resize or a delayed drag event can reverse the apparent direction.
        const previousOffset = deferred?.observed ?? scroll;
        const resized = size !== undefined && this.nativeSize !== undefined && size !== this.nativeSize;
        // On iOS without native preparation, use deceleration to fill ahead for the next swipe.
        if (ios && !synchronous && this.drawLimit === Infinity) {
            if (this.fling || step > 2 * height || this.forward !== delta > 0) this.lastFastFlingAt = -Infinity;
            else if (!resized && speed !== undefined && !this.landing) {
                const now = performance.now();
                if (speed > 8) this.lastFastFlingAt = now;
                else if (speed <= 5) {
                    const elapsed = now - this.lastFastFlingAt;
                    if (elapsed >= 125 && elapsed < 1000)
                        this.stride = Math.max(0, Math.min(3 * drawDistance, 1.25 * height) - 1.5 * drawDistance);
                }
            }
        }
        if (size !== undefined) this.nativeSize = size;
        if (
            (!resized || this.forward === undefined) &&
            step >= (native ? 1 : 0.001) &&
            delta * (offset - previousOffset) > 0
        )
            this.forward = delta > 0;
        if (deferred) deferred.observed = offset;
        else if (delta > 0 && end - offset <= 1) this.intent = inputs.maintainScrollAtEnd ? true : undefined;
        else if (delta < 0 && this.intent) this.intent = undefined;

        if (this.scrollWithin(offset, true)) return true;
        const local = offset - leading;
        if (!this.split && !pin && (!headers || this.hostSticky) && offset >= 0 && offset <= end) {
            // Pinned and retained rows can sit outside the contiguous draw window.
            const { rows } = this.frame;
            const last = headers ? headers.last : rows[rows.length - 1 - this.extraPins];
            const { top, bottom } = this.bounds(local);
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
                delta >= 0 ? geometry.at(local) : Math.min(this.start, geometry.at(offset + height - leading - 0.001));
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
        if (!observed && !measured) this.stride = 0;
        const previous = this.geometry;
        const oldEnd = Math.max(0, this.endOffset);
        const mode = (input?.inputs ?? this.inputs)?.maintainScrollAtEnd;
        const follow = !!layout && this.shouldFollow(layout, mode);
        if (!mode || "target" in change) this.queuedEnd = false;
        const priorLeading = this.leading;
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
                this.queuedEnd = false;
                this.nativeEnd = false;
                this.intent = undefined;
                this.deferred = undefined;
                this.beforePrepend = undefined;
                this.animate = undefined;
                this.landing = undefined;
                this.held = undefined;
                offset = 0;
            }
            this.height = input.height;
            const anchor = this.applyData(next, replaced, input.edit);
            if (anchor) {
                if (anchor.advanced && next.ios && !next.synchronous && this.deferred) beforePrepend = this.frame.total;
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
                    this.landing = { expires: performance.now() + 2000, initial: true, target };
            }
        } else if (measured) {
            if (measured.frame !== this.frame) return this.frame;
            let anchor =
                this.held?.index ??
                this.overlap ??
                previous.at(offset - this.leading + (this.inputs.anchorOffset ?? 0));
            // During a reverse fling the leading row can be a new estimate. Its own
            // height change must not displace a measured row already on screen.
            if (
                this.inputs.nativeAnchor === "gesture" &&
                this.deferred &&
                this.forward === false &&
                !this.held &&
                (this.inputs.numColumns ?? 1) === 1 &&
                previous.known(anchor) === undefined
            ) {
                const bottom = offset + this.height - this.leading;
                for (let i = anchor + 1; i < previous.length && previous.offset(i) < bottom; i++) {
                    if (previous.known(i) !== undefined) {
                        anchor = i;
                        break;
                    }
                }
            }
            const oldTop = previous.offset(anchor);
            if (!this.measure(measured.measurements)) return this.frame;
            const keep = this.inputs.maintainVisibleContentPosition;
            // AppKit defers end following until the next frame. A second, top-row correction
            // would make a late report of the old end look like a reversal.
            if (
                !this.fling &&
                !this.browserMotion &&
                !this.pin?.ownsOffset &&
                !(this.inputs.synchronous === "macos" && (this.pin || follow)) &&
                anchor < previous.length &&
                (this.held || (keep !== false && (typeof keep !== "object" || keep.size !== false)))
            ) {
                const moved = previous.offset(anchor) - oldTop;
                offset += moved;
                if (this.sample) this.sample.offset += moved;
                restored = anchor;
            }
        } else if ("approach" in change || "target" in change) {
            this.lastFastFlingAt = -Infinity;
            this.beforePrepend = undefined;
            this.initialOffset = undefined;
            this.pin = undefined;
            this.sample = undefined;
            if (this.landing?.initial) this.landing = undefined;
            if ("approach" in change) this.approach = change.approach;
            else target = change.target;
        } else if (observed) {
            offset = observed.observed;
            if (this.observe(offset, observed.nativeSize, oldEnd, observed.speed)) return this.frame;
            restored = this.overlap;
        } else if ("dragging" in change) {
            if (change.generation !== this.generation || change.dragging === (this.dragGeneration === this.generation))
                return this.frame;
            if (change.dragging) this.drawLimit = Infinity;
            this.dragGeneration = change.dragging ? this.generation : undefined;
            if (this.pin || change.dragging) return this.frame;
        } else if ("prepare" in change) {
            if (change.generation !== this.generation || (change.prepare === null && !this.pin)) return this.frame;
            const { prepare, currentOffset } = change;
            const pin = this.pin;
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
                const source = currentOffset ?? offset;
                // A correction at the source would supersede the host's pending scroll command.
                const android = this.inputs.synchronous === true && !this.inputs.ios;
                const ownsOffset = !!change.animated || (android && Math.abs(prepare - source) > this.height);
                this.pin = { destination: prepare, ownsOffset, source };
            } else if (
                pin &&
                currentOffset !== undefined &&
                !change.window &&
                !reached(offset, pin.source, currentOffset)
            ) {
                // The controller can acknowledge a landing before the host reports its scroll.
                pin.landing = currentOffset;
            } else {
                this.pin = undefined;
            }
        } else if ("window" in change && (change.generation !== this.generation || this.pin || this.landing)) {
            return this.frame;
        }
        if ("window" in change) {
            // Without scroll events the controller's confirmed position is the host's position.
            const sample = change.window;
            this.sample = sample;
            if (sample && change.confirm) {
                offset = sample.offset;
                if (sample.speed && this.deferred) this.forward = sample.speed > 0;
            }
        }

        const { geometry: store, inputs, height, minOffset } = this;
        if (layout) this.resolveSpace();
        const layoutRevision = store.revision;
        const total = this.resolveExtent();
        if (input && this.scroll > 0 && previous.length && this.scroll >= priorLeading && !target)
            offset += this.leading - priorLeading;
        if (layout && this.landing && !(this.landing.initial && this.pin?.ownsOffset)) {
            if (performance.now() < this.landing.expires) target ??= this.landing.target;
            else this.landing = undefined;
        }
        if (target && "end" in target && inputs.getFixedItemSize && !inputs.dataSource) {
            // A taller row just above the final viewport can shift the end beyond the mounted content.
            for (let i = Math.max(store.length - 20, 0); i < store.length; i++) store.resolve(i);
        }
        if (target) offset = this.destination(target);
        if (
            inputs.dataSource &&
            store.hasMeasurements &&
            Math.abs(offset - minOffset) <= 1 &&
            ((target && this.scroll > minOffset + 1) ||
                (observed && this.scroll - offset > height && Math.abs((observed.nativeSize ?? 0) - total) < 0.5))
        )
            store.fill(0, this.bounds(offset - this.leading).bottom);
        let anchorEnd = false;
        if (follow && !target && !this.animate && (!this.pin || inputs.synchronous)) {
            const end = total - height;
            if (this.deferred) {
                // The anchor may already have absorbed part of the growth during a drag.
                this.deferred.growth = Math.max(0, this.deferred.growth + end - oldEnd - (offset - this.scroll));
            } else if (end > offset && (inputs.synchronous === "macos" || this.endHeld)) {
                // A scrollbar jump or native animation can still leave the end without a drag.
                this.queuedEnd = true;
            } else if (end > offset && typeof mode === "object" && mode.animated) {
                this.animate = endTarget;
            } else {
                target = endTarget;
                // Android clamps a shrinking extent itself. Grow the anchor in the same
                // Fabric commit as the rows instead of waiting for onContentSizeChange.
                anchorEnd = this.nativeEnd && end > incoming && (!!measured || !!input?.edit);
            }
        }
        // A delayed measurement or buffer expansion can run after UIKit has moved again.
        if ((measured || refill) && !target && !this.pin && offset === incoming) this.refreshSample?.();
        let changeToPublish = input;
        // A fixed-size callback can move the end while discovering rows in this window.
        for (;;) {
            const extent = store.revision === layoutRevision ? total : this.resolveExtent();
            const end = Math.max(minOffset, extent - height);
            // Raw offsets can reach native zero. Row alignment excludes blank space added by a minimum size.
            let limit = Math.max(0, end);
            if (target && "index" in target) limit = this.content + (inputs.outside ?? 0) - height;
            if (target && "end" in target) offset = end - (target.viewOffset ?? 0);
            this.scroll = Math.max(minOffset, Math.min(offset, limit));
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
                if (
                    inputs.nativeAnchor &&
                    (inputs.nativeAnchor === true || this.deferred) &&
                    (anchorEnd ||
                        ((this.overlap !== undefined || this.deferred || inputs.dataSource) &&
                            restored !== undefined &&
                            !target))
                ) {
                    if (beforePrepend !== undefined && this.scroll > incoming && extent > beforePrepend)
                        this.beforePrepend = beforePrepend;
                    this.shift += this.scroll - incoming;
                }
                if (target) this.intent = mode && end - this.scroll <= 1 ? true : undefined;
                return frame;
            }
            // Fixed rows discovered above the anchor change its new position during this pass.
            if (target && "index" in target) offset = this.destination(target);
            else if (anchor !== undefined) offset += store.offset(restored!) - anchor;
        }
    }

    destination(target: Target) {
        const store = this.geometry;
        if ("offset" in target) return target.offset;
        if ("end" in target) return Math.max(this.minOffset, this.endOffset) - (target.viewOffset ?? 0);
        if (store.length) {
            const index = Math.max(0, Math.min(Math.trunc(target.index), store.length - 1));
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

    // UIKit can consume the normal draw margin while React measures a batch.
    // Keep the first paint and controller-owned windows on their existing paths.
    get iosLookahead() {
        const { inputs, height } = this;
        const distance = inputs.drawDistance ?? 250;
        const initial = inputs.initialScrollIndex;
        if (
            !inputs.ios ||
            inputs.synchronous ||
            inputs.horizontal ||
            !inputs.recycleItems ||
            inputs.getFixedItemSize ||
            inputs.alwaysRender ||
            inputs.stickyHeaderIndices?.length ||
            (inputs.numColumns ?? 1) > 1 ||
            distance <= 50 ||
            this.jump ||
            this.fling ||
            this.approach ||
            (this.forward === undefined && typeof initial === "object" && initial?.viewPosition)
        )
            return 0;
        // Keep the normal margin if it fits three rows. A tall first sample shouldn't
        // increase the render budget beyond the caller's estimate.
        const measured = this.geometry.estimate;
        const estimate =
            inputs.estimateFromRows === true ? measured : Math.min(inputs.estimatedItemSize ?? measured, measured);
        if (distance >= 2 * estimate) return 0;
        const target = Math.min(2 * height, 6 * estimate, 5 * distance);
        return target > 1.5 * distance ? target : 0;
    }

    scrollWithin(offset: number, observed = false) {
        const { inputs, height, scroll, drawLimit } = this;
        const { rows, total } = this.frame;
        const distance = inputs.drawDistance ?? 250;
        const step = Math.abs(offset - scroll);
        if (
            (!inputs.native && !inputs.horizontal) ||
            rows.length === this.extraPins ||
            this.split ||
            step >= distance ||
            (observed && (drawLimit !== Infinity || (inputs.numColumns ?? 1) > 1)) ||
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
        // A native draw can advance another step before the replacement rows commit.
        // Pinned windows do not retain adjacent rows, so keep the full margin ahead.
        const margin = observed
            ? Math.max(inputs.alwaysRender ? distance : distance / 2, step + this.stride, this.iosLookahead)
            : Math.min(distance, drawLimit ?? Infinity) / 2;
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

    private bounds(offset: number, native?: NativeSample) {
        if (native) return { bottom: offset + this.height + native.after, top: Math.max(0, offset - native.before) };
        const { inputs, height, drawLimit, pin } = this;
        const compact =
            inputs.synchronous === "macos" &&
            (this.dragGeneration === this.generation || (pin && Math.abs(pin.destination - pin.source) > height));
        const requested = inputs.drawDistance ?? 250;
        const settledWeb =
            !inputs.native && drawLimit === Infinity && this.forward !== undefined && !this.request && !this.landing;
        // The compositor can reverse one step before JS sees it. Cover that step on either side.
        const buffer = settledWeb
            ? Math.max(requested, Math.min(requested * 1.5, (height * 2) / 3))
            : compact
              ? 0
              : Math.min(drawLimit ?? requested, requested);
        let top = offset - buffer;
        let bottom = offset + height + buffer;
        if (!settledWeb && drawLimit !== undefined && buffer > 0) {
            const bias = (this.forward ?? offset < Math.max(50, buffer)) ? buffer / 2 : -buffer / 2;
            top += bias;
            bottom += bias;
            if (this.forward) bottom += this.stride;
            else top -= this.stride;
            // Once the first rows paint, use each step's unused leading buffer at the end.
            if (top < 0 && drawLimit > 50 && requested > 50)
                bottom = Math.max(bottom, height + 2 * buffer + (inputs.estimatedItemSize ?? 0) + 0.001);

            // Extend the existing lead, including the deceleration stride, without stacking them.
            // Limit the extra work when rows are much shorter than the estimate.
            const lead = drawLimit > 50 ? Math.min(this.iosLookahead, 1.5 * drawLimit) : 0;
            if (lead) {
                const store = this.geometry;
                if (offset + height >= store.total - 1 || (this.forward === false && offset > 0)) {
                    if (offset - lead < top && top > 0)
                        top = Math.max(offset - lead, store.offset(Math.max(0, store.at(top) - 4)));
                } else if (offset + height + lead > bottom && bottom < store.total) {
                    // Keep fractional measurement noise from including the next row.
                    const limit = store.offset(store.at(bottom - 0.001) + 5) - 0.001;
                    bottom = Math.max(bottom, Math.min(offset + height + lead, limit));
                }
            }
        }
        if (!inputs.native && inputs.maintainScrollAtEnd && bottom > this.geometry.total)
            top = Math.min(top, this.geometry.total - height - 2 * buffer);
        // Without a preparation adapter UIKit can advance a full screen before Fabric commits.
        if (this.fling && inputs.ios && !inputs.synchronous && buffer) {
            if (this.forward) bottom = Math.max(bottom, offset + 2.5 * height);
            else top = Math.min(top, offset - 1.5 * height);
        }
        top = Math.max(0, top);
        // Known native rows at the viewport boundary can be committed without extra measurements.
        if (inputs.native && inputs.getFixedItemSize && !inputs.synchronous && !buffer) bottom += 0.001;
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
        let native = this.sample;
        if (native && (native.generation !== this.generation || Math.abs(native.viewport - height) >= 1))
            native = this.sample = undefined;
        // Rows follow the native window. Observed motion and callbacks still use this.scroll.
        const scroll = native?.offset ?? this.scroll;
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
        const android = inputs.synchronous === true && !inputs.ios;
        const pool = android ? previous.rows.length + released.size : this.allocated;
        const append = (index: number, y: number) => {
            const retained = reuse && available.get(index);
            if (retained) {
                available.delete(index);
                if (!retained.sticky && Math.abs(retained.top - y) < 1e-7) {
                    rows.push(retained);
                    retainedCount++;
                } else rows.push({ ...retained, sticky: undefined, top: y });
                return;
            }
            const item = store.item(index);
            const key = store.key(index, item, true);
            // A released row that returns keeps its slot and mounted content.
            const prior = available.get(key) ?? released.get(key);
            if (!available.delete(key)) released.delete(key);
            const row = this.describe(index, y, item, key, prior, edit);
            // The key shows in one place. Its old slot holds nothing it can reuse.
            if (prior && row.slot < 0) this.discard(prior.slot, prior.type);
            rows.push(row);
        };
        if (!sticky?.length) this.headers = undefined;
        else if (this.headers?.source !== sticky || this.headers.length !== store.length)
            this.headers = new StickyHeaders(sticky, store.length);
        const headers = this.headers;
        const windows = [scroll];
        if (approach !== undefined) windows.push(approach);
        else if (this.pin) windows.push(this.pin.source, this.pin.destination);
        else if (jump) {
            const last = this.previousJump;
            windows.push(jump.origin);
            if (last !== undefined && last !== jump.origin && last !== scroll) windows.push(last);
        }
        // Pages can arrive before the web buffer expands again after a large scroll step.
        const retainAdjacent =
            (inputs.native
                ? reuse && inputs.recycleItems
                : !headers && (reuse || (edit ? edit.operations.every((op) => op.type === "update") : this.fling))) &&
            numColumns === 1 &&
            !pin &&
            !this.split &&
            windows.length === 1;
        // Android protects both ends of a raw scrollTo until native confirms the move.
        const command = android && this.pin?.ownsOffset;
        if (command) this.commandPool ??= pool;
        // A split frame can have a gap even when its first and last rows cover the new bounds.
        this.split = windows.length > 1;
        if (this.split) windows.sort((a, b) => a - b);
        let through = -1;
        for (const start of windows) {
            // Resolve the end buffer before iOS acknowledges the jump. Discovering a shorter
            // prefix on the next commit can otherwise move the native scroll away from the end.
            const projected =
                (command && native) ||
                (jump && (start !== scroll || (inputs.ios && start !== end && Math.abs(start - jump.origin) > height)));
            const at = Math.max(0, Math.min(start, end)) - leading;
            const { top, bottom: limit } =
                start === this.approach?.start
                    ? { bottom: this.approach.bottom - leading, top: this.approach.top - leading }
                    : projected
                      ? { bottom: at + height, top: at }
                      : this.bounds(at, start === scroll ? native : undefined);
            let bottom = limit;
            // A taller measured row can push its neighbour just past the buffer.
            // Keep it for the next forward step without growing the window unboundedly.
            if (
                measured &&
                inputs.native &&
                this.forward &&
                windows.length === 1 &&
                !pin &&
                !headers &&
                previous.rows.length
            ) {
                const last = store.offset(previous.rows.at(-1)!.index);
                if (last >= bottom && last - bottom < (inputs.drawDistance ?? 250) / 2) bottom = last + 0.001;
            }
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
                edit.operations.every((op) => op.type === "splice" && op.index >= edit.previousLength)
            )
                first--;
            if (start === scroll) {
                this.startBuffered = first < store.length ? first : -1;
                this.endBuffered = first < store.length ? store.lastAt(bottom) : -1;
            }
            store.visit(Math.max(through + 1, first), bottom, append);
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
                    if (!jump && y !== scroll && y !== approach) continue;
                    const pos = headers.at(store, y - leading);
                    if (pos < 0) continue;
                    const current = headers.indices[pos];
                    if (y !== approach) include(headers.indices[pos - 1]);
                    include(current);
                    if (y === scroll) {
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
                const top = this.hostSticky ? rows[i].top : Math.min(line, nextTop - store.size(current));
                rows[i] = { ...rows[i], sticky: true, top };
            }
        }
        // Keep adjacent rows in spare slots. An animated scroll can also keep its
        // source as it mounts the destination, bounded to one buffered viewport.
        if (retainAdjacent && first !== undefined && available.size) {
            const start = Math.min(scroll - leading, store.total - height);
            const distance = inputs.drawDistance ?? 250;
            const limit = distance > 0 ? height + 2 * distance : 0;
            const capacity = this.fling ? Math.max(pool, rows.length * 2) : pool;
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
        const moved = reuse && this.reposition();
        // Recycled views are ordered by slot. A row can leave the buffer but
        // stay mounted unchanged, even if its position in this array changes.
        if (
            observed &&
            retainAdjacent &&
            !moved &&
            (!headers || this.nativeSticky) &&
            previousSticky === this.activeStickyIndex &&
            total === previous.total &&
            retainedCount === rows.length &&
            !available.size &&
            rows[0] === previous.rows[0]
        )
            return previous;

        // Native vertical rows keep their content where it was until another row claims the slot.
        const keep =
            !!inputs.native && !!inputs.recycleItems && !inputs.horizontal && !inputs.positionComponentInternal;
        let free: Map<string | undefined, number[]> | undefined;
        for (const row of available.values()) {
            if (keep && !row.sticky) {
                // A measurement in this update can move a row as it leaves.
                const top = store.offset(row.index);
                released.set(row.key, Math.abs(top - row.top) < 1e-7 ? row : { ...row, top });
            } else {
                free ??= new Map();
                this.discard(row.slot, row.type, free);
            }
        }
        if (!reuse) this.revalidate(edit, keep);
        let candidates: Row<T>[] | undefined;
        // On Android, reuse a warm row before touching empty slots left by a jump.
        // Other types can only reuse rows released before this update.
        const reclaim = (type: string | undefined) => {
            const spare = this.spare.get(type);
            if (spare && (!android || !released.size)) return this.take(spare, type);
            if (!released.size && !this.spare.size) return;
            if (!candidates) {
                const distance = (entry: Row<T>) =>
                    Math.max(this.startBuffered - entry.index, entry.index - this.endBuffered);
                candidates = [...released.values()].sort((a, b) => distance(b) - distance(a));
            }
            let i = candidates.findIndex((entry) => entry.type === type);
            if (i < 0) {
                if (spare) return this.take(spare, type);
                const other = this.spare.keys().next();
                if (!other.done) return this.take(this.spare.get(other.value)!, other.value);
                i = candidates.findIndex((entry) => !available.has(reuse ? entry.index : entry.key));
                if (i < 0) return;
            }
            const [taken] = candidates.splice(i, 1);
            released.delete(taken.key);
            return taken.slot;
        };
        let next = this.allocated;
        // Pair outgoing and incoming rows in the same order in either scroll direction.
        for (let i = 0; i < rows.length; i++) {
            const row = rows[forward ? i : rows.length - 1 - i];
            if (row.slot < 0) row.slot = free?.get(row.type)?.pop() ?? reclaim(row.type) ?? next++;
        }
        if (free) for (const [type, unused] of free) for (const slot of unused) this.discard(slot, type);
        // Keep the destination and its usual recycling pool. Extra slots can stay empty.
        if (!this.split && this.commandPool !== undefined) {
            for (const row of released.values()) {
                if (rows.length + released.size <= this.commandPool) break;
                released.delete(row.key);
                this.discard(row.slot, row.type);
            }
            this.commandPool = undefined;
        }
        this.allocated = next;
        this.frame = { generation: this.generation, rows, total };
        return this.frame;
    }

    private describe(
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
    private discard(slot: number, type: string | undefined, pool = this.spare) {
        const spare = pool.get(type);
        if (spare) spare.push(slot);
        else pool.set(type, [slot]);
    }

    // A measurement above a released row moves it with the content.
    private reposition() {
        const store = this.geometry;
        if (store === this.placed?.store && store.revision === this.placed.revision) return false;
        this.placed = { revision: store.revision, store };
        let moved = false;
        for (const row of this.released.values()) {
            const top = store.offset(row.index);
            if (Math.abs(top - row.top) < 1e-7) continue;
            this.released.set(row.key, { ...row, top });
            moved = true;
        }
        return moved;
    }

    // Follow each released row into new data and inputs. A row that cannot be followed empties its slot.
    private revalidate(edit: CollectionChange | undefined, keep: boolean) {
        const store = this.geometry;
        this.placed = undefined;
        // Array changes usually append or prepend. Other keys are not searched.
        const shift = store.length - this.dataLength;
        this.dataLength = store.length;
        for (const prior of [...this.released.values()]) {
            this.released.delete(prior.key);
            // A new key extractor can change identity without changing data or generation.
            const next = edit ? edit.relocate?.(prior.index, "render") : prior.index;
            const index =
                keep && next !== undefined && next >= 0
                    ? store.matchIndex(prior.key, next, edit ? 0 : shift)
                    : undefined;
            const row =
                index === undefined
                    ? undefined
                    : this.describe(index, store.offset(index), store.item(index), prior.key, prior);
            if (row && row.slot >= 0) this.released.set(row.key, row);
            else this.discard(prior.slot, prior.type);
        }
    }

    private take(spare: number[], type: string | undefined) {
        const slot = spare.pop();
        if (!spare.length) this.spare.delete(type);
        return slot;
    }
}

function reached(offset: number, source: number, landing: number) {
    return (offset - landing) * Math.sign(landing - source) >= -1;
}
