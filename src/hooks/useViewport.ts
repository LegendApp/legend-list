import type * as React from "react";

import { Controls } from "@/core/Controls";
import { listLength } from "@/core/Geometry";
import { Slots, type Stream } from "@/core/slots";
import { type Frame, type ListInputs, type Row, Viewport } from "@/core/Viewport";
import { diagnostics, differs } from "@/core/validation";
import { endHeld, initialDelay, scrollLookahead } from "@/core/window";
import type { DataSource } from "@/data-source";
import { isNative } from "@/platform/host";
import type { LegendListPropsBase, LegendListRef } from "@/types.base";
import { abs, finite, max } from "@/utils/math";
import { Context, useRow } from "./hooks";
import {
    Children,
    createElement,
    isValidElement,
    memo,
    useCallback,
    useEffect,
    useImperativeHandle,
    useLayoutEffect,
    useMemo,
    useRef,
    useState,
} from "./reactHooks";

export const placementTolerance = 0.001;

type Common<T> = Omit<
    LegendListPropsBase<T, object>,
    "data" | "renderItem" | "children" | "dataSource" | "synchronous" | "onScroll"
> & {
    horizontal?: boolean;
    positionComponentInternal?: unknown;
    hasItemLayoutAnimationInternal?: boolean;
    anchoredEndSpaceOwnerInternal?: "list" | "scroll";
    /** End inset until the scroll component reports its own. */
    initialContentInsetEndInternal?: number;
    contentInset?: Partial<import("@/types.base").Insets>;
};
type Info<T> = { index: number; extraData: unknown; type: string | undefined; item: T };
export type ListProps<T> = Common<T> &
    (
        | {
              data: readonly T[];
              dataSource?: never;
              children?: never;
              renderItem: (info: Info<T> & { data: readonly T[] }) => React.ReactNode;
          }
        | {
              data?: never;
              dataSource: DataSource<T>;
              children?: never;
              renderItem: (info: Info<T | undefined> & { dataSource: DataSource<T> }) => React.ReactNode;
          }
        | { data?: never; dataSource?: never; children: React.ReactNode; renderItem?: never }
    );
export type Handle = LegendListRef;

type CellProps<T> = Pick<Row<T>, "item" | "index" | "type"> & {
    controls: Controls<T>;
    identity: string;
    last: boolean;
    size: { width: number; height: number };
    separator?: RenderSeparator<T>;
    data?: readonly T[];
    version?: number;
    renderItem: (row: RowRead<T>, item: T | undefined, type?: string) => React.ReactNode;
};
// Rendered by the cell so a stable renderer leaves the row and its hook users untouched.
export type RenderSeparator<T> = (item: T, index: number) => React.ReactNode;
type RowRead<T> = { index: number; data?: readonly T[]; indexRead?: boolean; dataRead?: boolean; live?: boolean };

const cellKeys = ["renderItem", "identity", "item", "type", "version"] as const;
export const Cell = memo(function RenderItem<T>(props: CellProps<T>) {
    const { item, index, type, renderItem } = props;
    const data = props.data ?? props.controls.view.inputs?.data;
    const committed = useRef<{ props: CellProps<T>; read: RowRead<T>; content: React.ReactNode } | null>(null);
    let result = committed.current;
    const prior = result?.props!;
    if (
        !result ||
        differs(prior, props, cellKeys) ||
        (result.read.indexRead && result.read.index !== index) ||
        (result.read.dataRead && result.read.data !== data)
    ) {
        const read = { data, index };
        result = { content: renderItem(read, item, type), props, read };
    }
    // Capturing unread data in the effect keeps the entire previous array on recycled cells.
    const observedData = result.read.dataRead ? data : undefined;
    // Event handlers can read a moved row later. Don't expose a speculative render.
    useLayoutEffect(() => {
        result.read.index = index;
        result.read.live = true;
        result.read.data = observedData;
        result.props = props;
        committed.current = result;
    });
    return createElement(Context.Provider, { value: props }, result.content, props.separator?.(item!, index));
}) as <T>(props: CellProps<T>) => React.ReactElement;

