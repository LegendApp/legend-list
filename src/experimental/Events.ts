import type { AdaptiveRender, ViewAmountToken, ViewabilityConfigCallbackPair, ViewToken } from "@/types.base";
import type { Controls } from "./Controls";

type Observer = { key: string; id?: string; notify: (value: ViewAmountToken) => void };
type Group = { visible: Map<string, ViewAmountToken>; since: Map<string, number> };

function startOffset(value = 0) {
    return Number.isFinite(value) && value > 0 ? value : 0;
}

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
    scroll(delta: number, speed: number) {
        const c = this.controls;
        const config = c.props.experimental_adaptiveRender;
        if (config && this.last) {
            const limit =
                c.mode === "light"
                    ? (config.exitVelocity ?? (c.view.inputs.native ? 1 : 3))
                    : (config.enterVelocity ?? (c.view.inputs.native ? 3 : 6));
            if (speed > limit) {
                this.adaptive("light", "scroll");
                clearTimeout(this.idle);
                const delay = config.exitDelay ?? 250;
                if (delay > 0) this.idle = setTimeout(() => this.adaptive("normal", "scroll"), delay);
                else this.adaptive("normal", "scroll");
            }
        }
        if (!this.prepared || !delta) return;
        this.prepared = false;
        const edge = delta < 0 ? "start" : "end";
        const last = this[edge];
        if (last?.fromData) last.fromData = false;
        else if (!last?.pending) this[edge] = undefined;
    }
    edges() {
        const { props: p, view: v, moving } = this.controls;
        if (v.jump) this.prepared = false;
        const data = p.dataSource ?? p.data;
        const revision = p.dataSource?.getRevision();
        const { total } = v.frame;
        const { length } = v.geometry;
        for (const side of ["end", "start"] as const) {
            const start = side === "start";
            const threshold = v.height * ((start ? p.onStartReachedThreshold : p.onEndReachedThreshold) ?? 0.5);
            const distanceToEdge = () => (start ? v.scroll : v.frame.total - v.height - v.scroll);
            const distance = distanceToEdge();
            const previous = this[side];
            const inside = (!start && total < v.height) || (threshold > 0 && Math.abs(distance) <= threshold);
            // A final empty page may retain real padding, a header or a footer.
            const { insetStart, insetEnd, header, footer } = v.inputs;
            const emptyPage = !start && previous?.length && (insetStart || insetEnd || header || footer);
            if (v.jump) {
                if (previous) previous.reached = inside;
                continue;
            }
            if ((!length && !emptyPage) || !inside) {
                if (previous) previous.reached = false;
                // A prepend can move the logical start before native reports the matching correction.
                if (start && previous && length && this.controls.observed === 0) {
                    Object.assign(previous, { data, length, revision, total });
                    continue;
                }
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
            // A synchronous callback can leave its own edge before the drag-end echo arrives.
            if (v.jump && !sent.pending && Math.abs(distanceToEdge()) >= 1.3 * threshold) this[side] = undefined;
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
    last?: { dataKey?: React.Key; sticky: number };
    private firstVisible?: { index: number; key: string };
    private source?: Controls<T>["props"]["dataSource"];
    private metrics?: { headerSize: number; footerSize: number };
    private anchor?: string;
    private readyIndex?: number;
    private space?: number;
    private groups = new Map<string, Group>();
    private observers = new Set<Observer>();
    private amounts?: Map<string, ViewAmountToken>;
    get observing() {
        return this.observers.size > 0;
    }
    subscribe(observer: Observer) {
        this.observers.add(observer);
        this.controls.sampling?.();
        const { id, key, notify } = observer;
        if (!this.amounts || (!id && !this.groups.has(this.controls.props.viewabilityConfig?.id ?? "")))
            this.visibility();
        else {
            const current = id === undefined ? this.amounts.get(key) : this.groups.get(id)?.visible.get(key);
            if (current) notify(current);
        }
        return () => {
            this.observers.delete(observer);
            this.controls.sampling?.();
            this.clearIfUnused();
        };
    }
    private clearIfUnused() {
        const p = this.controls.props;
        if (this.observers.size || p.onViewableItemsChanged || p.viewabilityConfigCallbackPairs) return false;
        clearTimeout(this.timer);
        this.amounts = undefined;
        this.groups.clear();
        return true;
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
    adaptive(next: AdaptiveRender, reason: "initial" | "ready" | "scroll") {
        const c = this.controls;
        if (next !== c.mode) {
            clearTimeout(this.idle);
            c.mode = next;
            c.notify();
            c.props.experimental_adaptiveRender?.onChange?.(next, reason);
        }
    }
    commit() {
        const c = this.controls;
        const { view: v, props: p } = c;
        const g = v.geometry;
        const prev = this.last;
        // Estimated bounds can mount cells before the host reports a real layout.
        if ((!g.length && !prev) || (v.inputs.native && p.showImmediately && !v.inputs.cross)) return;
        const waiting = v.inputs.native && !prev && (p.onLoad || p.onReady || p.experimental_adaptiveRender);
        const start = waiting || p.onFirstVisibleItemChanged ? v.start : -1;
        if (waiting) {
            const end = v.end;
            v.awaitingRows = v.frame.rows.some(
                (row) => !row.fixed && row.index >= start && row.index <= end && g.known(row.index) === undefined,
            );
            if (v.awaitingRows) return;
        }
        const { activeStickyIndex: is } = v;
        const first = !prev || prev.dataKey !== p.dataKey;
        this.last = { dataKey: p.dataKey, sticky: is };
        if (p.onFirstVisibleItemChanged && start >= 0) {
            const skip = startOffset(p.viewabilityConfig?.startOffset);
            const line = v.scroll + skip - v.leading;
            let index = skip > 0 ? g.at(line) : start;
            while (skip && index < g.length && g.offset(index) + g.size(index) <= line) index++;
            if (index < g.length && skip < v.height && g.offset(index) <= v.scroll + v.height - v.leading) {
                const item = g.item(index)!;
                const key = g.key(index, item);
                if (first || this.firstVisible?.index !== index || this.firstVisible.key !== key) {
                    this.firstVisible = { index, key };
                    p.onFirstVisibleItemChanged({ index, item, key });
                }
            }
        }
        if (first && p.experimental_adaptiveRender) {
            c.mode = p.experimental_adaptiveRender.initialMode ?? "normal";
            this.adaptive("normal", "ready");
        }
        if (!prev) p.onLoad?.({ elapsedTimeInMs: performance.now() - this.started });
        if (first) p.onReady?.();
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
            const key = i >= 0 && i < g.length ? g.key(i) : undefined;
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
        if (first || this.source !== p.dataSource) this.groups.clear();
        this.source = p.dataSource;
        this.visibility();
        if (is >= 0 && (first || prev.sticky !== is) && !(first && v.inputs.native && v.landing?.initial))
            p.onStickyHeaderChange?.({ index: is, item: g.item(is) });
    }
    relativeOffset?: () => number;
    visibility = () => {
        if (this.clearIfUnused()) return;
        clearTimeout(this.timer);
        const c = this.controls;
        const { view: v, props: p } = c;
        const previous = this.groups;
        this.groups = new Map();
        const now = performance.now();
        let wait = Infinity;
        const amounts = new Map<string, ViewAmountToken>();
        // An external viewport can move past either end while layout remains clamped.
        const offset = this.relativeOffset?.() ?? v.scroll;
        const process = (
            { viewabilityConfig: cfg, onViewableItemsChanged }: ViewabilityConfigCallbackPair<T>,
            pair?: number,
        ) => {
            if (cfg.waitForInteraction && !c.interacted) return;
            const id = cfg.id ?? (pair === undefined ? "" : `pair-${pair}`);
            const prior = previous.get(id);
            const visible = new Map<string, ViewAmountToken>();
            const since = new Map<string, number>();
            const changed: ViewToken<T>[] = [];
            const skip = startOffset(cfg.startOffset);
            const scrollSize = Math.max(0, v.height - c.occluded - skip);
            const area = cfg.viewAreaCoveragePercentThreshold;
            const threshold = area ?? cfg.itemVisiblePercentThreshold ?? 0;
            const dwell = Math.max(0, cfg.minimumViewTime || 0);
            for (const { index, item, slot, key } of v.frame.rows) {
                const size = v.geometry.size(index);
                const top = v.leading + v.positionAtIndex(index) - offset - skip;
                const sizeVisible = Math.min(scrollSize, top + size) - Math.max(0, top);
                if (top + size <= -skip || top > scrollSize + c.occluded) continue;
                const percentOfScroller = scrollSize ? 100 * (sizeVisible / scrollSize) : 0;
                const percentVisible = size ? 100 * (sizeVisible / size) : 0;
                const percent = sizeVisible === size && size ? 100 : area != null ? percentOfScroller : percentVisible;
                const isViewable =
                    scrollSize > 0 &&
                    (sizeVisible > 0 || (sizeVisible === 0 && !skip && !dwell && !c.occluded)) &&
                    percent >= threshold;
                if (isViewable && dwell) {
                    const time = prior?.since.get(key) ?? now;
                    since.set(key, time);
                    const delay = dwell - (now - time);
                    if (delay > 0) {
                        wait = Math.min(wait, delay);
                        // A row waiting to become viewable keeps its last amount.
                        const last = this.amounts?.get(key);
                        if (pair === undefined && last) amounts.set(key, last);
                        continue;
                    }
                }
                const token = {
                    containerId: slot,
                    index,
                    isViewable,
                    item,
                    key,
                    percentOfScroller,
                    percentVisible,
                    scrollSize,
                    size,
                    sizeVisible,
                };
                if (pair === undefined) amounts.set(key, token);
                if (isViewable) visible.set(key, token);
            }
            for (const [key, t] of prior?.visible ?? [])
                if (!visible.has(key)) changed.push({ ...t, isViewable: false });
            for (const [key, t] of visible) if (!prior?.visible.has(key)) changed.push(t);
            this.groups.set(id, { since, visible });
            if (changed.length) {
                const { start, end, startBuffered, endBuffered } = v;
                onViewableItemsChanged?.({
                    changed,
                    end,
                    endBuffered,
                    start,
                    startBuffered,
                    viewableItems: Array.from(visible.values()),
                });
                for (const observer of this.observers)
                    if (observer.id === id) {
                        const token = changed.find((t) => t.key === observer.key);
                        if (token) observer.notify(token as ViewAmountToken);
                    }
            }
        };
        p.viewabilityConfigCallbackPairs?.forEach(process);
        if (p.onViewableItemsChanged || this.observers.size)
            process({ onViewableItemsChanged: p.onViewableItemsChanged, viewabilityConfig: p.viewabilityConfig ?? {} });
        const priorAmounts = this.amounts;
        this.amounts = amounts;
        for (const observer of this.observers) {
            if (observer.id !== undefined) continue;
            const value = amounts.get(observer.key);
            const old = priorAmounts?.get(observer.key);
            if (
                value &&
                (!old ||
                    old.index !== value.index ||
                    old.item !== value.item ||
                    old.size !== value.size ||
                    old.isViewable !== value.isViewable ||
                    old.sizeVisible !== value.sizeVisible ||
                    old.scrollSize !== value.scrollSize)
            )
                observer.notify(value);
            // Leaving the viewport while still mounted reports one empty amount.
            else if (!value && old)
                observer.notify({
                    ...old,
                    isViewable: false,
                    percentOfScroller: 0,
                    percentVisible: 0,
                    sizeVisible: -1,
                });
        }
        if (wait < Infinity) this.timer = setTimeout(this.visibility, Math.min(2147483647, Math.ceil(wait)));
    };
}
