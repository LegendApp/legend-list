import type { Insets, LegendListRef, LegendListState } from "@/types.base";
import { Events } from "./Events";
import type { ListProps } from "./useViewport";
import type { Frame, Target, Viewport } from "./Viewport";

type Inset = Partial<Insets> | null | undefined;
type Ref = LegendListRef & {
    reportContentInsetForScrollInternal(inset: Inset): void;
    reportViewabilityInsetEndInternal(end: number): void;
};

// The public ref returns null when no row is on screen, despite its historical number type.
function visibleIndex(index: number) {
    return (index < 0 ? null : index) as number;
}

function sameOffsets(a: number[], b: number[]) {
    return a.length === b.length && a.every((offset, index) => offset === b[index]);
}

export class Controls<T> {
    props!: ListProps<T>;
    host?: React.RefObject<any>;
    observed?: number;
    intrinsic = 0;
    inferCross = false;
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
    interacted = false;
    enabled = true;
    active = false;
    adjustments = 0;
    hidden = false;
    measure?: (key: string) => void;
    inset: Inset;
    suppressFollow = false;
    occluded = 0;
    anchorOffset = 0;
    negativeRTL = false;
    nativeOffset(value: number, width = this.view.frame.total) {
        if (!this.view.inputs?.inverted) return value;
        return this.negativeRTL ? -value : Math.max(0, width - this.view.height - value);
    }
    get moving() {
        return !!this.pending;
    }
    detached = false;
    attach = () => {
        this.detached = false;
        return () => {
            this.detached = true;
            this.view.remember();
            this.events.dispose();
        };
    };
    private waiting?: () => void;
    // Called when an imperative scroll starts or ends, or row observers change.
    sampling?: () => void;
    private get pending() {
        return this.waiting;
    }
    private set pending(done: (() => void) | undefined) {
        const changed = !done !== !this.waiting;
        this.waiting = done;
        if (changed) this.sampling?.();
    }
    pendingKey?: () => void;
    private animation?: number;
    nextFrame(callback: FrameRequestCallback) {
        this.animation = requestAnimationFrame(callback);
    }
    drive?: (target: Target, animated: boolean) => boolean;
    onPhysicalScroll?: (offset: number) => void;
    private awaitingOffset?: number;
    private timeout?: ReturnType<typeof setTimeout>;
    private clearWait() {
        clearTimeout(this.timeout);
        this.timeout = undefined;
        this.awaitingOffset = undefined;
    }
    private arrived(offset: number) {
        // Another jump can start before finishJump releases this one on the next frame.
        if (this.view.jump) this.view.jump.origin = offset;
        this.clearWait();
        // A late measurement retargets the landing and writes again before it releases.
        if (this.view.landing && !this.measured) return this.hold();
        this.view.landing = undefined;
        if (this.pending) this.nextFrame(this.finishJump);
        else this.finishJump();
    }
    private get measured() {
        const v = this.view;
        return v.frame.rows.every((row) => row.fixed || v.geometry.known(row.index) !== undefined);
    }
    private hold() {
        clearTimeout(this.timeout);
        const left = (this.view.landing?.expires ?? 0) - performance.now();
        this.timeout = setTimeout(this.cancel, Math.max(0, Math.min(160, left)));
    }
    private get seekingStart() {
        return this.view.jump && this.awaitingOffset === 0 && this.props.onStartReached;
    }
    private resolve = () => {
        this.pending?.();
        this.pending = undefined;
    };
    // A native scroll command can be acknowledged a frame or more after React committed its destination.
    expectOffset(offset: number, retry?: (value: number) => void) {
        if (!this.pending || this.animation !== undefined) return;
        const sent = this.view.jump?.sent;
        if (sent) {
            if (sent.length >= 32) sent.shift();
            sent.push(offset);
        }
        if (offset === this.observed) return this.arrived(offset);
        this.awaitingOffset = offset;
        clearTimeout(this.timeout);
        // A lost native event must not block the caller or authorize a page load.
        if (this.seekingStart) this.timeout = setTimeout(this.resolve, 100);
        else if (retry && sent?.length === 1 && this.view.request && !("end" in this.view.request)) {
            // Fabric can drop the command during a destination commit. Only replay an unacknowledged jump.
            this.timeout = setTimeout(() => {
                if (this.view.scroll === offset) retry(offset);
                else this.finishJump();
            }, 500);
        } else this.timeout = setTimeout(this.finishJump, 500);
    }
    acknowledge(offset: number, epsilon: number, extent?: number) {
        const { awaitingOffset, view } = this;
        const jump = view.jump;
        if (
            jump &&
            extent !== undefined &&
            extent < view.frame.total - epsilon &&
            Math.abs(extent - view.height - offset) <= epsilon
        ) {
            this.cancel();
            return false;
        }
        // Native can report earlier writes even after acknowledging the last one in a batch.
        if (awaitingOffset !== undefined && Math.abs(offset - awaitingOffset) <= epsilon) {
            this.arrived(offset);
        } else if (
            jump?.sent.some((y, i, all) => (view.request || i < all.length - 1) && Math.abs(offset - y) <= epsilon)
        ) {
            // A superseded write can move the screen until the winning jump lands.
            if ((view.request || awaitingOffset !== undefined) && jump.origin !== offset) {
                jump.origin = offset;
                if (offset !== view.previousJump) this.publish(view.update({ refreshJump: true }));
            }
        } else if (awaitingOffset === undefined) return false;
        else if (jump && (!this.pending || !this.seekingStart) && Math.abs(jump.origin - offset) > epsilon) {
            this.cancel();
            return false;
        }
        return true;
    }
    webAnimating = false;
    private watchers = new Set<() => void>();
    notify() {
        for (const watch of this.watchers) watch();
    }
    private sampleTime = performance.now();
    private emitted?: number;
    private velocity = 0;
    // Compare samples from the same clock. Native events can arrive together after a JS stall.
    // The current layout already includes any correction since the preceding scroll event.
    scroll(delta: number, emitted?: number) {
        const now = performance.now();
        const elapsed =
            emitted !== undefined && this.emitted !== undefined && emitted > this.emitted
                ? emitted - this.emitted
                : now - this.sampleTime;
        this.emitted = emitted;
        this.sampleTime = now;
        this.velocity = delta / Math.max(1, elapsed);
        this.events.scroll(delta, Math.abs(this.velocity));
    }
    lastOffset = 0;
    // Native motion can begin once React commits and any intermediate jump has arrived.
    startMotion?: () => void;
    private resume() {
        const start = this.startMotion;
        this.startMotion = undefined;
        start?.();
    }
    cancelWrite?: () => void;
    scrollWithin?: (offset: number) => boolean;
    nativeWrite?: (offset: number) => void;
    events = new Events(this);
    constructor(
        readonly view: Viewport<T>,
        readonly publish: (frame: Frame<T>) => void,
    ) {}
    watch<V>(read: () => V, callback: (value: V) => void, seeded = true) {
        let last = read();
        const update = () => {
            const value = read();
            if (!seeded) {
                seeded = true;
                last = value;
                return;
            }
            if (Object.is(last, value)) return;
            if (Array.isArray(last) && Array.isArray(value) && sameOffsets(last, value)) return;
            last = value;
            callback(value);
        };
        this.watchers.add(update);
        return () => {
            this.watchers.delete(update);
        };
    }
    commit() {
        const { view } = this;
        // Keep resolving an end request while Android mounts its destination.
        if (view.jump?.waitingForSize) return;
        view.request = undefined;
        this.lastOffset = view.scroll;
        if (!view.jump) this.resume();
        if (this.pending && view.landing) {
            // Release an instant jump once its rows are measured and native reports the last write,
            // before a later append can move it.
            if (this.awaitingOffset === undefined) {
                if (!this.webAnimating && this.measured) this.cancel();
                else this.hold();
            }
        } else if (this.pending && this.animation === undefined && this.timeout === undefined) this.cancel();
        const auto = view.animate;
        view.animate = undefined;
        if (auto && !this.webAnimating) {
            if (this.pending) this.cancel();
            const native = this.host?.current;
            if ("end" in auto && native?.scrollTo && !native.getRawScrollOffset) {
                native.scrollTo({
                    animated: true,
                    [this.props.horizontal ? "x" : "y"]: this.nativeOffset(view.destination(auto)),
                });
            } else void this.move(auto);
        }
        this.events.commit();
        this.notify();
    }
    cancel = () => {
        const { view } = this;
        this.pendingKey = undefined;
        this.cancelWrite?.();
        if (this.animation !== undefined) cancelAnimationFrame(this.animation);
        this.animation = undefined;
        this.clearWait();
        this.startMotion = undefined;
        view.jump = undefined;
        view.request = view.landing = undefined;
        view.animate = undefined;
        this.resolve();
        this.webAnimating = false;
        view.fling = false;
        view.approach = undefined;
    };
    private finishJump = () => {
        const release = this.view.jump;
        this.cancel();
        if (release && !this.detached) this.onPhysicalScroll?.(this.view.scroll);
    };
    private abandonJump(issued?: number) {
        const jump = this.view.jump;
        this.cancel();
        if (jump) this.onPhysicalScroll?.(issued ?? this.observed ?? jump.origin);
    }
    private interrupt = () => {
        this.abandonJump();
        this.view.deferred = undefined;
        this.view.intent = false;
        this.notify();
    };
    gesture = (release = true) => {
        if (release) this.interrupt();
        else this.abandonJump();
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
        if (!("offset" in target) && !(this.webAnimating && view.inputs.getFixedItemSize)) {
            view.landing = { expires: performance.now() + 1000, target: this.follow(target) };
        }
        this.animation = undefined;
        view.request = target;
        this.publish(view.update({ target }));
    }
    // A data change can move the destination before it measures. Keep landing on its key.
    private follow(target: Target): Target {
        const { view } = this;
        const g = view.geometry;
        const length = g.length;
        const keep = view.inputs?.maintainVisibleContentPosition;
        if (!("index" in target) || !length || keep === false || (typeof keep === "object" && keep.data === false))
            return target;
        const at = Math.max(0, Math.min(Math.trunc(target.index), length - 1));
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
        if (animated && interrupted) this.abandonJump(interrupted.sent.at(-1));
        else this.cancel();
        this.emitted = undefined;
        this.sampleTime = performance.now();
        this.velocity = 0;
        view.deferred = undefined;
        view.intent = undefined;
        view.held = undefined;
        return new Promise<void>((done) => {
            this.pending = done;
            if (view.height && (animated || !interrupted) && this.drive?.(target, animated)) return;
            if (
                !animated &&
                view.height &&
                this.nativeWrite &&
                this.host?.current?.scrollTo &&
                !view.inputs.synchronous
            ) {
                view.jump = interrupted ?? { origin: this.observed ?? view.scroll, sent: [] };
            }
            this.land(target);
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
        if (index < 0 || index >= v.geometry.length) return Promise.resolve();
        v.geometry.resolveTarget(index);
        const start = v.leading + v.positionAtIndex(index) + itemOffset - (viewportMargin?.start ?? 0);
        const end =
            start +
            (viewportMargin?.start ?? 0) +
            (itemLength ?? v.geometry.size(index) - itemOffset) +
            (viewportMargin?.end ?? 0) -
            v.height;
        if (start < v.scroll || end > v.scroll)
            return this.move({ offset: start < v.scroll ? start : Math.min(start, end) }, animated);
        return Promise.resolve();
    }
    position = (key: string) => {
        const i = this.view.geometry.index(key);
        return i === undefined ? undefined : this.view.positionAtIndex(i);
    };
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
                if (index !== undefined) index = g.matchIndex(key, index, g.length - length);
                index ??= g.index(key);
                geometry = g;
                generation = v.generation;
                length = g.length;
            }
            return index === undefined ? undefined : v.positionAtIndex(index);
        };
    }
    private snap?: { key: unknown[]; value?: number[] };
    // The host's snap offsets in its scroll coordinates. Unchanged offsets keep their array.
    snapOffsets(indices: number[] | undefined) {
        const v = this.view;
        const inverted = v.inputs?.inverted && (this.negativeRTL || v.frame.total - v.height);
        const key = [indices, v.geometry, v.geometry.revision, v.leading, inverted];
        const last = this.snap;
        if (last && key.every((k, i) => Object.is(k, last.key[i]))) return last.value;
        const value = indices?.map((i) => this.nativeOffset(v.leading + v.positionAtIndex(i)));
        const same = last?.value && value && sameOffsets(value, last.value);
        this.snap = { key, value: same ? last.value : value };
        return this.snap.value;
    }
    private signal(name: string): unknown {
        const v = this.view;
        const p = this.props;
        const remaining = () => Math.max(0, v.frame.total - v.height - v.scroll);
        switch (name) {
            case "activeStickyIndex":
                return v.jump ? (this.events.last?.sticky ?? v.activeStickyIndex) : v.activeStickyIndex;
            case "isAtEnd":
                return remaining() <= 1;
            case "isAtStart":
                return v.scroll <= 1;
            case "isNearEnd":
                return remaining() <= v.height * (p.onEndReachedThreshold ?? 0.5);
            case "isNearStart":
                return v.scroll <= v.height * (p.onStartReachedThreshold ?? 0.5);
            case "isWithinMaintainScrollAtEndThreshold":
                return v.intent || v.nearEnd();
            case "isFollowingEnd":
                return !!v.intent;
            case "totalSize":
                return v.geometry.total;
            case "anchoredEndSpaceSize":
                return v.space;
            case "headerSize":
                return v.inputs?.header ?? 0;
            case "footerSize":
                return v.inputs?.footer ?? 0;
            case "otherAxisSize":
                return this.intrinsic;
            case "readyToRender":
                return !!v.height && (!this.inferCross || !v.geometry.length);
            case "snapToOffsets":
                return this.snapOffsets(this.props.snapToIndices);
            case "adaptiveRender":
                return this.mode;
            default:
                return this.state()[name as keyof LegendListState];
        }
    }
    mode: "normal" | "light" = "normal";
    state = (): LegendListState => {
        const v = this.view;
        const g = v.geometry;
        const { height, scroll, frame, start, end, startBuffered, endBuffered } = v;
        const p = this.props;
        const host = this.host?.current;
        const external = p.useWindowScroll || ("scrollElement" in p && p.scrollElement);
        const relative = external ? host?.getRawScrollOffset?.() : undefined;
        const physical = host?.getRawScrollOffset ? undefined : host?.getCurrentScrollOffset?.();
        const observed = Number.isFinite(physical) ? physical : (this.observed ?? scroll);
        const distanceFromEnd = Math.max(0, frame.total - height - scroll);
        const signal = (name: string) => this.signal(name) as boolean;
        return {
            activeStickyIndex: this.signal("activeStickyIndex") as number,
            contentLength: frame.total,
            data: p.data ?? [],
            dataKey: p.dataKey,
            distanceFromEnd: Math.max(0, frame.total - height - observed),
            elementAtIndex: (index) => v.elements.get(index),
            end: visibleIndex(end),
            endBuffered,
            getAverageItemSizes: () => g.snapshot().averages,
            indexByKey: (key) => g.index(key),
            isAtEnd: signal("isAtEnd"),
            isAtStart: signal("isAtStart"),
            isEndReached: !!this.events.end?.reached,
            isFollowingEnd: signal("isFollowingEnd"),
            isNearEnd: signal("isNearEnd"),
            isNearStart: signal("isNearStart"),
            isStartReached: !!this.events.start?.reached,
            isWithinMaintainScrollAtEndThreshold: signal("isWithinMaintainScrollAtEndThreshold"),
            listen: <K extends import("@/state/state").LegendListListenerType>(
                name: K,
                callback: (value: import("@/state/state").ListenerTypeValueMap[K]) => void,
            ) =>
                this.watch(
                    () => this.signal(name) as import("@/state/state").ListenerTypeValueMap[K],
                    callback,
                    !!v.height || name !== "totalSize",
                ),
            listenToPosition: (key, callback) =>
                this.watch(this.locate(key), (value) => {
                    if (value !== undefined) callback(value);
                }),
            positionAtIndex: v.positionAtIndex,
            positionByKey: this.position,
            // A keyboard taller than the list can move the native view beyond the capped inset.
            scroll: relative ?? (this.suppressFollow && distanceFromEnd === 0 ? Math.max(scroll, observed) : scroll),
            scrollLength: height,
            scrollVelocity: performance.now() - this.sampleTime < 1000 ? this.velocity : 0,
            sizeAtIndex: (index) => g.known(index),
            get sizes() {
                return g.snapshot().sizes;
            },
            start: visibleIndex(start),
            startBuffered,
        };
    };
    private refresh = () => this.publish(this.view.refresh());
    private report = (inset: Inset, suppressFollow = false) => {
        this.suppressFollow = suppressFollow;
        this.inset = inset;
        this.refresh();
    };
    ref: Ref = {
        anchorVisibleContent: ({ key, hold = true } = {}) => {
            const v = this.view;
            const g = v.geometry;
            const i = key === undefined ? v.start : g.index(key);
            if (i === undefined || i < 0 || i >= g.length) return;
            const anchor = { key: key ?? g.key(i), offset: v.scroll - v.leading - g.offset(i) };
            if (hold && !(this.props.maintainScrollAtEnd && this.state().isAtEnd))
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
        reportContentInset: this.report,
        reportContentInsetForScrollInternal: (inset) => this.report(inset, true),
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
            this.abandonJump();
            return new Promise<void>((done) => {
                this.pending = done;
                this.pendingKey = () => {
                    this.pendingKey = this.pending = undefined;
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
                this.publish(
                    v.update({
                        frame: v.frame,
                        measurements: [
                            [{ fixed: false, index, key }, this.props.horizontal ? size.width : size.height],
                        ],
                    }),
                );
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
