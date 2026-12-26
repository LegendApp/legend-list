import type { ListProps } from "@/hooks/useViewport";
import { isNative } from "@/platform/host";
import type { LegendListRef, LegendListState } from "@/types.base";
import { cancelFrame, timestamp } from "@/utils/clock";
import { getOptions } from "@/utils/getOptions";
import { type ScrollSamples, velocity } from "@/utils/getScrollVelocity";
import { abs, finite, max, min } from "@/utils/math";
import type { ContentInsetForScrollOptions, ReportedInset } from "@/viewportTypes";
import { Events } from "./Events";
import type { Frame, Measurement, Row, Target, Viewport } from "./Viewport";
import { sameValues } from "./validation";
import { nativeOffset, recordScroll } from "./window";

type Inset = ReportedInset | null | undefined;
type Ref = LegendListRef & {
    reportContentInsetForScrollInternal(inset: Inset, options?: ContentInsetForScrollOptions): void;
    reportViewabilityInsetEndInternal(end: number): void;
};

// The public ref returns null when no row is on screen, despite its historical number type.
function visibleIndex(index: number) {
    return (index < 0 ? null : index) as number;
}

export class Controls<T> {
    props!: ListProps<T>;
    placing?: boolean;
    host?: React.RefObject<any>;
    observed?: number;
    intrinsic = 0;
    inferCross?: boolean;
    growCross(size: number) {
        if (!this.inferCross || size <= this.intrinsic) return;
        this.intrinsic = size;
        this.notify();
        this.refresh();
    }
    fitCross(available: number) {
        this.inferCross = available < 10;
        // Keep the list's own automatic size, but don't let a stale minimum hold a narrowed viewport.
        if (this.inferCross || this.intrinsic <= available + 1) return;
        this.intrinsic = 0;
        this.notify();
    }
    interacted?: boolean;
    enabled = true;
    active = false;
    adjustments = 0;
    hidden?: boolean;
    readRow?: (batch: [Row<T>, number][], row: Row<T>) => void;
    cancelMeasure?: () => void;
    measure?: (key: string, source?: "onLayout") => void;
    measureRows(frame: Frame<T>, measurements: Measurement<T>[]) {
        if (!measurements.length || frame !== this.view.frame) return;
        const next = this.view.update({ frame, measurements });
        if (next !== frame) this.publish(next);
    }
    inset: Inset;
    suppressFollow?: boolean;
    // The opening that a gesture or a scroll to another place ended.
    private left?: number;
    occluded = 0;
    anchorOffset = 0;
    reversed?: boolean;
    get moving() {
        return !!this.pending;
    }
    detached?: boolean;
    attach = () => {
        this.detached = false;
        return () => {
            this.detached = true;
            this.view.remember();
            this.events.dispose();
        };
    };
    private pending?: () => void;
    // Called when an imperative scroll starts or ends, or row observers change.
    sampling?: () => void;
    private setPending(done?: () => void) {
        const changed = !!done !== this.moving;
        this.pending = done;
        if (changed) this.sampling?.();
    }
    pendingKey?: () => void;
    animation?: number;
    nextFrame(callback: FrameRequestCallback) {
        this.animation = requestAnimationFrame(callback);
    }
    motion?: {
        waitForEndLayout?(): boolean;
        drive(target: Target, animated: boolean, interrupted?: Viewport<T>["jump"], pending?: number): boolean;
        write?(offset: number): void;
        commit?(): void;
        cancel?(): void;
        follow?(): void;
    };
    observeScroll?: (offset: number) => void;
    // Native offsets that the list wrote on its own. See scrollTo in window.native.
    corrections?: { expires: number; offsets: number[] };
    // Native seeks wait for this offset. See nativeMotion.
    awaitingOffset?: number;
    private timeout?: ReturnType<typeof setTimeout>;
    expire(ms: number, onTimeout: () => void) {
        clearTimeout(this.timeout);
        this.timeout = setTimeout(onTimeout, ms);
    }
    clear() {
        clearTimeout(this.timeout);
        this.timeout = this.awaitingOffset = undefined;
    }
    // A React commit and a native receipt can arrive in either order. Both wait
    // for the destination to measure before releasing an instant jump.
    waitForRows() {
        const { landing } = this.view;
        if (
            !landing ||
            ((isNative || !this.webAnimating) &&
                !(isNative && this.motion?.waitForEndLayout?.()) &&
                !this.view.needsRows(true))
        )
            return false;
        this.expire(max(0, min(160, landing.expires - timestamp())), this.finish);
        return true;
    }
    finish = () => {
        this.cancel();
        // A final scroll event isn't guaranteed after motion deferred the edge callbacks.
        if (!this.detached) this.events.edges();
    };
    resolve = () => {
        this.pending?.();
        this.setPending();
    };
    webAnimating?: boolean | "follow";
    private watchers = new Set<() => void>();
    notify() {
        this.watchers.forEach((watch) => watch());
    }
    private history: ScrollSamples["scrollHistory"] = [];
    private clock?: number;
    scroll(delta: number, emitted?: number) {
        const now = timestamp();
        // Accumulate only motion since the corrected viewport, excluding measurement writes.
        const history = this.history;
        const next = (history.at(-1)?.scroll ?? 0) + delta;
        this.clock = recordScroll(history, next, now, emitted, this.clock);
        const { height, inputs } = this.view;
        const jumped = height > 0 && abs(delta) > (isNative ? 2 * height : height);
        // A macOS scrollbar seek is not a fling. Native touch flings can span multiple screens.
        if (isNative && jumped && inputs.synchronous === "macos") history.length = 0;
        const speed = abs(velocity(history, now));
        this.events.scroll(delta, speed, jumped);
        return speed;
    }
    scrollWithin?: (offset: number) => boolean;
    events = new Events(this);
    constructor(
        readonly view: Viewport<T>,
        readonly publish: (frame: Frame<T>) => void,
    ) {}
    watch<V>(read: () => V, callback: (value: V) => void, seeded = true) {
        let last = read();
        const update = () => {
            const value = read();
            if (seeded && Object.is(last, value)) return;
            last = value;
            if (seeded) callback(value);
            else seeded = true;
        };
        this.watchers.add(update);
        return () => {
            this.watchers.delete(update);
        };
    }
    commit() {
        const { view } = this;
        // Keep resolving an end request while Android mounts its destination.
        if (isNative && view.jump?.waiting) return;
        view.request = undefined;
        this.motion?.commit?.();
        if (this.moving && this.awaitingOffset === undefined) {
            const busy = view.landing
                ? this.waitForRows()
                : (isNative && view.fling) || this.animation !== undefined || this.timeout !== undefined;
            if (!busy) this.cancel();
        }
        const auto = view.animate;
        view.animate = undefined;
        if ((isNative || !this.webAnimating) && auto) {
            if (this.moving) this.cancel();
            if (isNative && "end" in auto) this.motion?.follow?.();
            else {
                void this.move(auto);
                if (this.webAnimating && "end" in auto) this.webAnimating = "follow";
            }
        }
        this.events.commit();
        this.notify();
    }
    cancel = () => {
        const { view } = this;
        this.pendingKey = undefined;
        this.motion?.cancel?.();
        cancelFrame(this.animation);
        this.animation = undefined;
        this.clear();
        view.jump = view.late = view.approach = view.request = view.landing = view.animate = undefined;
        this.resolve();
        if (!isNative) this.webAnimating = false;
        view.fling = false;
    };
    finishJump = () => {
        // Without a receipt for the last write, the host is where it last reported.
        this.releaseJump(this.view.jump?.reported ?? this.view.scroll);
    };
    private releaseJump(issued?: number) {
        const { awaitingOffset, view } = this;
        const { jump } = view;
        this.cancel();
        if (!isNative || !jump || this.detached) return;
        // UIKit can still apply a write after the reader stops the jump.
        if (view.inputs?.ios && issued === undefined && awaitingOffset !== undefined) {
            view.late = { held: true, sent: jump.sent };
            this.expire(500, () => {
                view.late = undefined;
                this.publish(view.update({ refreshJump: true }));
            });
        }
        this.observeScroll?.(issued ?? this.observed ?? jump.origin);
    }
    private interrupt = () => {
        this.releaseJump();
        this.view.deferred = undefined;
        this.view.intent = false;
        this.left = this.view.opening;
        this.notify();
    };
    gesture = (release = true) => {
        if (release) this.interrupt();
        else this.releaseJump();
        this.left = this.view.opening;
        if (!this.interacted) {
            this.interacted = true;
            this.events.visibility();
        }
        this.view.held = undefined;
        this.props.onUserScroll?.();
    };
    land(target: Target) {
        const { view } = this;
        // Rows above or at the destination can measure after the first scroll write.
        if ((isNative || !this.webAnimating || !view.inputs.getFixedItemSize) && !("offset" in target)) {
            view.landing = { expires: timestamp() + 1000, target: this.follow(target) };
        }
        this.animation = undefined;
        if (this.webAnimating) this.webAnimating = true;
        view.request = target;
        this.publish(view.update({ target }));
    }
    // A data change can move the destination before it measures. Keep landing on its key.
    follow(target: Target): Target {
        const { view } = this;
        const g = view.geometry;
        const length = g.length;
        // A native scroll to a key follows it even when the list doesn't keep its position.
        const keep = isNative && "key" in target ? undefined : view.inputs?.maintainVisibleContentPosition;
        if (!("index" in target) || !length || keep === false || getOptions(keep)?.data === false) return target;
        const at = max(0, min(Math.trunc(target.index), length - 1));
        const key = g.key(at);
        return {
            ...target,
            get index() {
                const current = view.geometry;
                return current.matchIndex(key, at, current.length - length) ?? current.index(key) ?? at;
            },
        };
    }
    private move(target: Target, animated = true) {
        if (this.detached) return Promise.resolve();
        const view = this.view;
        const interrupted = view.jump;
        // UIKit may still apply a short scroll or a jump interrupted by a drag.
        const pending =
            isNative && view.inputs?.ios
                ? (this.awaitingOffset ?? (view.deferred ? view.late?.sent.at(-1) : undefined))
                : undefined;
        if (isNative && animated && interrupted) this.releaseJump(interrupted.sent.at(-1));
        else this.cancel();
        this.history.length = 0;
        this.clock = undefined;
        view.lastFastFlingAt = -Infinity;
        // The earlier write can report momentum end while the finger is still down.
        if (animated || pending === undefined) view.deferred = undefined;
        view.intent = view.held = undefined;
        if (!("end" in target) || target.viewOffset) this.left = view.opening;
        return new Promise<void>((done) => {
            this.setPending(done);
            if (!view.height || !this.motion?.drive(target, animated, interrupted, pending)) this.land(target);
        });
    }
    private itemIndex(item: T) {
        const { geometry: g } = this.view;
        for (let i = 0; i < g.length; i++) if (g.item(i) === item) return i;
        return -1;
    }
    private into({
        index,
        itemOffset = 0,
        itemLength,
        viewportMargin,
        animated,
    }: Parameters<Ref["scrollIndexIntoView"]>[0]) {
        const v = this.view;
        if (index >= 0 && index < v.geometry.length) {
            v.geometry.resolveRows(index);
            const top = v.leading + v.positionAtIndex(index) + itemOffset;
            const start = top - (viewportMargin?.start ?? 0);
            const end =
                top + (itemLength ?? v.geometry.size(index) - itemOffset) + (viewportMargin?.end ?? 0) - v.height;
            const offset = min(start, max(end, v.scroll));
            if (offset !== v.scroll) return this.move({ offset }, animated);
        }
        return Promise.resolve();
    }
    position = (key: string) => this.locate(key)();
    // Resolve a key again only after a data change. Probe its old and shifted index before scanning.
    private locate(key: string) {
        let geometry: typeof this.view.geometry | undefined;
        let generation: number;
        let length = 0;
        let index: number | undefined;
        return () => {
            const v = this.view;
            const g = v.geometry;
            if (generation !== v.generation || geometry !== g) {
                if (index !== undefined) index = g.follow(key, index, g.length - length);
                index ??= g.index(key);
                geometry = g;
                generation = v.generation;
                length = g.length;
            }
            return index === undefined ? undefined : v.positionAtIndex(index);
        };
    }
    private snap?: { key: unknown[]; value: number[] };
    // The host's snap offsets in its scroll coordinates. Unchanged offsets keep their array.
    snapOffsets(indices: number[] | undefined) {
        if (!indices) return;
        const { view: v } = this;
        const inverted = v.inputs?.inverted && (this.reversed || v.endOffset);
        const key = [indices, v.geometry, v.geometry.revision, v.leading, inverted];
        const last = this.snap;
        if (last && sameValues(key, last.key)) return last.value;
        let value = indices.map((i) => nativeOffset(this, v.leading + v.positionAtIndex(i)));
        if (last && sameValues(value, last.value)) value = last.value;
        this.snap = { key, value };
        return value;
    }
    // The listenable values that getState also returns.
    private flags() {
        const { view: v, props: p } = this;
        const remaining = max(0, v.endOffset - v.scroll);
        return {
            activeStickyIndex:
                isNative && v.jump ? (this.events.last?.sticky ?? v.activeStickyIndex) : v.activeStickyIndex,
            isAtEnd: remaining <= 1,
            isAtStart: v.scroll <= 1,
            isFollowingEnd: !!v.intent || this.webAnimating === "follow",
            isNearEnd: remaining <= v.height * (p.onEndReachedThreshold ?? 0.5),
            isNearStart: v.scroll <= v.height * (p.onStartReachedThreshold ?? 0.5),
            isWithinMaintainScrollAtEndThreshold: !!v.intent || v.nearEnd(),
        };
    }
    private signal(name: string): unknown {
        const v = this.view;
        const { geometry: g, inputs } = v;
        const values: Record<string, unknown> = {
            ...this.flags(),
            adaptiveRender: this.mode,
            anchoredEndSpaceSize: v.space,
            footerSize: inputs?.footer ?? 0,
            headerSize: inputs?.header ?? 0,
            get lastItemKeys() {
                v.lastItemKeys ??= Array.from({ length: min(g.columns, g.length) }, (_, i) => g.key(g.length - 1 - i));
                return v.lastItemKeys;
            },
            otherAxisSize: this.intrinsic,
            readyToRender: !!v.height && (!this.inferCross || !g.length),
            totalSize: g.total,
        };
        return name === "snapToOffsets" ? this.snapOffsets(this.props.snapToIndices) : values[name];
    }
    mode: "normal" | "light" = "normal";
    state = (): LegendListState => {
        const { view: v, props: p } = this;
        const { geometry: g, height, scroll, frame } = v;
        const host = this.host?.current;
        const relative = isNative ? undefined : this.events.relativeOffset?.();
        const physical = isNative || !host?.getRawScrollOffset ? host?.getCurrentScrollOffset?.() : undefined;
        const observed = finite(physical) ? physical : (this.observed ?? scroll);
        return {
            ...this.flags(),
            contentLength: frame.total,
            data: p.data ?? [],
            dataKey: p.dataKey,
            distanceFromEnd: max(0, frame.total - height - observed),
            elementAtIndex: (index) => v.elements.get(index),
            end: visibleIndex(v.end),
            endBuffered: v.endBuffered,
            getAverageItemSizes: () => g.averages(),
            indexByKey: (key) => g.index(key),
            isEndReached: !!this.events.end?.reached,
            isStartReached: !!this.events.start?.reached,
            listen: <K extends import("@/listeners").LegendListListenerType>(
                name: K,
                callback: (value: import("@/listeners").ListenerTypeValueMap[K]) => void,
            ) =>
                this.watch(
                    () => this.signal(name) as import("@/listeners").ListenerTypeValueMap[K],
                    callback,
                    !!v.height || (name !== "totalSize" && name !== "lastItemKeys"),
                ),
            listenToPosition: (key, callback) =>
                this.watch(this.locate(key), (value) => {
                    if (value !== undefined) callback(value);
                }),
            positionAtIndex: v.positionAtIndex,
            positionByKey: this.position,
            // A keyboard taller than the list can move the native view beyond the capped inset.
            scroll: relative ?? (this.view.driven && scroll >= frame.total - height ? max(scroll, observed) : scroll),
            scrollLength: height,
            scrollVelocity: velocity(this.history, timestamp()),
            sizeAtIndex: (index) => g.known(index),
            get sizes() {
                return g.knownSizes;
            },
            start: visibleIndex(v.start),
            startBuffered: v.startBuffered,
        };
    };
    private refresh = () => this.publish(this.view.refresh());
    private report = (inset: Inset, driven = false, suppressFollow = driven) => {
        this.view.driven = driven;
        this.suppressFollow = suppressFollow;
        // Undefined means the scroll view has not reported yet.
        this.inset = inset ?? null;
        this.refresh();
    };
    ref: Ref = {
        anchorVisibleContent: ({ key, hold = true } = {}) => {
            const v = this.view;
            const g = v.geometry;
            const i = key === undefined ? v.start : (g.index(key) ?? -1);
            if (i < 0 || i >= g.length) return;
            const anchor = { key: key ?? g.key(i), offset: v.scroll - v.leading - g.offset(i) };
            if (hold && !(this.props.maintainScrollAtEnd && this.flags().isAtEnd))
                v.held = { index: i, key: anchor.key };
            return anchor;
        },
        cancelScroll: this.interrupt,
        clearCaches: (options) => this.publish(this.view.reset(options?.mode)),
        flashScrollIndicators: () => this.host?.current?.flashScrollIndicators?.(),
        getAnimatableRef: () => this.host?.current?.getNativeScrollRef?.() ?? this.host?.current,
        getNativeScrollRef: () => this.host?.current,
        getScrollableNode: () => this.host?.current?.getScrollableNode?.(),
        getScrollResponder: () => this.host?.current?.getScrollResponder?.(),
        getState: this.state,
        recordInteraction: () => {
            this.interacted = true;
            this.refresh();
        },
        reportContentInset: (inset) => this.report(inset),
        reportContentInsetForScrollInternal: (inset, options) => {
            // The keyboard moves the content from the offset it saw when it started. An inset that
            // arrives while the list still opens at its end has to move that end too.
            const { opening = 0 } = this.view;
            const atEnd = this.props.initialScrollAtEnd && opening !== this.left && timestamp() < opening;
            this.report(inset, true, !(options?.keepInitialScrollAtEnd && atEnd));
        },
        reportViewabilityInsetEndInternal: (end) => {
            this.occluded = end;
            this.refresh();
        },
        scrollIndexIntoView: (options) => this.into(options),
        scrollItemIntoView: (options) => this.into({ ...options, index: this.itemIndex(options.item) }),
        scrollToEnd: (options) => this.move({ end: true, viewOffset: options?.viewOffset }, options?.animated),
        scrollToIndex: (options) => this.move(options, options.animated),
        scrollToItem: (options) => {
            const index = this.itemIndex(options.item);
            return index < 0 ? Promise.resolve() : this.move({ ...options, index }, options.animated);
        },
        scrollToKey: (options) => {
            if (this.detached) return Promise.resolve();
            // A batched update can move, insert or remove the key before layout.
            this.releaseJump();
            return new Promise<void>((done) => {
                this.setPending(done);
                this.pendingKey = () => {
                    this.pendingKey = undefined;
                    this.setPending();
                    const found = this.view.geometry.index(options.key);
                    if (found === undefined) done();
                    else void this.move({ ...options, index: found }, options.animated).then(done);
                };
                this.refresh();
            });
        },
        scrollToOffset: (options) => this.move(options, options.animated),
        setItemSize: (key, size) => {
            const v = this.view;
            const index = v.geometry.index(key);
            if (index !== undefined)
                this.measureRows(v.frame, [
                    [{ fixed: false, index, key }, this.props.horizontal ? size.width : size.height],
                ]);
        },
        setScrollProcessingEnabled: (enabled) => {
            this.enabled = enabled;
        },
        setVisibleContentAnchorOffset: (value) => {
            this.anchorOffset = typeof value === "function" ? value(this.anchorOffset) : value;
            this.refresh();
        },
    };
}
