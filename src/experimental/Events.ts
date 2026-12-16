import type {
    AdaptiveRender,
    LegendListState,
    ViewAmountToken,
    ViewabilityConfigCallbackPair,
    ViewToken,
} from "@/types.base";
import type { Controls } from "./Controls";

type Observer = { key: string; id?: string; notify: (value: ViewAmountToken) => void };
type Group = { visible: Map<string, ViewAmountToken>; since: Map<string, number> };

type Delivery = {
    data: unknown;
    revision?: number;
    length: number;
    total: number;
    pending: boolean;
    fromData: boolean;
    reached: boolean;
};

export class Events<T> {
    start?: Delivery;
    end?: Delivery;
    private prepared = false;
    prepare = () => {
        this.prepared = true;
    };
    scroll(delta: number) {
        if (!this.prepared || !delta) return;
        this.prepared = false;
        const edge = delta < 0 ? "start" : "end";
        const last = this[edge];
        if (last?.fromData) last.fromData = false;
        else if (!last?.pending) this[edge] = undefined;
    }
    private edges() {
        const { props: p, view: v, moving } = this.controls;
        const data = p.dataSource ?? p.data;
        const revision = p.dataSource?.getRevision();
        const { total } = v.frame;
        const { length } = v.geometry;
        for (const side of ["end", "start"] as const) {
            const start = side === "start";
            const threshold = v.height * ((start ? p.onStartReachedThreshold : p.onEndReachedThreshold) ?? 0.5);
            const distance = start ? v.scroll : total - v.height - v.scroll;
            const previous = this[side];
            const inside = (!start && total < v.height) || (threshold > 0 && Math.abs(distance) <= threshold);
            // A final empty page may retain real padding, a header or a footer.
            const { insetStart, insetEnd, header, footer } = v.inputs;
            const emptyPage = !start && previous?.length && (insetStart || insetEnd || header || footer);
            if ((!length && !emptyPage) || !inside) {
                if (previous) previous.reached = false;
                if (!length || (Math.abs(distance) >= 1.3 * threshold && !previous?.pending)) this[side] = undefined;
                continue;
            }
            if (moving || !(start ? p.onStartReached : p.onEndReached) || previous?.pending) continue;
            const fromData =
                !!previous &&
                (previous.length !== length ||
                    (previous.total !== total && (previous.data !== data || previous.revision !== revision)));
            if (previous && !fromData) continue;
            // Publish first so synchronous page edits cannot request the same page again.
            const sent: Delivery = {
                data,
                fromData,
                length,
                pending: true,
                reached: true,
                revision,
                total,
            };
            this[side] = sent;
            let result: PromiseLike<unknown> | undefined;
            try {
                result = (start
                    ? p.onStartReached!({ distanceFromStart: distance })
                    : p.onEndReached!({ distanceFromEnd: distance })) as unknown as PromiseLike<unknown> | undefined;
            } finally {
                if (typeof result?.then !== "function") sent.pending = false;
            }
            if (sent.pending) {
                const settle = () => {
                    sent.pending = false;
                    if (this[side] === sent)
                        requestAnimationFrame(() => {
                            if (this[side] === sent) this.edges();
                        });
                };
                result!.then(settle, settle);
            }
        }
    }

