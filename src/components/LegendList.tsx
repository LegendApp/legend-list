import * as React from "react";
import { flushSync } from "react-dom";

import type { Controls } from "@/core/Controls";
import { Commit, Line, Pool } from "@/core/slots";
import { columnGap, type Row, type Target } from "@/core/Viewport";
import { differs, normalizeProps, sameValues } from "@/core/validation";
import { scrollLookahead } from "@/core/window";
import {
    useCallback,
    useEffect,
    useInsertionEffect,
    useLayoutEffect,
    useMemo,
    useRef,
    useState,
} from "@/hooks/reactHooks";
import {
    CustomScroll,
    component,
    contentPadding,
    type Handle,
    hostProps,
    type ListProps,
    useContentGap,
    useScrollCallback,
    useViewport,
} from "@/hooks/useViewport";
import { useWebMeasurements } from "@/hooks/useWebMeasurements";
import { flat, nativeOnly } from "@/platform/domProps";
import { timestamp } from "@/utils/clock";
import { abs, max, min } from "@/utils/math";
import { Position, type PositionComponent } from "./Position.native";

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
        onContentSizeChange?: (width: number, height: number) => void;
        scrollEnabled?: boolean;
        showsHorizontalScrollIndicator?: boolean;
        showsVerticalScrollIndicator?: boolean;
        testID?: string;
        // Wrapper-only contract shared with the references. The public web types omit it.
        renderScrollComponent?: (props: ScrollHostProps) => React.ReactElement | null;
        positionComponentInternal?: PositionComponent;
    };
type Sides = Record<"paddingBottom" | "paddingLeft" | "paddingRight" | "paddingTop", number>;
type ScrollHostProps = Record<string, unknown> & {
    children: React.ReactNode;
    horizontal?: boolean;
    ref: (instance: unknown) => void;
    style?: React.CSSProperties;
};

