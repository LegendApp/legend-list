import * as React from "react";

import { component, type Handle, type ListProps, useViewport } from "./useViewport";
import type { Row } from "./Viewport";

type Props<T> = ListProps<T> & {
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
    onLayout?: (event: { nativeEvent: { layout: DOMRect } }) => void;
    scrollEnabled?: boolean;
    testID?: string;
};

function List<T>(props: Props<T>, ref: React.ForwardedRef<Handle>) {
    const { horizontal: h, rtl, ItemSeparatorComponent: Separator, contentContainerStyle: content } = props;
    const host = React.useRef<HTMLDivElement>(null);
    const header = React.useRef<HTMLDivElement>(null);
    const footer = React.useRef<HTMLDivElement>(null);
    const separator = React.useRef<HTMLDivElement>(null);
    const sign = h && rtl ? -1 : 1;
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
    const owner =
        props.useWindowScroll && typeof document !== "undefined" ? document.scrollingElement : props.scrollElement;
    const field = h ? "scrollLeft" : "scrollTop";
    const local = React.useCallback(() => {
        const node = host.current!;
        if (!owner) return node[field] * sign;
        const rect = node.getBoundingClientRect();
        const edge = props.useWindowScroll
            ? 0
            : owner.getBoundingClientRect()[start] + (h ? owner.clientLeft : owner.clientTop);
        return (edge - rect[start]) * sign;
    }, [owner, field, start, sign, h, props.useWindowScroll]);
    const write = React.useCallback(
        (offset: number) => {
            if (owner) owner[field] += (offset - local()) * sign;
            else host.current![field] = offset * sign;
        },
        [field, owner, local, sign],
    );
    const {
        cell,
        frame,
        observe,
        publish,
        resize,
        viewport: v,
        controls,
        setHeader,
        setFooter,
        setSeparator,
        setCross,
        insetStart,
        insetEnd,
        footerSize,
    } = useViewport(props, ref, write, false, host, before, after);
    const interact = React.useCallback(() => {
        controls.cancel();
        controls.interacted = true;
        v.held = undefined;
    }, [controls, v]);
    const scroll = React.useCallback(() => {
        if (!v.height) return;
        const value = local();
        if (owner && (value >= v.frame.total || value <= -v.height)) return;
        const offset = owner ? Math.max(0, Math.min(value, v.frame.total - v.height)) : value;
        if (offset !== v.scroll) {
            observe(offset);
            if (controls.interacted) props.onUserScroll?.();
        }
        const node = owner ?? host.current!;
        props.onScroll?.({
            nativeEvent: {
                contentInset: { bottom: 0, left: 0, right: 0, top: 0 },
                contentOffset: { x: h ? value : 0, y: h ? 0 : value },
                contentSize: {
                    height: h ? node.clientHeight : v.frame.total,
                    width: h ? v.frame.total : node.clientWidth,
                },
                layoutMeasurement: { height: node.clientHeight, width: node.clientWidth },
                zoomScale: 1,
            },
        });
    }, [local, owner, props.onScroll, props.onUserScroll, controls, h, observe, v]);
    React.useLayoutEffect(() => {
        const node = host.current!;
        const target = owner ?? node;
        const measure = () => {
            resize(
                props.useWindowScroll
                    ? h
                        ? window.innerWidth
                        : window.innerHeight
                    : h
                      ? target.clientWidth
                      : target.clientHeight,
            );
            setCross(h ? node.clientHeight : node.clientWidth);
            props.onLayout?.({ nativeEvent: { layout: node.getBoundingClientRect() } });
        };
        measure();
        const observer = new ResizeObserver(measure);
        observer.observe(node);
        if (owner) observer.observe(owner);
        if (props.useWindowScroll) window.addEventListener("resize", measure);
        return () => {
            observer.disconnect();
            if (props.useWindowScroll) window.removeEventListener("resize", measure);
        };
    }, [h, owner, resize, setCross, props.onLayout, props.useWindowScroll]);
    React.useLayoutEffect(() => {
        if (!owner) return;
        const target = props.useWindowScroll ? window : owner;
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
        target.addEventListener("wheel", interact);
        target.addEventListener("pointerdown", interact);
        return () => {
            observer.disconnect();
            target.removeEventListener("scroll", scroll);
            target.removeEventListener("wheel", interact);
            target.removeEventListener("pointerdown", interact);
        };
    }, [owner, scroll, interact, v, props.useWindowScroll]);

    React.useLayoutEffect(() => {
        const cells = new Map<Element, Row<T>>();
        const observer = new ResizeObserver((entries) => {
            const measurements: [Row<T>, number][] = [];
            for (const entry of entries) {
                const row = cells.get(entry.target);
                const size = entry.contentRect[axis];
                if (row) measurements.push([row, size]);
                else if (entry.target === header.current) setHeader(size);
                else if (entry.target === footer.current) setFooter(size);
                else if (entry.target === separator.current) setSeparator(size);
            }
            if (measurements.length) publish(v.update({ frame, measurements }));
        });
        const children = host.current!.firstElementChild!.children;
        v.elements.clear();
        for (const [i, row] of frame.rows.entries()) {
            const child = children[i];
            if (!child) continue;
            v.elements.set(row.index, child);
            if (row.fixed) continue;
            cells.set(child, row);
            observer.observe(child);
        }
        for (const node of [header.current, footer.current, separator.current])
            if (node) {
                const size = node.getBoundingClientRect()[axis];
                if (node === header.current) setHeader(size);
                else if (node === footer.current) setFooter(size);
                else setSeparator(size);
                observer.observe(node);
            }
        return () => observer.disconnect();
    }, [frame, v, axis, publish, setHeader, setFooter, setSeparator]);
    const position = (offset: number): React.CSSProperties => ({
        position: "absolute",
        [start]: offset,
        ...(h ? { display: "flex", height: "100%", width: "max-content" } : { width: "100%" }),
    });
    const gap = props.columnWrapperStyle?.columnGap ?? props.columnWrapperStyle?.gap ?? 0;
    const style: React.CSSProperties = {
        ...content,
        boxSizing: "border-box",
        [axis]: frame.total,
        position: "relative",
        ...(h ? { paddingInline: 0 } : { paddingBlock: 0 }),
    };
    return (
        <div
            {...{ "aria-label": props["aria-label"] }}
            className={props.className}
            data-testid={props["data-testid"] ?? props.testID}
            dir={rtl === undefined ? undefined : rtl ? "rtl" : "ltr"}
            id={props.id}
            onPointerDown={interact}
            onScroll={owner ? undefined : scroll}
            onWheel={interact}
            ref={host}
            role={props.role}
            style={{
                ...props.style,
                overflowAnchor: "none",
                [h ? "overflowX" : "overflowY"]: owner ? "visible" : props.scrollEnabled === false ? "hidden" : "auto",
                scrollSnapType: props.snapToIndices ? (h ? "x mandatory" : "y mandatory") : undefined,
            }}
        >
            <div className={props.contentContainerClassName} style={style}>
                {frame.rows.map((row, i) => {
                    const left = Number.parseFloat(row.left) / 100;
                    const width = Number.parseFloat(row.width) / 100;
                    const column = h
                        ? {}
                        : {
                              [rtl ? "right" : "left"]: gap ? `calc(${row.left} + ${gap * left}px)` : row.left,
                              width: gap ? `calc(${row.width} - ${gap * (1 - width)}px)` : row.width,
                          };
                    return (
                        <div
                            key={props.recycleItems ? row.slot : row.key}
                            style={{
                                ...position(v.leading + row.top),
                                ...column,
                                opacity:
                                    props.experimental_hideItemsUntilMeasured &&
                                    !row.fixed &&
                                    v.geometry.known(row.index) === undefined
                                        ? 0
                                        : undefined,
                                scrollSnapAlign: props.snapToIndices?.includes(row.index) ? "start" : undefined,
                                zIndex: row.sticky ? 1 : undefined,
                            }}
                        >
                            {row.sticky && component(props.stickyHeaderConfig?.backdropComponent)}
                            {cell(row)}
                            {Separator && !v.last(row.index) && (
                                <div ref={i === 0 ? separator : undefined}>
                                    <Separator leadingItem={row.item!} />
                                </div>
                            )}
                        </div>
                    );
                })}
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
                            ...position(frame.total - insetEnd - footerSize),
                            ...(props.ListFooterComponentStyle as React.CSSProperties),
                        }}
                    >
                        {component(props.ListFooterComponent)}
                    </div>
                )}
            </div>
        </div>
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