    private started = performance.now();
    private last?: LegendListState;
    private metrics?: { headerSize: number; footerSize: number };
    private anchor?: string;
    private readyIndex?: number;
    private space?: number;
    private groups = new Map<string, Group>();
    private observers = new Set<Observer>();
    private amounts?: Map<string, ViewAmountToken>;
    subscribe(observer: Observer) {
        this.observers.add(observer);
        const { id, key, notify } = observer;
        if (!this.amounts) this.visibility();
        else {
            const current = id === undefined ? this.amounts.get(key) : this.groups.get(id)?.visible.get(key);
            if (current) notify(current);
        }
        return () => {
            this.observers.delete(observer);
            const { onViewableItemsChanged, viewabilityConfigCallbackPairs } = this.controls.props;
            if (!this.observers.size && !onViewableItemsChanged && !viewabilityConfigCallbackPairs) {
                clearTimeout(this.timer);
                this.amounts = undefined;
                this.groups.clear();
            }
        };
    }
    private timer?: ReturnType<typeof setTimeout>;
    private idle?: ReturnType<typeof setTimeout>;
    constructor(readonly controls: Controls<T>) {}
    dispose = () => {
        clearTimeout(this.timer);
        clearTimeout(this.idle);
        this.start = this.end = undefined;
        this.controls.cancel();
    };
    private adaptive(next: AdaptiveRender, reason: "initial" | "ready" | "scroll") {
        const c = this.controls;
        if (next !== c.mode || reason === "initial") {
            c.mode = next;
            c.props.experimental_adaptiveRender?.onChange?.(next, reason);
            for (const update of c.watchers) update();
        }
    }
    commit() {
        const c = this.controls;
        const { view: v, props: p } = c;
        const g = v.geometry;
        const prev = this.last;
        const state = c.state();
        this.last = state;
        const { start, activeStickyIndex: is } = state;
        const first = !prev || prev.dataKey !== state.dataKey;
        if (!prev) p.onLoad?.({ elapsedTimeInMs: performance.now() - this.started });
        if (first) p.onReady?.();
        if (start >= 0 && (first || prev.start !== start)) {
            const item = g.item(start)!;
            p.onFirstVisibleItemChanged?.({ index: start, item, key: g.key(start, item) });
        }
        if (is >= 0 && (first || prev.activeStickyIndex !== is))
            p.onStickyHeaderChange?.({ index: is, item: g.item(is) });
        if (first) this.start = this.end = undefined;
        this.edges();
        const { header: headerSize = 0, footer: footerSize = 0 } = v.inputs;
        if (headerSize !== this.metrics?.headerSize || footerSize !== this.metrics?.footerSize) {
            this.metrics = { footerSize, headerSize };
            p.onMetricsChange?.(this.metrics);
        }
        const anchor = p.anchoredEndSpace;
        if (anchor) {
            const i = anchor.anchorIndex;
            const key = i >= 0 && i < g.length ? g.key(i, g.item(i)) : undefined;
            const changed = v.space !== this.space;
            if (changed && (v.spaceReady || (this.space !== undefined && key !== undefined))) {
                anchor.onSizeChanged?.(v.space);
                this.space = v.space;
            }
            if (v.spaceReady && (changed || first || this.readyIndex !== i || this.anchor !== key))
                anchor.onReady?.({ anchorIndex: i, anchorKey: key, size: v.space });
            this.readyIndex = v.spaceReady ? i : undefined;
            this.anchor = key;
        } else {
            this.space = undefined;
            this.readyIndex = undefined;
        }
        const adaptive = p.experimental_adaptiveRender;
        if (adaptive) {
            const speed = Math.abs(c.velocity);
            const web = typeof document !== "undefined";
            clearTimeout(this.idle);
            if (first) {
                this.adaptive(adaptive.initialMode ?? "normal", "initial");
                this.adaptive("normal", "ready");
            } else if (speed > (adaptive.enterVelocity ?? (web ? 6 : 3))) this.adaptive("light", "scroll");
            if (c.mode === "light")
                this.idle = setTimeout(
                    () => this.adaptive("normal", "scroll"),
                    speed < (adaptive.exitVelocity ?? (web ? 3 : 1)) ? 0 : (adaptive.exitDelay ?? 250),
                );
        }
        if (first) this.groups.clear();
        this.visibility();
    }
    relativeOffset?: () => number;
    visibility = () => {
        clearTimeout(this.timer);
        const c = this.controls;
        const { view: v, props: p } = c;
        if (!p.onViewableItemsChanged && !p.viewabilityConfigCallbackPairs && !this.observers.size) {
            this.groups.clear();
            this.amounts = undefined;
            return;
        }
        const previous = this.groups;
        this.groups = new Map();
        const now = performance.now();
        let wait = Infinity;
        const amounts = new Map<string, ViewAmountToken>();
        // An external viewport can move past either end while layout remains clamped.
        const offset = this.relativeOffset?.() ?? v.scroll;
        const scrollSize = Math.max(0, v.height - c.occluded);
        for (const { index, item, slot, key } of v.frame.rows) {
            const size = v.geometry.size(index);
            const y = v.leading + v.positionAtIndex(index) - offset;
            const sizeVisible = Math.max(0, Math.min(scrollSize, y + size) - Math.max(0, y));
            amounts.set(key, {
                containerId: slot,
                index,
                isViewable: sizeVisible > 0,
                item,
                key,
                percentOfScroller: (100 * sizeVisible) / scrollSize || 0,
                percentVisible: (100 * sizeVisible) / size || 0,
                scrollSize,
                size,
                sizeVisible,
            });
        }
        this.amounts = amounts;
        const process = ({ viewabilityConfig: cfg, onViewableItemsChanged }: ViewabilityConfigCallbackPair<T>) => {
            const id = cfg.id ?? "";
            const prior = previous.get(id);
            const visible = new Map<string, ViewAmountToken>();
            const since = new Map<string, number>();
            const changed: ViewToken<T>[] = [];
            for (const [key, t] of amounts) {
                if (cfg.waitForInteraction && !c.interacted) continue;
                const top = v.leading + v.positionAtIndex(t.index) - offset;
                const pixels = Math.max(0, Math.min(scrollSize, top + t.size) - Math.max(0, top, cfg.startOffset ?? 0));
                if (
                    top > scrollSize ||
                    top + t.size <= Math.max(0, cfg.startOffset ?? 0) ||
                    (pixels < t.size &&
                        (pixels * 100 < (cfg.itemVisiblePercentThreshold ?? 0) * t.size ||
                            pixels * 100 < (cfg.viewAreaCoveragePercentThreshold ?? 0) * scrollSize))
                )
                    continue;
                const time = prior?.since.get(key) ?? now;
                since.set(key, time);
                const delay = (cfg.minimumViewTime ?? 0) - (now - time);
                if (delay > 0) {
                    wait = Math.min(wait, delay);
                    continue;
                }
                const token = t.isViewable ? t : { ...t, isViewable: true };
                visible.set(key, token);
                if (prior?.visible.get(key)?.index !== t.index) changed.push(token);
            }
            for (const [key, t] of prior?.visible ?? [])
                if (!visible.has(key)) changed.push({ ...t, isViewable: false });
            this.groups.set(id, { since, visible });
            if (changed.length) {
                const { start, end, startBuffered, endBuffered } = v;
                onViewableItemsChanged?.({
                    changed,
                    end,
                    endBuffered,
                    start,
                    startBuffered,
                    viewableItems: Array.from(visible.values()).sort((a, b) => a.index - b.index),
                });
                for (const observer of this.observers)
                    if (observer.id === id) {
                        const token = changed.find((t) => t.key === observer.key);
                        if (token) observer.notify(token as ViewAmountToken);
                    }
            }
        };
        if (p.onViewableItemsChanged || !p.viewabilityConfigCallbackPairs)
            process({ onViewableItemsChanged: p.onViewableItemsChanged, viewabilityConfig: p.viewabilityConfig ?? {} });
        p.viewabilityConfigCallbackPairs?.forEach(process);
        for (const observer of this.observers) {
            const value = amounts.get(observer.key);
            if (observer.id === undefined && value) observer.notify(value);
        }
        if (wait < Infinity) this.timer = setTimeout(this.visibility, Math.min(2147483647, Math.ceil(wait)));
    };
}
