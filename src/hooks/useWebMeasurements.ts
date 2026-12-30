import type * as React from "react";
import { flushSync } from "react-dom";

import type { LegendList } from "@/components/LegendList";
import type { Frame, Row } from "@/core/Viewport";
import { differs } from "@/core/validation";
import { abs, min } from "@/utils/math";
import { useCallback, useLayoutEffect, useRef, useState } from "./reactHooks";
import type { useViewport } from "./useViewport";

// Pinned rows follow the window in a frame. In item order, screen readers read them in place
// and React never moves a mounted row, which would drop a text selection inside it.
function inOrder<T>(rows: Row<T>[]) {
    return rows.some((row, i) => i && row.index < rows[i - 1].index)
        ? [...rows].sort((a, b) => a.index - b.index)
        : rows;
}

type NodeRef = React.RefObject<HTMLElement | null>;

export function useWebMeasurements<T>(
    view: ReturnType<typeof useViewport<T>>,
    props: Parameters<typeof LegendList<T>>[0],
    host: NodeRef,
    layer: NodeRef,
    owner: Element | null | undefined,
    useWindowScroll: boolean | undefined,
    padding: number,
    local: () => number,
    scroll: () => void,
    viewportSize: (el: Element | null) => number,
    readPadding: () => void,
) {
    const header = useRef<HTMLDivElement>(null);
    const footer = useRef<HTMLDivElement>(null);
    const {
        viewport: v,
        controls,
        resize,
        observe,
        hostPosition,
        setHeader,
        setFooter,
        setSeparator,
        frame,
        slots,
    } = view;
    const { horizontal: h, renderScrollComponent: custom, ItemSeparatorComponent: Separator } = props;
    const axis = h ? "width" : "height";
    // useViewport updates these before the measurement effects run.
    const committedProps = () => controls.props as typeof props;
    // Rendering and binding must use the same order, including streamed frames.
    let previousRows: Row<T>[] | undefined;
    let sorted: Row<T>[];
    function ordered(rows: Row<T>[]) {
        if (rows !== previousRows) {
            previousRows = rows;
            sorted = slots ? [...rows].sort((a, b) => a.slot - b.slot) : inOrder(rows);
        }
        return sorted;
    }
    const revision = () => v.inputs?.dataSource?.getRevision();
    const [sizes] = useState(() => ({
        cells: new Map<Element, Row<T> | null>(),
        content: undefined as ResizeObserver | undefined,
        // The layout size of each header, footer or separator when it was last measured.
        extents: new WeakMap<Element, number>(),
        flushing: false,
        frame: undefined as Frame<T> | undefined,
        height: undefined as number | undefined,
        hidden: false,
        layout: undefined as typeof v.inputs | undefined,
        measure(node: Element, size: number) {
            const { horizontal } = controls.props;
            this.extents.set(node, (node as HTMLElement)[horizontal ? "offsetWidth" : "offsetHeight"]);
            if (node === header.current) setHeader(size);
            else if (node === footer.current) setFooter(size);
            else if (node === this.separator) setSeparator(size);
        },
        observer: undefined as ResizeObserver | undefined,
        readPadding,
        revision: undefined as number | undefined,
        scroll,
        separator: null as Element | null,
        target: undefined as EventTarget | undefined,
        width: undefined as number | undefined,
    }));
    // Replacing a listener during event dispatch can lose that scroll. Only change it when the host changes.
    const listener = useCallback(() => sizes.scroll(), []);
    useLayoutEffect(() => {
        sizes.scroll = scroll;
        sizes.readPadding = readPadding;
        const target = useWindowScroll ? window : (owner ?? host.current);
        if (target === sizes.target) return;
        sizes.target?.removeEventListener("scroll", listener);
        sizes.target = target ?? undefined;
        target?.addEventListener("scroll", listener);
    });
    // Only hiding or unmounting the list runs this.
    useLayoutEffect(
        () => () => {
            sizes.hidden = true;
            sizes.target?.removeEventListener("scroll", listener);
            sizes.target = undefined;
        },
        [],
    );
    useLayoutEffect(() => {
        if (!custom && props.scrollElement === null) return;
        const node = host.current!;
        const target = owner ?? node;
        const measure = () => {
            sizes.readPadding();
            const cross = h ? node.clientHeight : node.clientWidth;
            controls.fitCross(cross - padding);
            resize(viewportSize(target), cross);
            committedProps().onLayout?.({ nativeEvent: { layout: node.getBoundingClientRect() } });
        };
        measure();
        // Rows have no padding of their own. The header, footer and separator can.
        const extent = (entry: ResizeObserverEntry) =>
            entry.borderBoxSize?.[0]?.[h ? "inlineSize" : "blockSize"] ?? entry.contentRect[axis];
        const receive = (entries: ResizeObserverEntry[]) => {
            let revealed = false;
            // Scrolling or an animation can advance before every observer delivery. The mounted
            // rows still describe the same content while the inputs and revision are unchanged.
            const current = v.frame;
            const stale = sizes.frame !== current && (sizes.layout !== v.inputs || sizes.revision !== revision());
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
                } else if (entry.target === node || entry.target === owner) {
                    measure();
                    revealed = sizes.hidden;
                    sizes.hidden = false;
                } else sizes.measure(entry.target, extent(entry));
            }
            controls.measureRows(current, measurements);
            // React removes the scroll listener while Suspense or Activity hides the list, so it can miss the last
            // offset. This runs before paint, once the list has a layout box again. A shared owner has its own check.
            if (!revealed || owner || controls.moving) return;
            const offset = local();
            if (offset !== v.scroll && abs(offset - hostPosition.offset) >= 0.5) flushSync(() => observe(offset));
        };
        // React commits an update from this callback after the paint. Until then, a row or header that
        // changed size would overlap its neighbors and leave the end. So would a new row that starts
        // above the screen and is taller than its estimate.
        const resized = (entries: ResizeObserverEntry[]) => {
            const latest = controls.props;
            let changed = false;
            let change = 0;
            for (const entry of entries) {
                const row = sizes.cells.get(entry.target);
                const next = row ? entry.contentRect[axis] : extent(entry);
                const top = entry.target === header.current;
                const bottom =
                    entry.target === footer.current && (latest.maintainScrollAtEnd || latest.alignItemsAtEnd);
                if (top || bottom ? !next : !row || row.fixed) continue;
                const size = top ? v.inputs?.header : bottom ? v.inputs?.footer : v.geometry.known(row!.index);
                if (size !== undefined) {
                    change += next - size;
                    changed ||= abs(size - next) > 0.5;
                } else if (row && row.index <= v.start)
                    changed ||= v.geometry.offset(row.index) + next > v.scroll - v.leading + 0.5;
            }
            // A host sized by its content would resize here too. The browser reports that as a loop error.
            const { height, slack } = v;
            const { total } = v.frame;
            const elastic =
                owner || (total > height - 1 && (slack ? change > slack : min(total, total + change) < height + 1));
            return changed && !elastic;
        };
        const observer = new ResizeObserver((entries) => {
            if (!resized(entries)) return receive(entries);
            // React also commits other pending updates here. Read every row in that commit, and observe
            // again in the next frame, because the browser reports a second resize here as a loop error.
            const { clientHeight, clientWidth } = node;
            sizes.flushing = true;
            try {
                flushSync(() => receive(entries));
            } finally {
                sizes.flushing = false;
            }
            // After an error, observing again would report the same size and fail on every frame.
            const live = sizes.observer;
            const held = [...sizes.cells.keys()];
            if (live !== observer || node.clientHeight !== clientHeight || node.clientWidth !== clientWidth)
                held.push(node);
            for (const el of held) live?.unobserve(el);
            sizes.content?.disconnect();
            requestAnimationFrame(() => {
                for (const el of held)
                    if (el === host.current || sizes.cells.has(el))
                        sizes.observer?.observe(el, sizes.cells.get(el) === null ? { box: "border-box" } : undefined);
                if (layer.current) sizes.content?.observe(layer.current, { box: "border-box" });
            });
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
    }, [local, padding, props.scrollElement, !custom]);
    useLayoutEffect(() => {
        if (!owner) return;
        const update = () => {
            if (node.getClientRects().length) listener();
        };
        const node = host.current!;
        const observer = new ResizeObserver(update);
        // An earlier sibling can move the list without resizing its scroll owner.
        for (let el: Element | null = node; el && el !== owner; el = el.parentElement) {
            observer.observe(el);
            for (let sibling = el.previousElementSibling; sibling; sibling = sibling.previousElementSibling)
                observer.observe(sibling);
        }
        return () => observer.disconnect();
    }, [local]);

    // The DOM has no content size event. A custom host receives the callback and reports for itself.
    const { onContentSizeChange } = props;
    const reportsSize = !custom && !!onContentSizeChange;
    useLayoutEffect(() => {
        if (!reportsSize) return;
        const node = layer.current!;
        const observer = new ResizeObserver(() => {
            // A hidden list has no size to report.
            if (!node.getClientRects().length) return;
            const { offsetHeight: height, offsetWidth: width } = node;
            if (height === sizes.height && width === sizes.width) return;
            sizes.height = height;
            sizes.width = width;
            committedProps().onContentSizeChange?.(width, height);
        });
        sizes.content = observer;
        observer.observe(node, { box: "border-box" });
        return () => {
            observer.disconnect();
            sizes.content = undefined;
        };
    }, [reportsSize]);

    // Read layout pixels even under transformed ancestors. Hidden nodes have no layout box.
    function readRow(batch: [Row<T>, number][], row: Row<T>) {
        const node = v.elements.get(row.index) as Element | undefined;
        if (!row.fixed && node?.getClientRects().length)
            batch.push([row, Number.parseFloat(getComputedStyle(node)[axis])]);
    }
    useLayoutEffect(() => {
        controls.readRow = readRow;
        return () => {
            controls.cancelMeasure?.();
            controls.readRow = undefined;
        };
    }, [axis]);

    const bind = (shown: Frame<T>) => {
        const { observer, cells: previous } = sizes;
        if (!observer) return;
        const cells = new Map<Element, Row<T> | null>();
        const children = layer.current!.firstElementChild!.firstElementChild!.firstElementChild!.children;
        v.elements.clear();
        // Bind measurements in committed DOM order, even if a newer frame has been requested.
        ordered(shown.rows).forEach((row, i) => {
            const child = children[i];
            if (!child) return;
            v.elements.set(row.index, child);
            if (!row.fixed || controls.inferCross) cells.set(child, row);
        });
        // The first row's separator follows its content in the row element.
        const first = shown.rows[0];
        const leading = Separator && first && !first.lastRow && (v.elements.get(first.index) as Element);
        sizes.separator = leading ? leading.lastElementChild : null;
        // The observer would report a new header or footer size after this commit scrolls to the end.
        const remeasure = sizes.flushing || (v.followingEnd && sizes.layout !== v.inputs);
        for (const node of [header.current, footer.current, sizes.separator]) {
            if (!node) continue;
            cells.set(node, null);
            const known = previous.has(node);
            if (known && !remeasure) continue;
            const layout = (node as HTMLElement)[h ? "offsetWidth" : "offsetHeight"];
            // The observer reports the exact size. Reading an unchanged node again could undo that.
            if (known && sizes.extents.get(node) === layout) continue;
            // The rectangle keeps fractions, but a transform on an ancestor scales it.
            const size = node.getBoundingClientRect()[axis];
            sizes.measure(node, abs(size - layout) >= 1 ? layout : size);
        }
        // A recycled element can keep the same dimensions while representing a new, unmeasured item.
        for (const [node, row] of previous) {
            const next = cells.get(node);
            if (next === undefined || next?.key !== row?.key || (next && v.geometry.needsSize(next))) {
                observer.unobserve(node);
                previous.delete(node);
            }
        }
        // A live resize can invalidate the next observer delivery before the cards measure.
        const reflow =
            sizes.flushing || (v.inputs?.layoutInternal && differs(sizes.layout, v.inputs, ["cross", "numColumns"]));
        const fresh: Row<T>[] = [];
        for (const [node, row] of cells) {
            // The header, footer and separator can have their own padding.
            if (!previous.has(node)) observer.observe(node, row ? undefined : { box: "border-box" });
            else if (!reflow) continue;
            if (row) fresh.push(row);
        }
        sizes.cells = cells;
        sizes.frame = shown;
        sizes.layout = v.frame === shown ? v.inputs : undefined;
        sizes.revision = revision();
        // Size new rows the next paint can show. ResizeObserver's update would commit after it.
        if (sizes.layout) {
            const measurements: [Row<T>, number][] = [];
            if (
                reflow ||
                v.fling ||
                controls.webAnimating ||
                v.browserMotion ||
                (props.maintainScrollAtEnd && v.followingEnd) ||
                v.needsRows()
            )
                for (const row of fresh) readRow(measurements, row);
            controls.measureRows(shown, measurements);
        }
    };
    useLayoutEffect(() => bind(frame));

    return { bind, footer, header, ordered };
}
