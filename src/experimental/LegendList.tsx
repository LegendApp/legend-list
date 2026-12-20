import * as React from "react";
import { flushSync } from "react-dom";

import { Position, type PositionComponent } from "./Position.native";
import { useRows } from "./slots";
import { component, type Handle, hostProps, type ListProps, useScrollCallback, useViewport } from "./useViewport";
import type { Row } from "./Viewport";
import { normalizeProps } from "./validation";

type Props<T> = ListProps<T> &
    Omit<React.HTMLAttributes<HTMLDivElement>, keyof ListProps<T> | "onScroll"> & {
        className?: string;
        id?: string;
        role?: React.AriaRole;
        "data-testid"?: string;
        "aria-label"?: string;
        contentContainerClassName?: string;
        scrollElement?: HTMLElement | null;
        style?: React.CSSProperties;
        contentContainerStyle?: React.CSSProperties;
        onScroll?: import("@/types.web").LegendListProps<T>["onScroll"];
        scrollEventThrottle?: number;
        onLayout?: (event: { nativeEvent: { layout: DOMRect } }) => void;
        scrollEnabled?: boolean;
        showsHorizontalScrollIndicator?: boolean;
        showsVerticalScrollIndicator?: boolean;
        testID?: string;
        // Wrapper-only contract shared with the references. The public web types omit it.
        renderScrollComponent?: (props: ScrollHostProps) => React.ReactElement | null;
        positionComponentInternal?: PositionComponent;
    };
type ScrollHostProps = Record<string, unknown> & {
    children: React.ReactNode;
    horizontal?: boolean;
    ref: (instance: unknown) => void;
    style?: React.CSSProperties;
};

function CustomScroll({
    render,
    options,
}: {
    render: NonNullable<Props<unknown>["renderScrollComponent"]>;
    options: ScrollHostProps;
}) {
    return render(options);
}

// React Native wrappers pass style arrays. The references flatten them on web too.
function flat(style: unknown): React.CSSProperties | undefined {
    return Array.isArray(style) ? Object.assign({}, ...style.map(flat)) : (style as React.CSSProperties | undefined);
}

