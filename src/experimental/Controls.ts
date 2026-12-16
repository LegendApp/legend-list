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

export class Controls<T> {
    props!: ListProps<T>;
    host?: React.RefObject<any>;
    velocity = 0;
    observed?: number;
    intrinsic = 0;
    inferCross = false;
    growCross(size: number) {
        if (!this.inferCross || size <= this.intrinsic) return;
        this.intrinsic = size;
        for (const watch of this.watchers) watch();
        this.refresh();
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
    private pending?: () => void;
    animation?: number;
    drive?: (target: Target, animated: boolean) => boolean;
    onPhysicalScroll?: (offset: number) => void;
    private awaitingOffset?: number;
    private get seekingStart() {
        return this.view.jump && this.awaitingOffset === 0 && this.props.onStartReached;
    }
    private resolve = () => {
        this.pending?.();
        this.pending = undefined;
    };
    // A native scroll command can be acknowledged a frame or more after React committed its destination.
    expectOffset(offset: number, retry?: (value: number) => void) {
        if (!this.pending || this.animation !== undefined || this.view.landing) return;
        const sent = this.view.jump?.sent;
        if (sent) {
            if (sent.length >= 32) sent.shift();
            sent.push(offset);
        }
        if (offset === this.observed) {
            this.animation = requestAnimationFrame(this.finishJump);
            return;
        }
        this.awaitingOffset = offset;
        clearTimeout(this.quiet);
        // A lost native event must not block the caller or authorize a page load.
        if (this.seekingStart) this.quiet = setTimeout(this.resolve, 100);
        else if (retry && sent?.length === 1 && this.view.request && !("end" in this.view.request)) {
            // Fabric can drop the command during a destination commit. Only replay an unacknowledged jump.
            this.quiet = setTimeout(() => {
                if (this.awaitingOffset === offset && this.view.scroll === offset) retry(offset);
                else this.finishJump();
            }, 500);
        } else this.quiet = setTimeout(this.finishJump, 500);
    }
    acknowledge(offset: number, epsilon: number, extent?: number) {
        const jump = this.view.jump;
        if (
            jump &&
            extent !== undefined &&
            extent < this.view.frame.total - epsilon &&
            Math.abs(extent - this.view.height - offset) <= epsilon
        ) {
            this.cancel();
            return false;
        }
        // Native can report earlier writes even after acknowledging the last one in a batch.
        const previous = jump?.sent.some(
            (y, i, all) => (this.view.request || i < all.length - 1) && Math.abs(offset - y) <= epsilon,
        );
        if (this.awaitingOffset === undefined) return !!previous;
        if (Math.abs(offset - this.awaitingOffset) <= epsilon) {
            this.awaitingOffset = undefined;
            if (this.pending) this.animation = requestAnimationFrame(this.finishJump);
            else this.finishJump();
        } else if (
            jump &&
            (!this.pending || !this.seekingStart) &&
            !previous &&
            Math.abs(jump.origin - offset) > epsilon
        ) {
            this.cancel();
            return false;
        }
        return jump?.paced === undefined;
    }
    motionStart?: number;
    finishMotion?: () => void;
    private quiet?: ReturnType<typeof setTimeout>;
    watchers = new Set<() => void>();
    private lastTime = 0;
    lastOffset = 0;
    afterCommit?: () => void;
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
            } else if (
                Array.isArray(last) &&
                Array.isArray(value) &&
                last.length === value.length &&
                last.every((v, i) => v === value[i])
            )
                return;
            else if (!Object.is(last, value)) {
                last = value;
                callback(value);
            }
        };
        this.watchers.add(update);
        return () => {
            this.watchers.delete(update);
        };
    }
    commit() {
        // Keep resolving an end request while Android mounts its destination.
        if (this.view.jump?.waitingForSize) return;
        this.view.request = undefined;
        const now = performance.now();
        const offset = this.view.scroll;
        if (this.lastTime && now > this.lastTime) this.velocity = (offset - this.lastOffset) / (now - this.lastTime);
        this.lastTime = now;
        this.lastOffset = offset;
        const dispatch = this.afterCommit;
        this.afterCommit = undefined;
        dispatch?.();
        if (this.pending && this.view.landing) {
            clearTimeout(this.quiet);
            this.quiet = setTimeout(this.cancel, Math.max(0, Math.min(160, this.view.landing.expires - now)));
        } else if (
            this.pending &&
            this.animation === undefined &&
            this.quiet === undefined &&
            this.awaitingOffset === undefined
        )
            this.cancel();
        const auto = this.view.animate;
        this.view.animate = undefined;
        if (auto && this.motionStart === undefined) {
            if (this.pending) this.cancel();
            const native = this.host?.current;
            if ("end" in auto && native?.scrollTo && !native.getRawScrollOffset) {
                native.scrollTo({
                    animated: true,
                    [this.props.horizontal ? "x" : "y"]: this.nativeOffset(this.view.destination(auto)),
                });
            } else void this.move(auto);
        }
        this.events.commit();
        for (const watch of this.watchers) watch();
    }
    cancel = () => {
        this.cancelWrite?.();
        if (this.animation !== undefined) cancelAnimationFrame(this.animation);
        this.animation = undefined;
        this.awaitingOffset = undefined;
        clearTimeout(this.quiet);
        this.quiet = undefined;
        this.view.jump = undefined;
        this.view.request = this.view.landing = undefined;
        this.view.animate = undefined;
        this.resolve();
        this.motionStart = this.view.motionOffset = undefined;
        this.view.fling = this.afterCommit = undefined;
        this.finishMotion?.();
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
        for (const watch of this.watchers) watch();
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
        // The destination can still move when the rows above it finish laying out.
        if (this.animation !== undefined && !("offset" in target) && !this.view.inputs.getFixedItemSize) {
            this.view.landing = { expires: performance.now() + 1000, target };
        }
        this.animation = undefined;
        this.view.request = target;
        this.publish(this.view.update({ target }));
    }
    private move(target: Target, animated = true) {
        if (this.detached) return Promise.resolve();
        const view = this.view;
        const interrupted = view.jump;
        const paced = view.motionOffset !== undefined ? this.lastOffset : undefined;
        if (animated && interrupted && interrupted.sent.at(-1) !== view.scroll)
            this.abandonJump(interrupted.sent.at(-1));
        else this.cancel();
        view.deferred = undefined;
        view.intent = undefined;
        view.held = undefined;
        return new Promise<void>((done) => {
            this.pending = done;
            if (view.height && (animated || (!interrupted && paced === undefined)) && this.drive?.(target, animated))
                return;
            if (
                !animated &&
                view.height &&
                this.nativeWrite &&
                this.host?.current?.scrollTo &&
                !view.inputs.synchronous
            ) {
                view.jump = interrupted ?? { origin: this.observed ?? view.scroll, paced, sent: [] };
            }
            const start = performance.now(),
                from = view.scroll;
            const step = () => {
                const t = Math.min(1, (performance.now() - start) / 250);
                if (t < 1) {
                    const to = view.destination(target);
                    this.publish(view.update({ target: { offset: to + (from - to) * (1 - t) ** 3 } }));
                    this.animation = requestAnimationFrame(step);
                } else this.land(target);
            };
            if (animated && view.height && typeof requestAnimationFrame === "function") {
                this.motionStart = from;
                this.animation = requestAnimationFrame(step);
            } else this.land(target);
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
    private signal(name: string): unknown {
        const v = this.view;
        switch (name) {
            case "totalSize":
                return v.geometry.total;
            case "anchoredEndSpaceSize":
                return v.space;
            case "headerSize":
                return v.inputs?.header ?? 0;
            case "footerSize":
                return v.inputs?.footer ?? 0;
            case "numContainers":
                return v.frame.rows.length;
            case "numContainersPooled":
                return v.allocated;
            case "otherAxisSize":
                return this.intrinsic;
            case "readyToRender":
                return !!v.height && (!this.inferCross || !v.geometry.length);
            case "snapToOffsets":
                return this.props.snapToIndices?.map(v.positionAtIndex);
            case "lastItemKeys": {
                const g = v.geometry;
                return Array.from({ length: Math.min(g.length, this.props.numColumns ?? 1) }, (_, i) => {
                    const index = g.length - 1 - i;
                    return g.key(index, g.item(index));
                });
            }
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
        const { height, scroll, frame, activeStickyIndex, start, end, startBuffered, endBuffered } = v;
        const p = this.props;
        const host = this.host?.current;
        const external = p.useWindowScroll || ("scrollElement" in p && p.scrollElement);
        const relative = external ? host?.getRawScrollOffset?.() : undefined;
        const physical = host?.getRawScrollOffset ? undefined : host?.getCurrentScrollOffset?.();
        const observed = Number.isFinite(physical) ? physical : (this.observed ?? scroll);
        const distanceFromEnd = Math.max(0, frame.total - height - scroll);
        const near = v.intent || v.nearEnd();
        const isNearEnd = distanceFromEnd <= height * (p.onEndReachedThreshold ?? 0.5);
        const isNearStart = scroll <= height * (p.onStartReachedThreshold ?? 0.5);
        return {
            activeStickyIndex: v.jump ? (this.events.last?.sticky ?? activeStickyIndex) : activeStickyIndex,
            contentLength: frame.total,
            data: p.data ?? [],
            dataKey: p.dataKey,
            distanceFromEnd: Math.max(0, frame.total - height - observed),
            elementAtIndex: (index) => v.elements.get(index),
            end: visibleIndex(end),
            endBuffered,
            getAverageItemSizes: () => g.snapshot().averages,
            indexByKey: (key) => g.index(key),
            isAtEnd: distanceFromEnd <= 1,
            isAtStart: scroll <= 1,
            isEndReached: !!this.events.end?.reached,
            isFollowingEnd: !!v.intent,
            isNearEnd,
            isNearStart,
            isStartReached: !!this.events.start?.reached,
            isWithinMaintainScrollAtEndThreshold: near,
            listen: <K extends import("@/state/state").LegendListListenerType>(
                name: K,
                callback: (value: import("@/state/state").ListenerTypeValueMap[K]) => void,
            ) =>
                name === "lastPositionUpdate"
                    ? this.watch(
                          () => (this.host?.current?.getContentNode ? v.frame : undefined),
                          () => (callback as (timestamp: number) => void)(Date.now()),
                      )
                    : this.watch(
                          () => this.signal(name) as import("@/state/state").ListenerTypeValueMap[K],
                          callback,
                          !!v.height || (name !== "totalSize" && name !== "lastItemKeys"),
                      ),
            listenToPosition: (key, callback) =>
                this.watch(
                    () => this.position(key),
                    (value) => {
                        if (value !== undefined) callback(value);
                    },
                ),
            positionAtIndex: v.positionAtIndex,
            positionByKey: this.position,
            scroll: relative ?? v.motionOffset ?? scroll,
            scrollLength: height,
            scrollVelocity: this.velocity,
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
            const anchor = { key: key ?? g.key(i, g.item(i)), offset: v.scroll - v.leading - g.offset(i) };
            if (hold && !(this.props.maintainScrollAtEnd && this.state().isAtEnd)) v.held = anchor;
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
            const find = () => this.view.geometry.index(options.key);
            const index = find();
            if (index !== undefined) return this.move({ ...options, index }, options.animated);
            if (this.detached) return Promise.resolve();
            // A key requested alongside a React update can arrive with the next committed data.
            this.abandonJump();
            return new Promise<void>((done) => {
                const stop = this.watch(
                    () => this.view.generation,
                    () => {
                        const found = find();
                        if (found === undefined) return;
                        stop();
                        this.pending = undefined;
                        void this.move({ ...options, index: found }, options.animated).then(done);
                    },
                );
                this.pending = () => {
                    stop();
                    done();
                };
                this.quiet = setTimeout(this.cancel, 800);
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