// Layout always sees every native event. Only the consumer's callback is throttled.
export function useScrollCallback<E>(send: ((event: E) => void) | undefined, interval = 0) {
    const enabled = !!send && interval > 0;
    const [state] = useState((): { last: number; timer?: ReturnType<typeof setTimeout> } => ({ last: -Infinity }));
    useLayoutEffect(
        () => () => {
            clearTimeout(state.timer);
            state.last = -Infinity;
        },
        [enabled, interval],
    );
    return useMemo(() => {
        if (!enabled) return send;
        return (event: E) => {
            const deliver = () => {
                state.last = Date.now();
                send(event);
            };
            const wait = state.last + interval - Date.now();
            clearTimeout(state.timer);
            if (wait > 0) {
                (event as { persist?: () => void }).persist?.();
                state.timer = setTimeout(deliver, wait);
            } else deliver();
        };
    }, [enabled, interval, send]);
}

// Keep host render callbacks in their own component so they can use hooks.
export function CustomScroll<P>({ render, options }: { render: (props: P) => React.ReactElement | null; options: P }) {
    return render(options);
}

type PaddingEdge = "Left" | "Right" | "Top" | "Bottom" | "Start" | "End";
type Padding = Partial<Record<"padding" | `padding${PaddingEdge}`, unknown>>;

// Rows are positioned absolutely. Geometry uses rowGap along the scroll axis on both orientations.
export function useContentGap<P extends { horizontal?: boolean | null; columnWrapperStyle?: unknown }>(
    normalized: P,
    content: Partial<Record<"gap" | "rowGap" | "columnGap", unknown>> | null | undefined,
) {
    const { horizontal: h } = normalized;
    const row = content?.rowGap ?? content?.gap;
    const column = content?.columnGap ?? content?.gap;
    const spacing = useMemo(() => {
        const x = finite(column) ? column : 0;
        const y = finite(row) ? row : 0;
        if (x || y) return { columnGap: h ? y : x, rowGap: h ? x : y };
    }, [h, row, column]);
    const props: P =
        spacing && !normalized.columnWrapperStyle ? { ...normalized, columnWrapperStyle: spacing } : normalized;
    return { props, spacing };
}

export function contentPadding(
    style: Padding | null | undefined,
    horizontal?: boolean,
    rtl?: boolean,
    horizontalPadding?: unknown,
    verticalPadding?: unknown,
) {
    const x = horizontalPadding ?? style?.padding;
    const y = verticalPadding ?? style?.padding;
    // As in Yoga, a start or end edge wins over the side it resolves to.
    const { paddingStart: start, paddingEnd: end } = style ?? {};
    const left = Number((rtl ? end : start) ?? style?.paddingLeft ?? x) || 0;
    const right = Number((rtl ? start : end) ?? style?.paddingRight ?? x) || 0;
    const top = Number(style?.paddingTop ?? y) || 0;
    const bottom = Number(style?.paddingBottom ?? y) || 0;
    return horizontal
        ? { after: rtl ? left : right, before: rtl ? right : left, padding: top + bottom }
        : { after: bottom, before: top, padding: left + right };
}

// These props invalidate layout and must never be forwarded to the scroll host.
const layoutNames =
    "keyExtractor viewabilityConfigCallbackPairs viewabilityConfig getFixedItemSize stickyHeaderIndices onItemSizeChanged columnWrapperStyle stickyHeaderConfig getItemType itemsAreEqual maintainVisibleContentPosition experimental_hideItemsUntilMeasured recycleItems hasItemLayoutAnimationInternal initialScrollAtEnd overrideItemLayout positionComponentInternal initialScrollOffset initialScrollIndex rtl maintainScrollAtEndThreshold anchoredEndSpace alignItemsAtEnd numColumns maintainScrollAtEnd estimatedItemSize dataVersion";
type Names<S extends string> = S extends `${infer Name} ${infer Rest}` ? Name | Names<Rest> : S;
type LayoutKey = Names<typeof layoutNames>;
const layoutKeys = layoutNames.split(" ") as LayoutKey[];

// The viewport reads the same props that invalidate its layout.
export type LayoutProps<T> = Pick<
    ListProps<T>,
    | LayoutKey
    | "alwaysRender"
    | "dataKey"
    | "drawDistance"
    | "estimatedListSize"
    | "extraData"
    | "horizontal"
    | "showImmediately"
