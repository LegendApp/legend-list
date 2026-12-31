import { isNative } from "@/platform/host";
import type { AdaptiveRender, ViewAmountToken, ViewabilityConfigCallbackPair, ViewToken } from "@/types.base";
import { timestamp } from "@/utils/clock";
import { abs, finite, max, min } from "@/utils/math";
import type { Controls } from "./Controls";
import { differs } from "./validation";
import { waitingForLayout } from "./window";

type Observer = { key: string; id?: string; notify: (value: ViewAmountToken) => void };
type Group = { visible: Map<string, ViewAmountToken>; since: Map<string, number> };

function startOffset(value = 0) {
    return finite(value) && value > 0 ? value : 0;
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

const amountKeys = ["index", "item", "size", "isViewable", "sizeVisible", "scrollSize"] as const;

export class Events<T> {
    start?: Delivery;
    end?: Delivery;
    private prepared?: boolean;
    prepare = () => {
        this.prepared = true;
    };
    scroll(delta: number, speed: number, forceLight: boolean) {
        const c = this.controls;
        const config = c.props.experimental_adaptiveRender;
        if (config && this.last) {
            const limit =
                c.mode === "light"
                    ? (config.exitVelocity ?? (isNative ? 1 : 3))
                    : (config.enterVelocity ?? (isNative ? 3 : 6));
            if (forceLight || speed > limit) {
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
        const jumping = isNative && (v.jump || v.late?.held);
        if (jumping) this.prepared = false;
        const data = p.dataSource ?? p.data;
        const revision = p.dataSource?.getRevision();
        const { total } = v.frame;
        const { length } = v.geometry;
        for (const side of ["end", "start"] as const) {
            const start = side === "start";
            const threshold = v.height * ((start ? p.onStartReachedThreshold : p.onEndReachedThreshold) ?? 0.5);
            const distanceToEdge = () => (start ? v.scroll : v.endOffset - v.scroll);
            const distance = distanceToEdge();
            const previous = this[side];
            const inside = (!start && total < v.height) || (threshold > 0 && abs(distance) <= threshold);
            // A final empty page may retain real padding, a header or a footer.
            const i = v.inputs;
            const emptyPage = !start && previous?.length && (i.insetStart || i.insetEnd || i.header || i.footer);
            if (jumping) {
                if (previous) previous.reached = inside;
                continue;
            }
            if ((!length && !emptyPage) || !inside) {
                if (previous) previous.reached = false;
                // A prepend can move the logical start before native reports the matching correction.
                if (isNative && start && previous && length && this.controls.observed === 0) {
                    Object.assign(previous, { data, length, revision, total });
                    continue;
                }
                if (
                    !length ||
                    (abs(distance) >= 1.3 * threshold &&
                        !previous?.pending &&
                        !(isNative && start && v.forward === false))
                )
                    this[side] = undefined;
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
            if (isNative && v.jump && !sent.pending && abs(distanceToEdge()) >= 1.3 * threshold) this[side] = undefined;
            if (sent.pending) {
                const settle = () => {
                    sent.pending = false;
                    requestAnimationFrame(() => {
                        if (this[side] === sent) this.edges();
                    });
                };
                result!.then(settle, settle);
            }
        }
    }

    private started = timestamp();
    last?: { dataKey?: React.Key; sticky: number; source?: Controls<T>["props"]["dataSource"] };
    private firstVisible?: { index: number; key: string };
    private metrics?: { headerSize: number; footerSize: number };
    private anchor?: string;
    private readyIndex?: number;
    private space?: number;
    groups = new Map<string, Group>();
    observers?: RowObservers;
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
        if ((!g.length && !prev) || waitingForLayout(c, !prev)) return;
        const is = v.activeStickyIndex;
        const first = !prev || prev.dataKey !== p.dataKey;
        this.last = { dataKey: p.dataKey, source: p.dataSource, sticky: is };
        if (p.onFirstVisibleItemChanged) {
            const skip = startOffset(p.viewabilityConfig?.startOffset);
            const line = v.scroll + skip - v.leading;
            let index = g.at(line);
            while (skip && index < g.length && g.offset(index) + g.size(index) <= line) index++;
            if (index < g.length && skip < v.height && g.offset(index) <= v.scroll + v.height - v.leading) {
                const current = { index, key: g.key(index) };
                if (first || differs(this.firstVisible, current, ["index", "key"])) {
                    this.firstVisible = current;
                    p.onFirstVisibleItemChanged({ ...current, item: g.item(index)! });
                }
            }
        }
        const adaptive = p.experimental_adaptiveRender;
        if (first && adaptive) {
            c.mode = adaptive.initialMode ?? "normal";
            this.adaptive("normal", "ready");
        }
        if (!prev) p.onLoad?.({ elapsedTimeInMs: timestamp() - this.started });
        if (first) {
            p.onReady?.();
            this.start = this.end = undefined;
        }
        this.edges();
        const metrics = { footerSize: v.inputs.footer ?? 0, headerSize: v.inputs.header ?? 0 };
        if (differs(this.metrics, metrics, ["headerSize", "footerSize"])) {
            this.metrics = metrics;
            p.onMetricsChange?.(metrics);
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
        } else this.space = this.readyIndex = undefined;
        if (first || prev.source !== p.dataSource) this.groups.clear();
        this.visibility();
        if (is >= 0 && (first || prev.sticky !== is) && !(isNative && first && v.landing?.initial))
            p.onStickyHeaderChange?.({ index: is, item: g.item(is) });
    }
    relativeOffset?: () => number;
    visibility = () => {
        clearTimeout(this.timer);
        const c = this.controls;
        const { view: v, props: p } = c;
        const { observers, groups: previous } = this;
        const pairs = p.viewabilityConfigCallbackPairs;
        const primary = p.onViewableItemsChanged || observers;
        if (!primary && !pairs) return previous.clear();
        this.groups = new Map();
        const now = timestamp();
        let wait = Infinity;
        // An external viewport can move past either end while layout remains clamped.
        const offset = (isNative ? undefined : this.relativeOffset?.()) ?? v.scroll;
        const process = (
            { viewabilityConfig: cfg = {}, onViewableItemsChanged }: Partial<ViewabilityConfigCallbackPair<T>>,
            pair?: number,
        ) => {
            if (cfg.waitForInteraction && !c.interacted) return;
            const id = cfg.id ?? (pair === undefined ? "" : `pair-${pair}`);
            const amounts = pair === undefined ? observers : undefined;
            const prior = previous.get(id);
            const visible = new Map<string, ViewAmountToken>();
            const since = new Map<string, number>();
            const changed: ViewToken<T>[] = [];
            const skip = startOffset(cfg.startOffset);
            const scrollSize = max(0, v.height - c.occluded - skip);
            const area = cfg.viewAreaCoveragePercentThreshold;
            const threshold = area ?? cfg.itemVisiblePercentThreshold ?? 0;
            const dwell = max(0, cfg.minimumViewTime || 0);
            for (const { index, item, key, slot, sticky, top: y } of v.frame.rows) {
                const size = v.geometry.size(index);
                const top = v.leading + (sticky ? v.positionAtIndex(index) : y) - offset - skip;
                const sizeVisible = min(scrollSize, top + size) - max(0, top);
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
                    const delay = time + dwell - now;
                    if (delay > 0) {
                        wait = min(wait, delay);
                        // A row waiting to become viewable keeps its last amount.
                        amounts?.collect(key);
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
                amounts?.collect(key, token);
                if (isViewable) visible.set(key, token);
            }
            prior?.visible.forEach((t, key) => visible.has(key) || changed.push({ ...t, isViewable: false }));
            visible.forEach((t, key) => prior?.visible.has(key) || changed.push(t));
            this.groups.set(id, { since, visible });
            if (changed.length) {
                onViewableItemsChanged?.({
                    changed,
                    end: v.end,
                    endBuffered: v.endBuffered,
                    start: v.start,
                    startBuffered: v.startBuffered,
                    viewableItems: [...visible.values()],
                });
                observers?.changed(id, changed);
            }
        };
        pairs?.forEach(process);
        if (primary) process(p);
        observers?.publish();
        if (wait < Infinity) this.timer = setTimeout(this.visibility, min(2147483647, Math.ceil(wait)));
    };
}

// Only the row viewability hooks subscribe. Keep their delivery code out of the list-only bundle.
class RowObservers extends Set<Observer> {
    changed(id: string, changed: ViewToken<unknown>[]) {
        for (const observer of this)
            if (observer.id === id) {
                const token = changed.find((t) => t.key === observer.key);
                if (token) observer.notify(token as ViewAmountToken);
            }
    }
    amounts?: Map<string, ViewAmountToken>;
    private next = new Map<string, ViewAmountToken>();
    collect(key: string, value = this.amounts?.get(key)) {
        if (value) this.next.set(key, value);
    }
    publish() {
        const amounts = this.next;
        this.next = new Map();
        const priorAmounts = this.amounts;
        this.amounts = amounts;
        for (const observer of this) {
            if (observer.id !== undefined) continue;
            const old = priorAmounts?.get(observer.key);
            // Leaving the viewport while still mounted reports one empty amount.
            const value =
                amounts.get(observer.key) ??
                (old && { ...old, isViewable: false, percentOfScroller: 0, percentVisible: 0, sizeVisible: -1 });
            if (value && differs(old, value, amountKeys)) observer.notify(value);
        }
    }
}

export function subscribeRow<T>(events: Events<T>, observer: Observer) {
    events.observers ??= new RowObservers();
    const { observers } = events;
    observers.add(observer);
    events.controls.sampling?.();
    const { id, key, notify } = observer;
    // Existing groups only publish changes. Replay their current token to a new subscriber.
    const tokens = id === undefined ? observers.amounts : events.groups.get(id)?.visible;
    if (!tokens) events.visibility();
    else {
        const current = tokens.get(key);
        if (current) notify(current);
    }
    return () => {
        observers.delete(observer);
        if (!observers.size) events.observers = undefined;
        events.controls.sampling?.();
        const p = events.controls.props;
        if (!events.observers && !p.onViewableItemsChanged && !p.viewabilityConfigCallbackPairs) events.visibility();
    };
}