function List<T>(inputProps: Props<T>, ref: React.ForwardedRef<Handle>) {
    const content = flat(inputProps.contentContainerStyle);
    const { props } = useContentGap(normalizeProps(inputProps), content);
    const { horizontal: h, ItemSeparatorComponent: Separator } = props;
    const outer = flat(props.style);
    const { showsHorizontalScrollIndicator: showX = true, showsVerticalScrollIndicator: showY = true } = props;
    const host = useRef<HTMLElement | null>(null);
    const layer = useRef<HTMLDivElement>(null);
    const custom = props.renderScrollComponent;
    const placement = props.positionComponentInternal;
    // Horizontal rows follow the direction of their scroller, which can belong to the page.
    const [reversed, setReversed] = useState(!!props.rtl);
    const rtl = h ? reversed : props.rtl;
    const sign = h && rtl ? -1 : 1;
    const axis = h ? "width" : "height";
    const start = h ? (rtl ? "right" : "left") : "top";
    // Only the browser knows the size of a class or of a CSS length such as "1rem".
    const paddings = Object.entries(content ?? {}).filter(([name]) => name.startsWith("padding"));
    const resolvesPadding =
        !!props.contentContainerClassName ||
        paddings.some(([name, value]) => typeof value === "string" || /(Block|Inline)(Start|End)$/.test(name));
    const [resolved, setResolved] = useState<Sides>();
    const { before, after, padding } = contentPadding(
        resolvesPadding ? { ...content, ...resolved } : content,
        h,
        rtl,
        content?.paddingInline,
        content?.paddingBlock,
    );
    // A custom host owns its scrolling, as in the references.
    const useWindowScroll = !custom && props.scrollElement === undefined && props.useWindowScroll;
    const owner = custom
        ? undefined
        : useWindowScroll && typeof document !== "undefined"
          ? document.scrollingElement
          : props.scrollElement;
    // A server render has no window to find, but its styles must match.
    const outside = useWindowScroll || !!owner;
    useLayoutEffect(() => {
        if (!h) return;
        // The window takes its direction from the body, even when the root element has another.
        const scroller = owner && owner === document.scrollingElement ? document.body : (owner ?? host.current!);
        setReversed(getComputedStyle(scroller).direction === "rtl");
    }, [owner, h, props.rtl, props.dir, outer?.direction]);
    const field = h ? "scrollLeft" : "scrollTop";
    const local = useCallback(() => {
        const node = host.current!;
        if (!owner) return node[field] * sign;
        const rect = node.getBoundingClientRect();
        const near = h ? "left" : "top";
        const edge =
            (useWindowScroll ? 0 : owner.getBoundingClientRect()[near] + owner[h ? "clientLeft" : "clientTop"]) +
            (sign < 0 ? owner.clientWidth : 0);
        return (edge - rect[start]) * sign;
    }, [owner, field, start, sign, h, useWindowScroll]);
    // Before the effects of useViewport, whose callbacks can read the state.
    useLayoutEffect(() => {
        if (!owner) return;
        controls.events.relativeOffset = local;
        return () => {
            controls.events.relativeOffset = undefined;
        };
    }, [local]);
    const write = useCallback(
        (offset: number, controller: Controls<T>) => {
            if (owner) {
                owner[field] += (offset - local()) * sign;
                return;
            }
            const element = host.current!;
            if (
                field === "scrollTop" &&
                controller.view.beforeShift !== undefined &&
                !controller.moving &&
                offset > element.scrollTop &&
                element.ownerDocument?.defaultView?.CSS?.supports("-webkit-touch-callout", "none")
            ) {
                // WebKit can restore the old offset on the next drag or momentum frame.
                const overflow = element.style.overflowY;
                element.style.overflowY = "hidden";
                try {
                    void element.offsetHeight;
                    element.scrollTop = offset;
                } finally {
                    element.style.overflowY = overflow;
                }
            } else element[field] = offset * sign;
        },
        [local],
    );
    const windowSize = () => (typeof window === "undefined" ? 0 : h ? window.innerWidth : window.innerHeight);
    const viewportSize = (el: Element | null) =>
        useWindowScroll ? windowSize() : (el?.[h ? "clientWidth" : "clientHeight"] ?? 0);
    const scrollRef = useMemo(() => {
        const node = () => (owner ?? host.current) as HTMLElement | null;
        const target = () => (useWindowScroll ? window : node());
        const contentNode = () => layer.current;
        const limit = () =>
            max(0, ((owner ? layer : host).current?.[h ? "scrollWidth" : "scrollHeight"] ?? 0) - viewportSize(node()));
        const clamp = (value: number) => sign * max(0, min(limit(), value * sign));
        const raw = () => (host.current ? sign * local() : 0);
        const move = (offset: number, animated = true) => {
            const dest = clamp(offset) + (owner ? owner[field] - raw() : 0);
            target()?.scrollTo({ behavior: animated ? "smooth" : "instant", [h ? "left" : "top"]: dest });
        };
        const current: import("@/platform/scrollview-types").ScrollViewMethods = {
            getBoundingClientRect: () => host.current?.getBoundingClientRect(),
            getContentNode: contentNode,
            getCurrentScrollOffset: () => (owner ? clamp(raw()) : raw()),
            getMaxScrollOffset: limit,
            getRawScrollOffset: raw,
            getScrollableNode: node,
            getScrollEventTarget: target,
            getScrollResponder: node,
            isScrollInRange: () => !owner || abs(raw() - clamp(raw())) <= 1,
            isWindowScroll: () => !!useWindowScroll,
            scrollBy: (x, y) => target()?.scrollBy(x, y),
            scrollTo: ({ x = 0, y = 0, animated }) => move(h ? x : y, animated),
            scrollToEnd: (options) => move(sign * limit(), options?.animated),
            scrollToOffset: ({ offset, animated }) => move(offset, animated),
        };
        return { current };
    }, [local]);
    const layout = useViewport(
        // The custom host receives refScrollView itself.
        custom ? { ...props, refScrollView: undefined } : props,
        ref,
        write,
        false,
        scrollRef,
        before,
        after,
        windowSize,
        { minSize: h ? content?.minWidth : content?.minHeight },
    );
    const {
        adjustment,
        cell,
        provide,
        commit,
        frame,
        count,
        outdated,
        slots,
        stream,
        hostPosition,
        observe,
        publish,
        viewport: v,
        controls,
        placeholder,
    } = layout;
    // Most mounted rows keep their distance from the middle one, so place rows from there.
    const origin = useRef(0);
    stream.place ??= (view, { rows, total }) => {
        const row = rows[rows.length >> 1];
        const prior = row && stream.frame.rows.find(({ key }) => key === row.key);
        if (prior) origin.current += row.top - prior.top;
        // Pinned and animated rows need the content's own coordinates. An origin left
        // beyond shorter content would extend the scroll range.
        if (view.headers || view.inputs?.positionComponentInternal || view.leading + origin.current > total)
            origin.current = 0;
        return origin.current;
    };
    useLayoutEffect(() => {
        const drive = (target: Target, animated: boolean) => {
            if (!animated || typeof requestAnimationFrame !== "function") return false;
            const started = timestamp(),
                from = v.scroll;
            const step = () => {
                const t = min(1, (timestamp() - started) / 250);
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
        controls.motion = { drive };
        return () => {
            controls.motion = undefined;
        };
    }, []);
    // Recent input distinguishes user scrolling from browser and script animations.
    const input = useRef<{
        at: number;
        held: boolean;
        endLanding?: typeof v.landing;
        refill?: ReturnType<typeof setTimeout>;
        motion?: ReturnType<typeof setTimeout>;
    }>({ at: -Infinity, held: false }).current;
    useLayoutEffect(() => {
        if (props.scrollEnabled === false) return;
        const node = owner ?? host.current!;
        const target: EventTarget = useWindowScroll ? window : node;
        let last = -Infinity,
            previous = 0,
            touching: boolean | undefined;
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
            if (/up|end|cancel/.test(type)) {
                input.held = false;
                input.at = event.timeStamp;
                return;
            }
            if (type !== "keydown") {
                input.held = type !== "wheel";
                input.at = event.timeStamp;
            }
            if (event.defaultPrevented || !v.height) return;
            const offset = local(),
                end = v.endOffset;
            if (owner && (offset >= v.frame.total || offset <= -v.height)) return;
            let delta = 0;
            if (event instanceof WheelEvent) {
                if (event.ctrlKey) return;
                delta = h ? event.deltaX * sign || (event.shiftKey ? event.deltaY : 0) : event.deltaY;
                const fresh = event.timeStamp - last > 150 || delta * previous < 0 || abs(delta) > abs(previous) * 2;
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
                if (at >= borderStart && at < (h ? box.height : box.width) - borderEnd) controls.gesture();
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
        const events =
            "wheel keydown touchstart touchmove touchend touchcancel pointerdown pointerup pointercancel".split(" ");
        for (const name of events) target.addEventListener(name, handle, { passive: name !== "keydown" });
        return () => {
            for (const name of events) target.removeEventListener(name, handle);
        };
    }, [props.scrollEnabled, local]);
    const onScroll = useScrollCallback(props.onScroll, props.scrollEventThrottle);
    useEffect(
        () => () => {
            clearTimeout(input.refill);
            clearTimeout(input.motion);
        },
        [input],
    );
    const scroll = useCallback(() => {
        if (!v.height) return;
        const value = local();
        if (owner && (value >= v.frame.total || value <= -v.height)) return controls.events.visibility();
        const end = v.endOffset;
        const offset = owner ? max(0, min(value, end)) : value;
        if (v.landing === input.endLanding && offset < end - 1) v.landing = undefined;
        // A scroll event for the last write can arrive while a newer anchor awaits commit.
        if (offset !== v.scroll && abs(offset - hostPosition.offset) >= 0.5) {
            // Without recent user input this may be a browser smooth scroll.
            // Writing a measurement correction would cancel it.
            clearTimeout(input.motion);
            v.browserMotion = !input.held && timestamp() - input.at > 300;
            if (v.browserMotion)
                input.motion = setTimeout(() => {
                    v.browserMotion = false;
                }, 100);
            // A scrollbar jump can expose a completely blank viewport before React commits.
            // Fill the landing window now and defer extra rows until the jumps stop.
            const distance = abs(offset - v.scroll);
            const jump = distance > v.height;
            if (jump || input.refill !== undefined || (!owner && !h && distance > (v.height * 2) / 3)) {
                // Rows reached by jumping to the end were positioned from estimates. Keep the
                // end, not the first visible row, while they measure.
                if (jump && offset >= end - 1 && !v.request)
                    v.landing = input.endLanding = {
                        expires: timestamp() + 1000,
                        jump: true,
                        target: { end: true },
                    };
                clearTimeout(input.refill);
                // A measurement correction would cancel the browser's Home/End animation.
                v.fling = true;
                v.drawLimit = 50;
                input.refill = setTimeout(() => {
                    input.refill = undefined;
                    v.fling = false;
                    v.drawLimit = Infinity;
                    publish(v.relayout({ suppressFollow: true }));
                }, 64);
                flushSync(() => observe(offset));
                // A small step can reuse the entire row window without another React commit.
                stretch();
            } else if (!owner && !h && distance * 2 > scrollLookahead(v)) flushSync(() => observe(offset));
            else observe(offset);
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
    }, [local, onScroll]);
    const readPadding = () => {
        const node = layer.current;
        if (!resolvesPadding || !node?.getClientRects().length) return;
        const inline = node.style;
        const { cssText, transition } = inline;
        const assign = (names: readonly string[], value: string) => {
            for (const name of names) inline[name as "padding"] = value;
        };
        // The rendered style has zeros along the scroll axis, which would hide the padding.
        assign(["padding", "paddingBlock", "paddingInline"], "");
        for (const [name, value] of paddings)
            assign([name], typeof value === "number" ? `${value}px` : String(value ?? ""));
        inline.transition = "none";
        const computed = getComputedStyle(node);
        const next = {} as Sides;
        for (const side of ["paddingBottom", "paddingLeft", "paddingRight", "paddingTop"] as const)
            next[side] = Number.parseFloat(computed[side]) || 0;
        // An empty list leaves all of it to CSS.
        if (!placeholder) {
            inline.cssText = cssText;
            // React writes only the properties that change, so a changed `padding` undoes an unchanged zero.
            assign(
                h ? ["paddingInline", "paddingLeft", "paddingRight"] : ["paddingBlock", "paddingBottom", "paddingTop"],
                "0px",
            );
            // Apply the zeros before transitions are back, or a class with one would animate to them.
            inline.transition = "none";
            void computed.paddingTop;
        }
        inline.transition = transition;
        if (
            differs(contentPadding({ ...content, ...next }, h, rtl), { after, before, padding }, [
                "after",
                "before",
                "padding",
            ])
        )
            setResolved(next);
    };
    useLayoutEffect(readPadding, [props.contentContainerClassName, JSON.stringify(paddings), h, !placeholder]);
    // A percentage or a responsive class can change with the size of the list.
    const { bind, ordered, header, footer } = useWebMeasurements(
        layout,
        props,
        host,
        layer,
        owner,
        useWindowScroll,
        padding,
        local,
        scroll,
        viewportSize,
        readPadding,
    );
    const hidden = !outside && !custom && !(h ? showX : showY);
    const indicator = hidden ? `legend-list-scrollbar-${h ? "x" : "y"}-hidden` : "";
    useInsertionEffect(() => {
        if (!indicator || document.getElementById(indicator)) return;
        const style = document.createElement("style");
        style.id = indicator;
        style.textContent = `.${indicator}::-webkit-scrollbar:${h ? "horizontal" : "vertical"}{display:none}`;
        document.head.appendChild(style);
    }, [indicator]);
    const attributes = hostProps(props, custom ? undefined : nativeOnly);
    const position = (offset: number): React.CSSProperties => ({
        position: "absolute",
        [start]: offset,
        ...(h
            ? { display: "flex", height: controls.inferCross ? "auto" : "100%", width: "max-content" }
            : { width: "100%" }),
    });
    const gap = columnGap(props.columnWrapperStyle);
    const epoch = placement ? adjustment(frame) : 0;
    const renderSeparator = useMemo(
        () =>
            Separator &&
            ((item: T) => (
                <div>
                    <Separator leadingItem={item} />
                </div>
            )),
        [Separator],
    );
    // Pinned and animated rows need the content's own coordinates.
    const absolute = !!(v.headers || placement);
    const base = absolute ? v.leading : 0;
    const renderRow = useCallback(
        (row: Row<T>) => {
            const isHeader = v.headers?.next.has(row.index);
            // A gap moves each column by its share and narrows it by the rest.
            const inset = (length: string, share: number) => (gap ? `calc(${length} + ${gap * share}px)` : length);
            const column = !h && {
                [rtl ? "right" : "left"]: inset(row.left, Number.parseFloat(row.left) / 100),
                width: inset(row.width, Number.parseFloat(row.width) / 100 - 1),
            };
            const ready = !props.experimental_hideItemsUntilMeasured || !v.geometry.needsSize(row);
            const style: React.CSSProperties = {
                // Keep layout changes inside each row. Paint containment would clip its shadows and focus rings.
                contain: "layout style",
                willChange: !v.fling && !v.browserMotion ? "transform" : undefined,
                ...position(base + row.top - origin.current),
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
                        component={placement}
                        horizontal={!!h}
                        id={row.slot}
                        key={key}
                        refView={null}
                        style={style as object}
                        value={{
                            active: controls.active,
                            identity: row.key,
                            position: v.leading + row.top,
                            ready,
                            state: { layoutAdjustmentEpoch: epoch, scrollingTo: controls.moving },
                        }}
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
            base,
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
    const edge = (
        refView: React.Ref<HTMLDivElement>,
        offset: number,
        child: Props<T>["ListHeaderComponent"],
        look: Props<T>["ListHeaderComponentStyle"],
    ) =>
        child && (
            <div
                ref={refView}
                style={{
                    ...position(offset),
                    ...(placeholder && { position: "static" }),
                    ...flat(look),
                }}
            >
                {component(child)}
            </div>
        );
    const style: React.CSSProperties = {
        // Rows are absolute. Only the parts of an empty list take their size and place from these.
        display: h || props.alignItemsAtEnd ? "flex" : undefined,
        flexDirection: h ? undefined : "column",
        // A flex host would shrink the content to its rows and drop the space after them.
        flexShrink: 0,
        height: "100%",
        justifyContent: placeholder && props.alignItemsAtEnd ? "flex-end" : undefined,
        [h ? "minWidth" : "minHeight"]: "max-content",
        direction: rtl === undefined ? undefined : rtl ? "rtl" : "ltr",
        ...content,
        boxSizing: "border-box",
        [axis]:
            // A host sized by its content needs an extent before it can report a viewport.
            !v.height
                ? before +
                  after +
                  (props.estimatedHeaderSize ?? 0) +
                  Math.ceil(count / (props.numColumns ?? 1)) * (props.estimatedItemSize ?? 100)
                : frame.total,
        ...(controls.intrinsic && { [h ? "minHeight" : "minWidth"]: controls.intrinsic + padding }),
        position: "relative",
        // The geometry includes the padding along the scroll axis, so only an empty list leaves it to CSS.
        ...(!placeholder &&
            (h
                ? { paddingInline: 0, paddingLeft: 0, paddingRight: 0 }
                : { paddingBlock: 0, paddingBottom: 0, paddingTop: 0 })),
    };
    // Absolute rows ignore the padding of their containing block. This box is in flow, so CSS insets
    // it across the axis and the rows, header and footer resolve against it.
    const contentBox: React.CSSProperties = {
        height: "100%",
        position: "relative",
        width: "100%",
    };
    // A compositor scroll can outrun React by several screens. Keep the last complete
    // window in view until its replacement commits. The outer layer still owns the full extent.
    // Offset with layout rather than a transform: past 2^24 px Chrome hit-tests transformed
    // rows with float precision and misses half of them.
    const fast = v.fling && !h && !owner;
    // The host takes the frame's extent directly, before a scroll write that needs it.
    const stretch = () => {
        const node = layer.current;
        if (!node) return;
        if (v.height) node.style[axis] = `${stream.frame.total}px`;
        const inner = node.firstElementChild!.firstElementChild as HTMLElement;
        // Only the committed fast layout uses this offset. It would shift the content box.
        if (v.fling && inner.style.position === "absolute") inner.style.top = `${-v.scroll}px`;
        if (footer.current) footer.current.style[start] = `${v.leading + v.geometry.total}px`;
    };
    const shapeOf = () => [
        v.inputs,
        v.height,
        v.leading,
        v.headers,
        v.fling,
        v.geometry.length > 0,
        controls.inferCross,
        controls.intrinsic,
        controls.inset,
        controls.anchorOffset,
        // These rows also read the state of the list's own render.
        (placement || props.experimental_hideItemsUntilMeasured) && {},
    ];
    const shape = shapeOf();
    const children = (
        <div
            className={["legend-list-content-container", props.contentContainerClassName].filter(Boolean).join(" ")}
            ref={layer}
            // The pinned box is in flow, so an end-aligned flex layer would drop it below the viewport.
            style={fast ? { ...style, display: "block", overflow: "clip" } : style}
        >
            <div style={fast ? { height: 1, position: "sticky", top: 0 } : { display: "contents" }}>
                <div
                    style={
                        fast
                            ? { position: "absolute", top: -v.scroll, width: "100%" }
                            : placeholder
                              ? { display: "contents" }
                              : contentBox
                    }
                >
                    <Commit
                        frame={frame}
                        outdated={outdated}
                        run={(shown) => {
                            commit(shown);
                            bind(shown);
                        }}
                        same={() => sameValues(shapeOf(), shape)}
                        stream={stream}
                    >
                        {(shown, hold) => (
                            <div
                                ref={() => stretch()}
                                style={
                                    absolute
                                        ? { display: "contents" }
                                        : { ...position(v.leading + origin.current), ...(!h && { left: 0 }) }
                                }
                            >
                                {hold(() =>
                                    slots ? (
                                        <Pool render={renderRow} slots={slots} />
                                    ) : (
                                        ordered(shown.rows).map((row) => (
                                            <Line
                                                key={row.key}
                                                render={renderRow}
                                                row={row}
                                                state={props.experimental_hideItemsUntilMeasured ? {} : origin.current}
                                            />
                                        ))
                                    ),
                                )}
                            </div>
                        )}
                    </Commit>
                    {edge(header, before, props.ListHeaderComponent, props.ListHeaderComponentStyle)}
                    {placeholder}
                    {edge(
                        footer,
                        v.leading + v.geometry.total,
                        props.ListFooterComponent,
                        props.ListFooterComponentStyle,
                    )}
                </div>
            </div>
        </div>
    );
    const scrollStyle: React.CSSProperties = {
        direction: h && props.rtl !== undefined ? (props.rtl ? "rtl" : "ltr") : undefined,
        ...outer,
        // Another scroller decides where the content starts.
        ...(h && outside && { direction: rtl ? "rtl" : "ltr" }),
        overflowAnchor: "none",
        scrollSnapType: props.snapToIndices ? (h ? "x mandatory" : "y mandatory") : undefined,
    };
    const { refScrollView } = props;
    const attach = useCallback(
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
                    style: scrollStyle,
                    testID: props.testID,
                }}
                render={custom}
            />
        ) : (
            <div
                tabIndex={outside || props.scrollEnabled === false ? undefined : 0}
                {...attributes}
                className={indicator ? [props.className, indicator].filter(Boolean).join(" ") : props.className}
                data-testid={props["data-testid"] ?? props.testID}
                ref={host as React.RefObject<HTMLDivElement>}
                style={{
                    ...(!outside && { [h ? "overflowY" : "overflowX"]: (h ? showY : showX) ? "auto" : "hidden" }),
                    ...scrollStyle,
                    [h ? "overflowX" : "overflowY"]: outside
                        ? "visible"
                        : props.scrollEnabled === false
                          ? "hidden"
                          : "auto",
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
} from "@/hooks/hooks";
export { internal } from "./Position.native";
