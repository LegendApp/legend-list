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

export class Events<T> {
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
        const { start, activeStickyIndex: is, contentLength, distanceFromEnd } = state;
        const first = !prev || prev.dataKey !== state.dataKey;
        if (!prev) p.onLoad?.({ elapsedTimeInMs: performance.now() - this.started });
        if (first) p.onReady?.();
        if (start >= 0 && (first || prev.start !== start)) {
            const item = g.item(start)!;
            p.onFirstVisibleItemChanged?.({ index: start, item, key: g.key(start, item) });
        }
        if (is >= 0 && (first || prev.activeStickyIndex !== is))
            p.onStickyHeaderChange?.({ index: is, item: g.item(is) });
        if (g.length && state.isNearEnd && (first || !prev.isNearEnd || prev.contentLength !== contentLength))
            p.onEndReached?.({ distanceFromEnd });
        if (g.length && state.isNearStart && (first || !prev.isNearStart))
            p.onStartReached?.({ distanceFromStart: v.scroll });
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
        const scrollSize = Math.max(0, v.height - c.occluded);
        for (const { index, item, slot, key } of v.frame.rows) {
            const size = v.geometry.size(index);
            const y = v.leading + v.positionAtIndex(index) - v.scroll;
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
                const top = v.leading + v.positionAtIndex(t.index) - v.scroll;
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