function List<T>(inputProps: Props<T>, ref: React.ForwardedRef<Handle>) {
    const normalized = normalizeProps(inputProps);
    const props =
        Array.isArray(normalized.style) || Array.isArray(normalized.contentContainerStyle)
            ? {
                  ...normalized,
                  contentContainerStyle: flat(normalized.contentContainerStyle),
                  style: flat(normalized.style),
              }
            : normalized;
    const { horizontal: h, rtl, ItemSeparatorComponent: Separator, contentContainerStyle: content } = props;
    const { showsHorizontalScrollIndicator: showX = true, showsVerticalScrollIndicator: showY = true } = props;
    const crossPad = (h ? content?.paddingBlock : content?.paddingInline) ?? content?.padding;
    const padding =
        (Number((h ? content?.paddingTop : content?.paddingLeft) ?? crossPad) || 0) +
        (Number((h ? content?.paddingBottom : content?.paddingRight) ?? crossPad) || 0);
    const host = React.useRef<HTMLElement | null>(null);
    const layer = React.useRef<HTMLDivElement>(null);
    const custom = props.renderScrollComponent;
    const placement = props.positionComponentInternal;
    const header = React.useRef<HTMLDivElement>(null);
    const footer = React.useRef<HTMLDivElement>(null);
    const separator = React.useRef<Element | null>(null);
    const [sign, setSign] = React.useState(1);
    const axis = h ? "width" : "height";
    const start = h ? (rtl ? "right" : "left") : "top";
    const pad = h ? content?.paddingInline : content?.paddingBlock;
    const before =
        Number(
            (h ? (rtl ? content?.paddingRight : content?.paddingLeft) : content?.paddingTop) ?? pad ?? content?.padding,
        ) || 0;
    const after =
        Number(
            (h ? (rtl ? content?.paddingLeft : content?.paddingRight) : content?.paddingBottom) ??
                pad ??
                content?.padding,
        ) || 0;
    // A custom host owns its scrolling, as in the references.
    const useWindowScroll = !custom && props.scrollElement === undefined && props.useWindowScroll;
    const owner = custom
        ? undefined
        : useWindowScroll && typeof document !== "undefined"
          ? document.scrollingElement
          : props.scrollElement;
    React.useLayoutEffect(() => {
        setSign(h && rtl && getComputedStyle(owner ?? host.current!).direction === "rtl" ? -1 : 1);
    }, [owner, h, rtl, props.dir, props.style?.direction]);
    const field = h ? "scrollLeft" : "scrollTop";
    const local = React.useCallback(() => {
        const node = host.current!;
        if (!owner) return node[field] * sign;
        const rect = node.getBoundingClientRect();
        const edge = useWindowScroll
            ? 0
            : owner.getBoundingClientRect()[start] + (h ? owner.clientLeft : owner.clientTop);
        return (edge - rect[start]) * sign;
    }, [owner, field, start, sign, h, useWindowScroll]);
    const write = React.useCallback(
        (offset: number) => {
            if (owner) owner[field] += (offset - local()) * sign;
            else host.current![field] = offset * sign;
        },
        [field, owner, local, sign],
    );
    const scrollRef = React.useMemo(() => {
        const node = () => (owner ?? host.current) as HTMLElement | null;
        const target = () => (useWindowScroll ? window : node());
        const contentNode = () => layer.current;
        const max = () => {
            const el = owner ? contentNode() : host.current;
            const length = useWindowScroll
                ? h
                    ? window.innerWidth
                    : window.innerHeight
                : node()?.[h ? "clientWidth" : "clientHeight"];
            return Math.max(0, (el?.[h ? "scrollWidth" : "scrollHeight"] ?? 0) - (length ?? 0));
        };
        const clamp = (value: number) => sign * Math.max(0, Math.min(max(), value * sign));
        const raw = () => (host.current ? sign * local() : 0);
        const move = (offset: number, animated = true) => {
            const dest = clamp(offset) + (owner ? owner[field] - raw() : 0);
            target()?.scrollTo({ behavior: animated ? "smooth" : "instant", [h ? "left" : "top"]: dest });
        };
        const current: import("@/components/ListComponentScrollView").ScrollViewMethods = {
            getBoundingClientRect: () => host.current?.getBoundingClientRect(),
            getContentNode: contentNode,
            getCurrentScrollOffset: () => (owner ? clamp(raw()) : raw()),
            getMaxScrollOffset: max,
            getRawScrollOffset: raw,
            getScrollableNode: node,
            getScrollEventTarget: target,
            getScrollResponder: node,
            isScrollInRange: () => !owner || Math.abs(raw() - clamp(raw())) <= 1,
            isWindowScroll: () => !!useWindowScroll,
            scrollBy: (x, y) => target()?.scrollBy(x, y),
            scrollTo: ({ x = 0, y = 0, animated }) => move(h ? x : y, animated),
            scrollToEnd: (options) => move(max(), options?.animated),
            scrollToOffset: ({ offset, animated }) => move(offset, animated),
        };
        return { current };
    }, [owner, useWindowScroll, local, h, sign, field]);
    const {
        adjustment,
        cell,
        provide,
        frame,
        slots,
        hostOffset,
        observe,
        publish,
        resize,
        viewport: v,
        controls,
        setHeader,
        setFooter,
        setSeparator,
        insetStart,
        insetEnd,
        footerSize,
    } = useViewport(
        // The custom host receives refScrollView itself.
        custom ? { ...props, refScrollView: undefined } : props,
        ref,
        write,
        false,
        scrollRef,
        before,
        after,
        () => (typeof window === "undefined" ? 0 : h ? window.innerWidth : window.innerHeight),
        { minSize: h ? content?.minWidth : content?.minHeight },
    );
    React.useLayoutEffect(() => {
        controls.drive = (target, animated) => {
            if (!animated || typeof requestAnimationFrame !== "function") return false;
            const started = performance.now(),
                from = v.scroll;
            const step = () => {
                const t = Math.min(1, (performance.now() - started) / 250);
                if (t < 1) {
                    const to = v.destination(target);
                    publish(v.update({ target: { offset: to + (from - to) * (1 - t) ** 3 } }));
                    controls.nextFrame(step);
                } else controls.land(target);
            };
            controls.webAnimating = true;
            controls.nextFrame(step);
            return true;
        };
        return () => {
            controls.drive = undefined;
        };
    }, [controls, v, publish]);
    // Recent input distinguishes user scrolling from browser and script animations.
    const [input] = React.useState({ at: -Infinity, held: false });
    React.useLayoutEffect(() => {
        if (props.scrollEnabled === false) return;
        const node = owner ?? host.current!;
        const target: EventTarget = useWindowScroll ? window : node;
        let last = -Infinity,
            previous = 0,
            touching = false;
        function owns(event: Event, delta = 0) {
            for (const el of event.composedPath()) {
                if (el === node) return true;
                if (!(el instanceof HTMLElement)) continue;
                const style = getComputedStyle(el);
                if (!/auto|scroll|overlay/.test(h ? style.overflowX : style.overflowY)) continue;
                if ((h ? style.overscrollBehaviorX : style.overscrollBehaviorY) !== "auto") return false;
                const range = h ? el.scrollWidth - el.clientWidth : el.scrollHeight - el.clientHeight;
                const pos = el[field] + (h && style.direction === "rtl" ? range : 0);
                if (range > 1 && (!delta || (delta * sign < 0 ? pos > 1 : pos < range - 1))) return false;
            }
            return false;
        }
        const handle = (event: Event) => {
            const { type } = event;
            if (type === "pointerup" || type === "pointercancel" || type === "touchend" || type === "touchcancel") {
                input.held = false;
                input.at = event.timeStamp;
                return;
            }
            if (type !== "keydown") {
                input.held = type === "touchstart" || type === "touchmove" || type === "pointerdown";
                input.at = event.timeStamp;
            }
            if (event.defaultPrevented || !v.height) return;
            const offset = local(),
                end = v.frame.total - v.height;
            if (owner && (offset >= v.frame.total || offset <= -v.height)) return;
            let delta = 0;
            if (event instanceof WheelEvent) {
                if (event.ctrlKey) return;
                delta = h ? event.deltaX * sign || (event.shiftKey ? event.deltaY : 0) : event.deltaY;
                const fresh =
                    event.timeStamp - last > 150 || delta * previous < 0 || Math.abs(delta) > Math.abs(previous) * 2;
                if (fresh && !owns(event, delta)) {
                    last = -Infinity;
                    return;
                }
                last = event.timeStamp;
                previous = delta;
                if (!fresh) return;
            } else if (event instanceof KeyboardEvent) {
                const el = event.target;
                if (
                    event.repeat ||
                    event.ctrlKey ||
                    event.altKey ||
                    event.metaKey ||
                    (el instanceof HTMLElement &&
                        (el.isContentEditable ||
                            el.closest?.(
                                "input,textarea,select,button,a,summary,[role=button],[role=checkbox],[role=radio],[role=menu],[role=menuitem],[role=listbox],[role=combobox],[role=slider],[role=tab],[role=tree]",
                            )))
                )
                    return;
                const { key } = event;
                if (key === "Home" || key === "PageUp") delta = -1;
                if (key === "End" || key === "PageDown") delta = 1;
                if (key === " ") delta = event.shiftKey ? -1 : 1;
                if (key === (h ? "ArrowLeft" : "ArrowUp")) delta = -sign;
                if (key === (h ? "ArrowRight" : "ArrowDown")) delta = sign;
                if (!owns(event, delta)) return;
            } else if (event.type === "touchstart") {
                touching = owns(event);
                return;
            } else if (event.type === "touchmove") {
                if (!touching) return;
                touching = false;
                return controls.gesture();
            } else {
                const e = event as PointerEvent;
                if (e.button !== 0 || e.target !== node || e.pointerType === "touch") return;
                const box = node.getBoundingClientRect();
                // clientLeft includes a left-hand scrollbar as well as the border.
                const at = h ? e.clientY - box.top : e.clientX - box.left;
                const clientStart = h ? node.clientTop : node.clientLeft;
                if (at >= clientStart && at < clientStart + (h ? node.clientHeight : node.clientWidth)) return;
                const style = getComputedStyle(node);
                const borderStart = Number.parseFloat(h ? style.borderTopWidth : style.borderLeftWidth) || 0;
                const borderEnd = Number.parseFloat(h ? style.borderBottomWidth : style.borderRightWidth) || 0;
                if (at >= borderStart && at < (h ? node.offsetHeight : node.offsetWidth) - borderEnd)
                    controls.gesture();
                return;
            }
            if (!delta || (!controls.moving && (delta < 0 ? offset <= 1 : offset >= end - 1))) return;
            controls.gesture(delta < 0);
            if (!(event instanceof KeyboardEvent)) return;
            input.at = event.timeStamp;
            if (event.key === "End" && v.intent === false) v.intent = undefined;
            // Let the list track a distant target while the destination rows measure.
            if (owner || h || event.shiftKey || (delta > 0 ? end - offset : offset) <= v.height) return;
            if (event.key === "End" || event.key === "Home") {
                event.preventDefault();
                // Stop the browser's smooth scroll before the list schedules its first frame.
                node.scrollTo?.({ behavior: "instant", top: offset });
                const animated = !globalThis.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
                if (delta > 0) void controls.ref.scrollToEnd({ animated });
                else void controls.ref.scrollToOffset({ animated, offset: 0 });
            }
        };
        const events = [
            "wheel",
            "keydown",
            "touchstart",
            "touchmove",
            "touchend",
            "touchcancel",
            "pointerdown",
            "pointerup",
            "pointercancel",
        ];
        for (const name of events) target.addEventListener(name, handle, { passive: name !== "keydown" });
        return () => {
            for (const name of events) target.removeEventListener(name, handle);
        };
    }, [props.scrollEnabled, useWindowScroll, owner, local, h, sign, v, controls, input]);
    const onScroll = useScrollCallback(props.onScroll, props.scrollEventThrottle);
    const refill = React.useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
    const endLanding = React.useRef<typeof v.landing>(undefined);
    const motion = React.useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
    React.useEffect(
        () => () => {
            clearTimeout(refill.current);
            clearTimeout(motion.current);
        },
        [],
    );
    const scroll = React.useCallback(() => {
        if (!v.height) return;
        const value = local();
        if (owner && (value >= v.frame.total || value <= -v.height)) return controls.events.visibility();
        const offset = owner ? Math.max(0, Math.min(value, v.frame.total - v.height)) : value;
        const end = v.frame.total - v.height;
        if (v.landing === endLanding.current && offset < end - 1) v.landing = undefined;
        // A scroll event for the last write can arrive while a newer anchor awaits commit.
        if (offset !== v.scroll && Math.abs(offset - hostOffset.current) >= 0.5) {
            // Without recent user input this may be a browser smooth scroll.
            // Writing a measurement correction would cancel it.
            clearTimeout(motion.current);
            v.browserMotion = !input.held && performance.now() - input.at > 300;
            if (v.browserMotion)
                motion.current = setTimeout(() => {
                    v.browserMotion = false;
                }, 100);
            // A scrollbar jump can expose a completely blank viewport before React commits.
            // Fill the landing window now and defer extra rows until the jumps stop.
            const distance = Math.abs(offset - v.scroll);
            const jump = distance > v.height;
            if (jump || refill.current !== undefined || (!owner && !h && distance > (v.height * 2) / 3)) {
                // Rows reached by jumping to the end were positioned from estimates. Keep the
                // end, not the first visible row, while they measure.
                if (jump && offset >= end - 1 && !v.request)
                    v.landing = endLanding.current = { expires: performance.now() + 1000, target: { end: true } };
                clearTimeout(refill.current);
                // A measurement correction would cancel the browser's Home/End animation.
                v.fling = true;
                v.drawLimit = 50;
                refill.current = setTimeout(() => {
                    refill.current = undefined;
                    v.fling = false;
                    v.drawLimit = Infinity;
                    publish(v.update({ height: v.height, inputs: v.inputs, suppressFollow: true }));
                }, 64);
                const priorFrame = v.frame;
                flushSync(() => observe(offset));
                // A small step can reuse the entire row window without another React commit.
                if (v.frame === priorFrame && !owner && !h) {
                    const layerStyle = (layer.current!.firstElementChild as HTMLElement).style;
                    if (layerStyle?.position === "sticky") layerStyle.transform = `translateY(${-v.scroll}px)`;
                }
            } else observe(offset);
        } else if (owner) controls.events.visibility();
        if (!onScroll) return;
        const node = host.current!;
        const rendered = layer.current!;
        onScroll({
            nativeEvent: {
                contentInset: { bottom: 0, left: 0, right: 0, top: 0 },
                contentOffset: { x: h ? value * sign : 0, y: h ? 0 : value },
                contentSize: { height: rendered.scrollHeight, width: rendered.scrollWidth },
                layoutMeasurement: { height: h ? node.clientHeight : v.height, width: h ? v.height : node.clientWidth },
                zoomScale: 1,
            },
        });
    }, [local, owner, onScroll, h, sign, observe, v, hostOffset, controls, publish, input]);
    const revision = v.inputs?.dataSource?.getRevision();
    const [sizes] = React.useState(() => ({
        cells: new Map<Element, Row<T> | null>(),
        frame,
        layout: v.frame === frame ? v.inputs : undefined,
        observer: undefined as ResizeObserver | undefined,
        revision,
    }));
    React.useLayoutEffect(() => {
        if (!custom && props.scrollElement === null) return;
        const node = host.current!;
        const target = owner ?? node;
        const measure = () => {
            const cross = h ? node.clientHeight : node.clientWidth;
            controls.fitCross(cross - padding);
            resize(
                useWindowScroll
                    ? h
                        ? window.innerWidth
                        : window.innerHeight
                    : h
                      ? target.clientWidth
                      : target.clientHeight,
                cross,
            );
            props.onLayout?.({ nativeEvent: { layout: node.getBoundingClientRect() } });
        };
        measure();
        const observer = new ResizeObserver((entries) => {
            // Scrolling or an animation can advance before every observer delivery. The mounted
            // rows still describe the same content while the inputs and revision are unchanged.
            const current = v.frame;
            const stale =
                sizes.frame !== current &&
                (sizes.layout !== v.inputs || sizes.revision !== v.inputs?.dataSource?.getRevision());
            const measurements: [Row<T>, number][] = [];
            for (const entry of entries) {
                const row = sizes.cells.get(entry.target);
                const size = entry.contentRect[axis];
                // A hidden host would also invalidate every cached row by reporting a zero cross size.
                if (size === 0 && !entry.target.getClientRects().length) continue;
                if (row) {
                    if (stale) {
                        // Reobserve after commit. This notification belongs to the old DOM.
                        observer.unobserve(entry.target);
                        sizes.cells.delete(entry.target);
                    } else if (!row.fixed) measurements.push([row, size]);
                    controls.growCross(entry.contentRect[h ? "height" : "width"]);
                } else if (entry.target === node || entry.target === owner) measure();
                else if (entry.target === header.current) setHeader(size);
                else if (entry.target === footer.current) setFooter(size);
                else if (entry.target === separator.current) setSeparator(size);
            }
            if (measurements.length) publish(v.update({ frame: current, measurements }));
        });
        sizes.observer = observer;
        observer.observe(node);
        if (owner) observer.observe(owner);
        const scroller = useWindowScroll ? window : target;
        scroller.addEventListener("scrollend", controls.events.prepare);
        if (useWindowScroll) window.addEventListener("resize", measure);
        return () => {
            observer.disconnect();
            sizes.observer = undefined;
            sizes.cells.clear();
            scroller.removeEventListener("scrollend", controls.events.prepare);
            if (useWindowScroll) window.removeEventListener("resize", measure);
        };
    }, [
        h,
        controls,
        owner,
        padding,
        resize,
        props.onLayout,
        props.scrollElement,
        !custom,
        useWindowScroll,
        sizes,
        axis,
        setHeader,
        setFooter,
        setSeparator,
        publish,
        v,
    ]);
    React.useLayoutEffect(() => {
        if (!owner) return;
        controls.events.relativeOffset = local;
        const target = useWindowScroll ? window : owner;
        const update = () => {
            if (v.height && node.getClientRects().length) scroll();
        };
        const node = host.current!;
        const observer = new ResizeObserver(update);
        // An earlier sibling can move the list without resizing its scroll owner.
        for (let el: Element | null = node; el && el !== owner; el = el.parentElement) {
            observer.observe(el);
            for (let sibling = el.previousElementSibling; sibling; sibling = sibling.previousElementSibling)
                observer.observe(sibling);
        }
        target.addEventListener("scroll", scroll);
        return () => {
            observer.disconnect();
            controls.events.relativeOffset = undefined;
            target.removeEventListener("scroll", scroll);
        };
    }, [owner, scroll, v, useWindowScroll, controls, local]);

    // Custom hosts may consume onScroll themselves, so read the DOM event directly.
    React.useLayoutEffect(() => {
        if (!custom) return;
        const node = host.current!;
        node.addEventListener("scroll", scroll);
        return () => node.removeEventListener("scroll", scroll);
    }, [!custom, scroll]);

    React.useLayoutEffect(() => {
        let pending: number | undefined;
        const requested = new Set<string>();
        controls.measure = (key) => {
            requested.add(key);
            if (pending !== undefined) return;
            pending = requestAnimationFrame(() => {
                pending = undefined;
                const current = v.frame;
                const measurements: [Row<T>, number][] = [];
                for (const row of current.rows) {
                    if (!requested.has(row.key) || row.fixed) continue;
                    const node = v.elements.get(row.index) as Element | undefined;
                    if (!node?.getClientRects().length) continue;
                    // Computed dimensions stay in layout pixels under transformed ancestors.
                    measurements.push([row, Number.parseFloat(getComputedStyle(node)[axis])]);
                }
                requested.clear();
                if (measurements.length) publish(v.update({ frame: current, measurements }));
            });
        };
        return () => {
            if (pending !== undefined) cancelAnimationFrame(pending);
            controls.measure = undefined;
        };
    }, [axis, controls, publish, v]);

    React.useLayoutEffect(() => {
        const { observer, cells: previous } = sizes;
        if (!observer) return;
        const cells = new Map<Element, Row<T> | null>();
        const children = layer.current!.firstElementChild!.children;
        v.elements.clear();
        // Bind measurements in committed DOM order, even if a newer frame has been requested.
        const ordered = slots ? ([] as Row<T>[]) : frame.rows;
        if (slots) for (const row of frame.rows) ordered[row.slot] = row;
        let i = 0;
        for (const row of ordered) {
            if (!row) continue;
            const child = children[i++];
            if (!child) continue;
            v.elements.set(row.index, child);
            if (row.fixed && !controls.inferCross) continue;
            cells.set(child, row);
        }
        // The first row's separator follows its content in the row element.
        const first = frame.rows[0];
        const leading = Separator && first && !first.lastRow ? v.elements.get(first.index) : undefined;
        separator.current = (leading as Element | undefined)?.lastElementChild ?? null;
        for (const node of [header.current, footer.current, separator.current])
            if (node) {
                cells.set(node, null);
                if (previous.has(node)) continue;
                const size = node.getBoundingClientRect()[axis];
                if (node === header.current) setHeader(size);
                else if (node === footer.current) setFooter(size);
                else setSeparator(size);
            }
        // A recycled element can keep the same dimensions while representing a new, unmeasured item.
        for (const [node, row] of previous) {
            const next = cells.get(node);
            if (next === undefined || next?.key !== row?.key || (next && v.geometry.known(next.index) === undefined)) {
                observer.unobserve(node);
                previous.delete(node);
            }
        }
        for (const node of cells.keys()) if (!previous.has(node)) observer.observe(node);
        sizes.cells = cells;
        sizes.frame = frame;
        sizes.layout = v.frame === frame ? v.inputs : undefined;
        sizes.revision = revision;
        // A smooth scroll can paint newly mounted rows before ResizeObserver's update commits.
        const moving = v.fling || controls.webAnimating;
        if ((moving || v.browserMotion || (props.maintainScrollAtEnd && v.followingEnd)) && sizes.layout) {
            const measurements: [Row<T>, number][] = [];
            for (const [node, row] of cells) {
                if (row && !row.fixed && (moving || !previous.has(node)) && node.getClientRects().length)
                    measurements.push([row, Number.parseFloat(getComputedStyle(node)[axis])]);
            }
            if (measurements.length) publish(v.update({ frame, measurements }));
        }
    });
    const hidden = !owner && !custom && !(h ? showX : showY);
    const indicator = hidden ? `legend-list-scrollbar-${h ? "x" : "y"}-hidden` : "";
    React.useInsertionEffect(() => {
        if (!indicator || document.getElementById(indicator)) return;
        const style = document.createElement("style");
        style.id = indicator;
        style.textContent = `.${indicator}::-webkit-scrollbar:${h ? "horizontal" : "vertical"}{display:none}`;
        document.head.appendChild(style);
    }, [indicator, h]);
    const attributes = hostProps(props);
    delete attributes.showsHorizontalScrollIndicator;
    delete attributes.showsVerticalScrollIndicator;
    delete attributes.scrollEventThrottle;
    delete attributes.testID;
    delete attributes.scrollEnabled;
    const position = (offset: number): React.CSSProperties => ({
        position: "absolute",
        [start]: offset,
        ...(h
            ? { display: "flex", height: controls.inferCross ? "auto" : "100%", width: "max-content" }
            : { width: "100%" }),
    });
    const gap = props.columnWrapperStyle?.columnGap ?? props.columnWrapperStyle?.gap ?? 0;
    const epoch = placement ? adjustment(frame) : 0;
    const renderSeparator = React.useMemo(
        () =>
            Separator &&
            ((item: T) => (
                <div>
                    <Separator leadingItem={item} />
                </div>
            )),
        [Separator],
    );
    const renderRow = React.useCallback(
        (row: Row<T>) => {
            const isHeader = v.headers?.next.has(row.index);
            const left = Number.parseFloat(row.left) / 100;
            const width = Number.parseFloat(row.width) / 100;
            const column = h
                ? {}
                : {
                      [rtl ? "right" : "left"]: gap ? `calc(${row.left} + ${gap * left}px)` : row.left,
                      width: gap ? `calc(${row.width} - ${gap * (1 - width)}px)` : row.width,
                  };
            const ready =
                !props.experimental_hideItemsUntilMeasured || row.fixed || v.geometry.known(row.index) !== undefined;
            const style: React.CSSProperties = {
                // Limit repaints to each recycled row. As with PositionView, this clips row overflow.
                contain: "paint layout style",
                willChange: !v.fling && !v.browserMotion ? "transform" : undefined,
                ...position(v.leading + row.top),
                ...column,
                opacity: ready ? undefined : 0,
                scrollSnapAlign: props.snapToIndices?.includes(row.index) ? "start" : undefined,
                ...(row.sticky && { position: "sticky", [start]: props.stickyHeaderConfig?.offset ?? 0 }),
                zIndex: isHeader ? row.index + 1000 : undefined,
            };
            const key = props.recycleItems ? row.type : row.key;
            const item = cell(row, row.key, row.lastRow ? undefined : renderSeparator);
            // As in the references, sticky headers keep the list's own position view.
            if (placement && !isHeader)
                return (
                    <Position
                        active={controls.active}
                        component={placement}
                        epoch={epoch}
                        horizontal={!!h}
                        id={row.slot}
                        identity={row.key}
                        key={key}
                        moving={controls.moving}
                        position={v.leading + row.top}
                        ready={ready}
                        refView={null}
                        style={style as object}
                    >
                        {item}
                    </Position>
                );
            return (
                <div key={key} style={style}>
                    {isHeader && props.stickyHeaderConfig?.backdropComponent && (
                        <div style={{ inset: 0, pointerEvents: "none", position: "absolute" }}>
                            {component(props.stickyHeaderConfig.backdropComponent)}
                        </div>
                    )}
                    {item}
                </div>
            );
        },
        [
            v.headers,
            v,
            v.leading,
            h,
            start,
            rtl,
            gap,
            controls.inferCross,
            props.recycleItems,
            props.experimental_hideItemsUntilMeasured,
            props.snapToIndices,
            props.stickyHeaderConfig?.backdropComponent,
            props.stickyHeaderConfig?.offset,
            cell,
            renderSeparator,
            placement,
            epoch,
            placement && controls.active,
            placement && controls.moving,
        ],
    );
    const rows = useRows(slots, frame, renderRow);
    const style: React.CSSProperties = {
        ...(h && { height: "100%" }),
        direction: rtl === undefined ? undefined : rtl ? "rtl" : "ltr",
        ...content,
        boxSizing: "border-box",
        [axis]: frame.total,
        ...(controls.intrinsic && { [h ? "minHeight" : "minWidth"]: controls.intrinsic + padding }),
        position: "relative",
        ...(h ? { paddingInline: 0 } : { paddingBlock: 0 }),
    };
    // A compositor scroll can outrun React by several screens. Keep the last complete
    // window in view until its replacement commits. The outer layer still owns the full extent.
    const fast = v.fling && !h && !owner;
    const children = (
        <div
            className={["legend-list-content-container", props.contentContainerClassName].filter(Boolean).join(" ")}
            ref={layer}
            style={fast ? { ...style, overflow: "clip" } : style}
        >
            <div
                style={
                    fast
                        ? { height: 1, position: "sticky", top: 0, transform: `translateY(${-v.scroll}px)` }
                        : { display: "contents" }
                }
            >
                {rows}
                {props.ListHeaderComponent && (
                    <div
                        ref={header}
                        style={{ ...position(insetStart), ...(props.ListHeaderComponentStyle as React.CSSProperties) }}
                    >
                        {component(props.ListHeaderComponent)}
                    </div>
                )}
                {!v.geometry.length && component(props.ListEmptyComponent)}
                {props.ListFooterComponent && (
                    <div
                        ref={footer}
                        style={{
                            ...position(v.content - v.trailing - insetEnd - footerSize),
                            ...(props.ListFooterComponentStyle as React.CSSProperties),
                        }}
                    >
                        {component(props.ListFooterComponent)}
                    </div>
                )}
            </div>
        </div>
    );
    const snap = props.snapToIndices ? (h ? "x mandatory" : "y mandatory") : undefined;
    const { refScrollView } = props;
    const attach = React.useCallback(
        (instance: unknown) => {
            // React Native Web hosts forward their scrolling element with getScrollableNode.
            const scrollable = instance as { getScrollableNode?(): HTMLElement | null } | null;
            host.current = scrollable?.getScrollableNode?.() ?? (scrollable as HTMLElement | null);
            if (typeof refScrollView === "function") refScrollView(instance as never);
            else if (refScrollView) (refScrollView as React.MutableRefObject<unknown>).current = instance;
        },
        [refScrollView],
    );
    return provide(
        custom ? (
            <CustomScroll
                options={{
                    ...attributes,
                    children,
                    horizontal: !!h,
                    ref: attach,
                    scrollEnabled: props.scrollEnabled,
                    showsHorizontalScrollIndicator: showX,
                    showsVerticalScrollIndicator: showY,
                    style: {
                        ...props.style,
                        overflowAnchor: "none",
                        scrollSnapType: snap,
                    },
                    testID: props.testID,
                }}
                render={custom}
            />
        ) : (
            <div
                tabIndex={owner || props.scrollEnabled === false ? undefined : 0}
                {...attributes}
                className={indicator ? [props.className, indicator].filter(Boolean).join(" ") : props.className}
                data-testid={props["data-testid"] ?? props.testID}
                onScroll={owner ? undefined : scroll}
                ref={host as React.RefObject<HTMLDivElement>}
                style={{
                    ...(!owner && { [h ? "overflowY" : "overflowX"]: (h ? showY : showX) ? "auto" : "hidden" }),
                    ...props.style,
                    overflowAnchor: "none",
                    [h ? "overflowX" : "overflowY"]: owner
                        ? "visible"
                        : props.scrollEnabled === false
                          ? "hidden"
                          : "auto",
                    scrollSnapType: snap,
                }}
            >
                {children}
            </div>
        ),
    );
}

export const LegendList = React.forwardRef(List) as <T>(
    props: Props<T> & React.RefAttributes<Handle>,
) => React.ReactElement;

export {
    useAdaptiveRender,
    useAdaptiveRenderChange,
    useIsLastItem,
    useListScrollSize,
    useRecyclingEffect,
    useRecyclingState,
    useSyncLayout,
    useViewability,
    useViewabilityAmount,
} from "./hooks";
export { internal } from "./Position.native";