>;
const listKeys = new Set<string>(
    (
        layoutNames +
        " onReady onViewableItemsChanged refreshing onRefresh showImmediately onLayout progressViewOffset renderItem refScrollView renderScrollComponent drawDistance dataKey experimental_adaptiveRender alwaysRender onFirstVisibleItemChanged onUserScroll contentContainerClassName data onMetricsChange onLoad extraData onScroll children useWindowScroll contentContainerStyle scrollElement synchronous clipItemOverflow onStickyHeaderChange snapToIndices contentInsetEndAdjustment dataSource"
    ).split(" "),
);
export function hostProps<P extends object>(props: P, omit?: ReadonlySet<string>) {
    const result: Record<string, unknown> = {};
    for (const key in props)
        if (!listKeys.has(key) && !omit?.has(key) && !/^(List|Item|estimated|on(Start|End)Reached)|Internal$/.test(key))
            result[key] = props[key];
    return result;
}

export function component(value: ListProps<unknown>["ListHeaderComponent"]) {
    return !value || isValidElement(value) ? value : createElement(value);
}

export function useViewport<T>(
    props: ListProps<T>,
    listRef: React.ForwardedRef<Handle>,
    write: (offset: number, controls: Controls<T>) => void,
    synchronous: boolean | "macos" | undefined,
    host: React.RefObject<unknown>,
    paddingStart: number,
    paddingEnd: number,
    windowSize: () => number,
    {
        minSize,
        seedRows,
        placing,
        fillsFromEnd,
        ios,
        inverted,
        nativeAnchor,
        headerOverlay,
        footerOverlay,
    }: {
        headerOverlay?: boolean;
        footerOverlay?: boolean;
        minSize?: unknown;
        seedRows?: boolean;
        placing?: boolean;
        fillsFromEnd?: boolean;
        ios?: boolean;
        inverted?: boolean;
        nativeAnchor?: ListInputs<T>["nativeAnchor"];
    } = {},
) {
    const {
        children: listChildren,
        data: items,
        dataSource,
        estimatedItemSize,
        extraData,
        getFixedItemSize,
        horizontal,
        renderItem: render,
        showImmediately,
    } = props;
    const estimatedExtent = props.estimatedListSize?.[horizontal ? "width" : "height"];
    const parent = useRow();
    const sourceKey = props.dataKey ?? parent?.identity;
    // Commit the measured host and its first rows together.
    const [box] = useState(() => ({
        collapsed: false,
        cross: 0,
        height: showImmediately ? (estimatedExtent ?? windowSize()) : 0,
        layout: undefined as (() => void) | undefined,
    }));
    const { height, cross } = box;
    const resize = useCallback(
        (value: number, span = box.cross) => {
            // Keep tracking content while the keyboard temporarily collapses the host.
            if (diagnostics && value === 0) diagnostics.empty(!!horizontal);
            box.collapsed = value <= 0;
            const extent = box.collapsed ? box.height : value;
            if (extent === box.height && span === box.cross) return;
            box.height = extent;
            box.cross = span;
            box.layout?.();
        },
        [horizontal],
    );
    const [header, setHeader] = useState<number>();
    const [footer, setFooter] = useState<number>();
    const [separator, setSeparator] = useState(0);

    const data = useMemo(
        () => items ?? (dataSource ? undefined : (Children.toArray(listChildren) as T[])),
        [items, dataSource, listChildren],
    );
    const [access] = useState(() => ({ current: data, tracked: false }));
    const renderNext = useCallback(
        (read: RowRead<T>, item: T | undefined, type?: string) => {
            if (!render) return item as React.ReactNode;
            return render({
                get data() {
                    read.dataRead = access.tracked = true;
                    return (read.live ? access.current : read.data)!;
                },
                dataSource,
                extraData,
                get index() {
                    read.indexRead = true;
                    return read.index;
                },
                item: item!,
                type,
            } as never);
        },
        // A new key or version renders every row again.
        [render, dataSource, extraData, sourceKey, props.dataVersion],
    );
    // An absolute overlay can span the entire content. Counting it as content would grow the list on every layout.
    const measuredHeader = props.ListHeaderComponent && !headerOverlay ? header : 0;
    const measuredFooter = props.ListFooterComponent && !footerOverlay ? footer : 0;
    const headerSize = measuredHeader ?? props.estimatedHeaderSize ?? 0;
    const footerSize = measuredFooter ?? 0;
    const estimate = (estimatedItemSize ?? 100) + (props.ItemSeparatorComponent ? separator : 0);
    function offsets(report?: import("@/viewportTypes").ReportedInset | null) {
        const end = horizontal ? (inverted ? "left" : "right") : "bottom";
        const native = isNative && ios ? props.contentInset : undefined;
        const external = report === undefined ? props.initialContentInsetEndInternal : report?.[end];
        const inset = (external ?? native?.[end] ?? 0) + max(0, props.contentInsetEndAdjustment ?? 0);
        const outside = isNative && props.anchoredEndSpaceOwnerInternal !== "scroll" && !inverted;
        return {
            fixedInset: report?.fixed,
            insetEnd: paddingEnd,
            insetStart: paddingStart,
            insetTop: isNative && ios && !horizontal ? max(0, report?.top ?? native?.top ?? 0) : 0,
            inverted,
            minimum: finite(minSize) ? minSize : 0,
            neverLift: report?.neverLift,
            outside: +outside && inset,
            restingInset: report?.resting,
            scrollInset: outside ? 0 : inset,
        };
    }
    function layout(bounds = offsets(), anchorOffset = 0, current = props) {
        return {
            height: box.height,
            inputs: {
                ...current,
                anchorOffset,
                cross: box.cross,
                data,
                dataKey: sourceKey,
                estimatedItemSize: estimate,
                estimateFromRows: !estimatedItemSize && !getFixedItemSize ? true : ("visible" as const),
                footer: footerSize,
                header: headerSize,
                ios,
                nativeAnchor,
                ...bounds,
                synchronous,
            },
        };
    }
    const [viewport] = useState(() => {
        const view = new Viewport<T>();
        if (isNative) view.fillsFromEnd = fillsFromEnd;
        const initial = props.initialScrollIndex;
        // Android can still be settling an interior target when the first scroll starts.
        const keepBuffer =
            isNative &&
            ios === false &&
            typeof initial === "object" &&
            initial?.viewPosition &&
            initial.index !== listLength({ data, dataSource }) - 1;
        // Apps that start with a small buffer can widen it themselves without a second delay.
        view.drawLimit = keepBuffer || (props.drawDistance ?? 250) <= 50 ? Infinity : 50;
        // A native host can start at an estimated offset even while its first rows wait for layout.
        const seed = (height ||
            (isNative &&
                (props.initialScrollAtEnd || initial != null) &&
                (estimatedExtent ?? (ios && !horizontal ? windowSize() : undefined)))) as number;
        if (seed > 0) view.update({ ...layout(), height: seed });
        return view;
    });
    if (isNative) viewport.fillsFromEnd = fillsFromEnd;
    const [stream] = useState((): Stream<T> => {
        // Avoid mounting a screenful of variable rows before the host can report its height.
        // The native end offset still applies when the measured window mounts.
        const seeded =
            isNative &&
            seedRows &&
            (!dataSource || estimatedExtent || estimatedItemSize || viewport.frame.rows.every((row) => row.fixed));
        return { frame: height || seeded ? viewport.frame : { generation: 0, rows: [], total: 0 } };
    });
    const [, renderList] = useState<Frame<T>>();
    const publish = useCallback((next: Frame<T>) => {
        // Placing the group matters even when rows are not recycled.
        const origin = isNative ? undefined : stream.place?.(viewport, next);
        activeSlots.current?.assign(next, origin);
        if (next === stream.frame) return;
        stream.frame = next;
        // A native child can commit frames that leave the list's own render unchanged.
        if (stream.notify && !stream.queued && stream.same?.(next)) return stream.notify(next);
        stream.queued = !!stream.notify;
        renderList(next);
    }, []);
    const [controls] = useState(() => {
        const owner = new Controls(viewport, publish);
        if (isNative && (showImmediately || !getFixedItemSize))
            owner.mode = props.experimental_adaptiveRender?.initialMode ?? "normal";
        return owner;
    });
    const edges = offsets(controls.inset);
    // A suspended fill must leave the committed empty viewport and its subscriptions intact.
    const filling = !!(showImmediately && height && listLength({ data, dataSource }) && !viewport.geometry.length);
    let { frame } = stream;
    if (filling) {
        const draft = new Viewport<T>();
        if (isNative) draft.fillsFromEnd = fillsFromEnd;
        draft.drawLimit = viewport.drawLimit;
        frame = draft.update(layout(edges));
    }
    const slots = useMemo(() => {
        if (!props.recycleItems) return;
        const pool = new Slots<T>(viewport);
        pool.assign(frame);
        return pool;
    }, [!!props.recycleItems, !!(showImmediately && listLength({ data, dataSource }))]);
    const activeSlots = useRef(slots);
    useLayoutEffect(() => {
        activeSlots.current = slots;
        if (!filling) slots?.assign(viewport.frame, isNative ? undefined : stream.place?.(viewport, stream.frame));
    }, [slots]);
    useEffect(() => {
        const widen = () => {
            // An empty list keeps the small buffer, so rows that arrive later also paint first.
            if (!height || !viewport.geometry.length || viewport.drawLimit === Infinity) return;
            const distance = max(viewport.distance, scrollLookahead(viewport) / 1.5);
            const next = viewport.drawLimit! + max(1, viewport.height / 2);
            // Both ends grow at once. Fold a final fraction of a row into this commit.
            viewport.drawLimit = (distance - next) * 2 > viewport.geometry.estimate ? next : Infinity;
            publish(viewport.relayout({ suppressFollow: true }));
            timer = setTimeout(widen, 16);
        };
        let timer = setTimeout(widen, initialDelay(props, ios));
        return () => clearTimeout(timer);
    }, [height > 0, !viewport.geometry.length, sourceKey]);
    const sync = () => {
        access.current = data;
        diagnostics?.props(props, controls.props);
        controls.placing = placing;
        controls.props = props;
        controls.host = host;
        if (!props.experimental_adaptiveRender && controls.mode !== "normal")
            controls.events.adaptive("normal", "initial");
    };
    // Let React mount the first rows before a wider buffer requested by onLoad.
    // Other layout changes apply the new buffer in their own commit.
    useEffect(() => {
        if (viewport.inputs && viewport.inputs.drawDistance !== props.drawDistance) box.layout?.();
    }, [props.drawDistance]);
    useLayoutEffect(sync);
    useLayoutEffect(() => {
        box.layout = () => {
            if (box.height > 0)
                publish(
                    viewport.update({
                        ...layout(edges, controls.anchorOffset, controls.props),
                        suppressFollow:
                            box.collapsed ||
                            (controls.suppressFollow && viewport.inputs?.scrollInset !== edges.scrollInset),
                    }),
                );
        };
        box.layout();
        return () => {
            box.layout = undefined;
        };
    }, [
        headerSize,
        footerSize,
        estimate,
        ...Object.values(edges),
        nativeAnchor,
        controls.anchorOffset,
        horizontal,
        sourceKey,
        data,
        dataSource,
        synchronous,
        // A native controller requests rows for the new buffer at once.
        synchronous && props.drawDistance,
        extraData,
        ...layoutKeys.map((key) => props[key]),
    ]);
    useLayoutEffect(() => {
        const pin = props.alwaysRender;
        if (!viewport.inputs || viewport.inputs.alwaysRender === pin) return;
        if (viewport.pinsFit(pin)) viewport.inputs.alwaysRender = pin;
        else box.layout?.();
    }, [props.alwaysRender]);
    useLayoutEffect(() => {
        // Native can mount rows and deliver scroll events before reporting the first host layout.
        return dataSource?.subscribe((edit) => {
            if (viewport.inputs) publish(viewport.mutate(dataSource, edit));
        });
    }, [dataSource]);

    const [hostPosition] = useState(() => ({
        extent: 0,
        offset: isNative ? viewport.scroll : 0,
        restore: false,
        shift: 0,
    }));
    const placement = (shown: Frame<T>) => {
        let expected = hostPosition.offset + (isNative ? viewport.shift - hostPosition.shift : 0);
        // Fixed rows reveal immediately. UIKit can keep the offset from the estimated height,
        // so write the measured end when it differs. While rows still need measurement,
        // let UIKit land first to avoid a queued write undoing a later resize.
        if (
            isNative &&
            seedRows &&
            placing &&
            !shown.rows.every((row) => row.fixed) &&
            !controls.moving &&
            !controls.active &&
            !hostPosition.restore &&
            viewport.atEnd
        )
            expected = viewport.scroll;
        if (isNative && endHeld(viewport) && expected > shown.total - height)
            expected = max(viewport.minOffset, shown.total - height);
        // Another list can move a shared web scroll owner without changing our clamped offset.
        const writes =
            (isNative &&
                hostPosition.restore &&
                !controls.active &&
                viewport.inputs.maintainScrollAtEnd &&
                (viewport.intent ?? viewport.nearEnd())) ||
            (isNative && viewport.inputs.inverted && hostPosition.extent !== shown.total - height) ||
            (controls.moving &&
                (isNative ? viewport.request : viewport.request || controls.host?.current?.getRawScrollOffset)) ||
            abs((viewport.initialOffset ?? viewport.scroll) - expected) >= placementTolerance;
        return { expected, writes };
    };
    // Rows moved by a scroll correction render with the epoch that commit assigns to it.
    const adjustment = (shown: Frame<T>) =>
        controls.adjustments +
        Number(viewport.frame === shown && !!viewport.height && !controls.moving && placement(shown).writes);
    const commit = (shown: Frame<T>) => {
        sync();
        controls.pendingKey?.();
        // Revealing Suspense can replace the frame before layout effects reconnect.
        if (controls.detached) hostPosition.restore = true;
        if (viewport.frame !== shown || !viewport.height || (isNative && seedRows && !height)) return;
        const { expected, writes } = placement(shown);
        const request = viewport.initialOffset ?? viewport.scroll;
        viewport.initialOffset = undefined;
        hostPosition.offset = expected;
        if (isNative) hostPosition.shift = viewport.shift;
        if (writes) {
            if (!controls.moving) controls.adjustments++;
            write(request, controls);
            hostPosition.offset = viewport.scroll;
        }
        if (isNative)
            controls.scrollWithin = (offset) => {
                if (viewport.frame !== shown || !viewport.scrollWithin(offset)) return false;
                write(offset, controls);
                hostPosition.offset = offset;
                controls.commit();
                return true;
            };
        else viewport.beforeShift = undefined;
        hostPosition.restore = false;
        hostPosition.extent = shown.total - height;
        if (diagnostics && !isNative) diagnostics.web(controls.props, viewport);
        controls.commit();
    };
    useLayoutEffect(() => {
        if (stream.ran !== frame) commit(frame);
    }, [frame, write, height, placing]);

    const observe = useCallback((observed: number, nativeSize?: number, timestamp?: number) => {
        if (viewport.generation === 0 || !controls.enabled) return;
        const before = viewport.frame;
        let speed: number | undefined;
        if (!controls.moving && observed !== viewport.scroll) {
            controls.interacted = true;
            speed = controls.scroll(observed - viewport.scroll, timestamp);
        }
        const revision = viewport.geometry.revision;
        const next = viewport.update({ nativeSize, observed, speed: controls.active ? speed : undefined });
        hostPosition.offset = revision !== viewport.geometry.revision ? observed : viewport.scroll;
        if (next === before) controls.commit();
        else publish(next);
    }, []);
    useImperativeHandle(listRef, () => controls.ref, []);
    useLayoutEffect(() => {
        controls.observeScroll = observe;
        return controls.attach();
    }, []);

    // Keep array replacement off the cell props until a renderer actually reads the array.
    const cellData = access.tracked ? data : undefined;
    // Until the layout effect places these props, the previous rows stay with the renderer that made them.
    const outdated = filling
        ? undefined
        : () =>
              !!viewport.inputs &&
              (data !== viewport.inputs.data ||
                  dataSource !== viewport.inputs.dataSource ||
                  sourceKey !== viewport.inputs.dataKey ||
                  props.dataVersion !== viewport.inputs.dataVersion);
    const owner = useMemo(
        () => ({ controls, size: { height: horizontal ? cross : height, width: horizontal ? height : cross } }),
        [height, cross, horizontal],
    );
    const cell = useCallback(
        ({ index, item, type, version, last }: Row<T>, identity: string, renderSeparator?: RenderSeparator<T>) =>
            createElement(Cell<T>, {
                controls,
                data: cellData,
                identity,
                index,
                item,
                last,
                renderItem: renderNext,
                separator: renderSeparator,
                size: owner.size,
                type,
                version,
            }),
        [cellData, owner, renderNext],
    );
    useImperativeHandle(props.refScrollView, () => host.current, [host]);
    const count = listLength({ data, dataSource });
    return {
        adjustment,
        cell,
        commit,
        controls,
        count,
        frame,
        hostPosition,
        observe,
        outdated,
        // Without rows, the header, empty component and footer flow one after another.
        placeholder: !count && component(props.ListEmptyComponent),
        provide: (children: React.ReactNode) => createElement(Context.Provider, { value: owner }, children),
        publish,
        // Zero is a measured edge. An estimate cannot authorize the opening reveal.
        ready:
            !!(height && frame.generation) &&
            measuredHeader === viewport.inputs?.header &&
            measuredFooter === viewport.inputs?.footer,
        resize,
        setFooter,
        setHeader,
        setSeparator,
        slots,
        stream,
        viewport,
    };
}
