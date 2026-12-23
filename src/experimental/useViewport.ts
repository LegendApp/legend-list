import * as React from "react";

import type { DataSource } from "@/data-source";
import type { LegendListPropsBase, LegendListRef } from "@/types.base";
import { Controls } from "./Controls";
import { Context, useRow } from "./hooks";
import { isNative } from "./host";
import { Slots, type Stream } from "./slots";
import { type Frame, type ListInputs, type Row, Viewport } from "./Viewport";
import { diagnostics } from "./validation";
import { endHeld, initialDelay, scrollLookahead } from "./window";

export const placementTolerance = 0.001;

type Common<T> = Omit<
    LegendListPropsBase<T, object>,
    "data" | "renderItem" | "children" | "dataSource" | "synchronous" | "onScroll"
> & {
    horizontal?: boolean;
    positionComponentInternal?: unknown;
    hasItemLayoutAnimationInternal?: boolean;
    anchoredEndSpaceOwnerInternal?: "list" | "scroll";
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
    dataKey?: React.Key;
    dataVersion?: React.Key;
    version?: number;
    renderItem: (row: RowRead<T>, item: T | undefined, type?: string) => React.ReactNode;
};
// Rendered by the cell so a stable renderer leaves the row and its hook users untouched.
export type RenderSeparator<T> = (item: T, index: number) => React.ReactNode;
type RowRead<T> = { index: number; data?: readonly T[]; indexRead?: boolean; dataRead?: boolean; live?: boolean };

export const Cell = React.memo(function RenderItem<T>(props: CellProps<T>) {
    const { item, index, type, renderItem } = props;
    const data = props.data ?? props.controls.view.inputs?.data;
    const committed = React.useRef<{ props: CellProps<T>; read: RowRead<T>; content: React.ReactNode } | null>(null);
    let result = committed.current;
    const prior = result?.props;
    if (
        !result ||
        !prior ||
        prior.renderItem !== renderItem ||
        prior.identity !== props.identity ||
        !Object.is(prior.item, item) ||
        prior.type !== type ||
        prior.version !== props.version ||
        prior.dataKey !== props.dataKey ||
        prior.dataVersion !== props.dataVersion ||
        (result.read.indexRead && result.read.index !== index) ||
        (result.read.dataRead && result.read.data !== data)
    ) {
        const read = { data, index };
        result = { content: renderItem(read, item, type), props, read };
    }
    // Capturing unread data in the effect keeps the entire previous array on recycled cells.
    const observedData = result.read.dataRead ? data : undefined;
    // Event handlers can read a moved row later. Don't expose a speculative render.
    React.useLayoutEffect(() => {
        result.read.index = index;
        result.read.live = true;
        result.read.data = observedData;
        committed.current = { ...result, props };
    });
    return props.separator
        ? React.createElement(Context.Provider, { value: props }, result.content, props.separator(item!, index))
        : React.createElement(Context.Provider, { value: props }, result.content);
}) as <T>(props: CellProps<T>) => React.ReactElement;

// Layout always sees every native event. Only the consumer's callback is throttled.
export function useScrollCallback<E>(send: ((event: E) => void) | undefined, interval = 0) {
    const enabled = !!send && interval > 0;
    const [state] = React.useState(() => ({
        last: -Infinity,
        timer: undefined as ReturnType<typeof setTimeout> | undefined,
    }));
    React.useLayoutEffect(
        () => () => {
            clearTimeout(state.timer);
            state.last = -Infinity;
        },
        [state, enabled, interval],
    );
    return React.useMemo(() => {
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
    }, [state, enabled, interval, send]);
}

// Keep host render callbacks in their own component so they can use hooks.
export function CustomScroll<P>({ render, options }: { render: (props: P) => React.ReactElement | null; options: P }) {
    return render(options);
}

type Padding = Partial<Record<"padding" | "paddingLeft" | "paddingRight" | "paddingTop" | "paddingBottom", unknown>>;

export function contentPadding(
    style: Padding | null | undefined,
    horizontal?: boolean,
    rtl?: boolean,
    horizontalPadding?: unknown,
    verticalPadding?: unknown,
) {
    const x = horizontalPadding ?? style?.padding;
    const y = verticalPadding ?? style?.padding;
    const left = Number(style?.paddingLeft ?? x) || 0;
    const right = Number(style?.paddingRight ?? x) || 0;
    const top = Number(style?.paddingTop ?? y) || 0;
    const bottom = Number(style?.paddingBottom ?? y) || 0;
    return horizontal
        ? { after: rtl ? left : right, before: rtl ? right : left, padding: top + bottom }
        : { after: bottom, before: top, padding: left + right };
}

// These props invalidate layout and must never be forwarded to the scroll host.
const layoutKeys = [
    "alignItemsAtEnd",
    "anchoredEndSpace",
    "columnWrapperStyle",
    "dataVersion",
    "drawDistance",
    "estimatedItemSize",
    "experimental_hideItemsUntilMeasured",
    "getFixedItemSize",
    "getItemType",
    "hasItemLayoutAnimationInternal",
    "initialScrollAtEnd",
    "initialScrollIndex",
    "initialScrollOffset",
    "itemsAreEqual",
    "keyExtractor",
    "maintainScrollAtEnd",
    "maintainScrollAtEndThreshold",
    "maintainVisibleContentPosition",
    "numColumns",
    "onItemSizeChanged",
    "overrideItemLayout",
    "positionComponentInternal",
    "recycleItems",
    "rtl",
    "stickyHeaderConfig",
    "stickyHeaderIndices",
    "viewabilityConfig",
    "viewabilityConfigCallbackPairs",
] as const satisfies readonly (keyof ListProps<unknown>)[];
const listKeys = new Set<string>([
    ...layoutKeys,
    ...(
        "data dataSource dataKey children renderItem extraData alwaysRender synchronous estimatedListSize " +
        "ItemSeparatorComponent ListEmptyComponent ListFooterComponent ListFooterComponentStyle ListHeaderComponent " +
        "ListHeaderComponentStyle estimatedHeaderSize contentInsetEndAdjustment onEndReached onEndReachedThreshold " +
        "onLoad onReady onMetricsChange onFirstVisibleItemChanged experimental_adaptiveRender onRefresh onUserScroll " +
        "onStartReached onStartReachedThreshold onStickyHeaderChange onViewableItemsChanged progressViewOffset " +
        "showImmediately refScrollView refreshing renderScrollComponent snapToIndices useWindowScroll contentInset " +
        "contentContainerStyle contentContainerClassName scrollElement horizontal onLayout onScroll"
    ).split(" "),
]);
export function hostProps<P extends object>(props: P) {
    const result: Record<string, unknown> = {};
    for (const key in props) if (!listKeys.has(key) && !key.endsWith("Internal")) result[key] = props[key];
    return result;
}

export function component(value: ListProps<unknown>["ListHeaderComponent"]) {
    return !value || React.isValidElement(value) ? value : React.createElement(value);
}

export function useViewport<T>(
    props: ListProps<T>,
    listRef: React.ForwardedRef<Handle>,
    write: (offset: number, controls: Controls<T>) => void,
    synchronous: boolean | "macos" = false,
    host?: React.RefObject<unknown>,
    paddingStart = 0,
    paddingEnd = 0,
    windowSize?: () => number,
    {
        minSize,
        seedRows = false,
        placing = false,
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
    const [box] = React.useState(() => ({
        collapsed: false,
        cross: 0,
        height: showImmediately ? (estimatedExtent ?? windowSize?.() ?? 0) : 0,
        layout: undefined as (() => void) | undefined,
    }));
    const { height, cross } = box;
    const resize = React.useCallback(
        (value: number, span = box.cross) => {
            // Keep tracking content while the keyboard temporarily collapses the host.
            if (value === 0) diagnostics?.empty(!!horizontal);
            box.collapsed = value <= 0;
            const extent = value > 0 ? value : box.height;
            if (extent === box.height && span === box.cross) return;
            box.height = extent;
            box.cross = span;
            box.layout?.();
        },
        [box, horizontal],
    );
    const [header, setHeader] = React.useState<number>();
    const [footer, setFooter] = React.useState<number>();
    const [separator, setSeparator] = React.useState(0);

    const data = React.useMemo(
        () => items ?? (dataSource ? undefined : (React.Children.toArray(listChildren) as T[])),
        [items, dataSource, listChildren],
    );
    const [access] = React.useState(() => ({ current: data, tracked: false }));
    const renderNext = React.useCallback(
        (read: RowRead<T>, item: T | undefined, type?: string) => {
            const index = () => {
                read.indexRead = true;
                return read.index;
            };
            if (dataSource) {
                return render({
                    dataSource,
                    extraData,
                    get index() {
                        return index();
                    },
                    item,
                    type,
                });
            }
            if (!render) return item as React.ReactNode;
            return render({
                get data() {
                    read.dataRead = access.tracked = true;
                    return (read.live ? access.current : read.data)!;
                },
                extraData,
                get index() {
                    return index();
                },
                item: item!,
                type,
            });
        },
        [render, dataSource, extraData, access],
    );
    const committedRender = React.useRef(renderNext);
    // An absolute overlay can span the entire content. Counting it as content would grow the list on every layout.
    const measuredHeader = props.ListHeaderComponent && !headerOverlay ? header : 0;
    const measuredFooter = props.ListFooterComponent && !footerOverlay ? footer : 0;
    const headerSize = measuredHeader ?? props.estimatedHeaderSize ?? 0;
    const footerSize = measuredFooter ?? 0;
    const estimate = (estimatedItemSize ?? 100) + (props.ItemSeparatorComponent ? separator : 0);
    function offsets(report?: Partial<import("@/types.base").Insets> | null) {
        const end = horizontal ? (inverted ? "left" : "right") : "bottom";
        const native = isNative && ios ? props.contentInset : undefined;
        const inset = (report?.[end] ?? native?.[end] ?? 0) + Math.max(0, props.contentInsetEndAdjustment ?? 0);
        const owned = props.anchoredEndSpaceOwnerInternal === "scroll";
        return {
            insetEnd: paddingEnd,
            insetStart: paddingStart,
            insetTop: isNative && ios && !horizontal ? Math.max(0, report?.top ?? native?.top ?? 0) : 0,
            inverted,
            minimum: typeof minSize === "number" && Number.isFinite(minSize) ? minSize : 0,
            outside: isNative && !owned && !inverted ? inset : 0,
            scrollInset: !isNative || owned || inverted ? inset : 0,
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
    const [viewport] = React.useState(() => {
        const view = new Viewport<T>();
        const initial = props.initialScrollIndex;
        // Android can still be settling an interior target when the first scroll starts.
        const keepBuffer =
            isNative &&
            ios === false &&
            typeof initial === "object" &&
            initial?.viewPosition &&
            initial.index !== (dataSource?.getLength() ?? data?.length ?? 0) - 1;
        // Apps that start with a small buffer can widen it themselves without a second delay.
        view.drawLimit = keepBuffer || (props.drawDistance ?? 250) <= 50 ? Infinity : 50;
        // A native host can start at an estimated offset even while its first rows wait for layout.
        const seed =
            height ||
            (isNative &&
                (props.initialScrollAtEnd || initial != null) &&
                (estimatedExtent ?? (ios && !horizontal ? windowSize?.() : undefined)));
        if (seed && seed > 0) view.update({ ...layout(), height: seed });
        return view;
    });
    const [stream] = React.useState((): Stream<T> => {
        // Avoid mounting a screenful of variable rows before the host can report its height.
        // The native end offset still applies when the measured window mounts.
        const seeded =
            isNative &&
            seedRows &&
            (!dataSource || estimatedExtent || estimatedItemSize || viewport.frame.rows.every((row) => row.fixed));
        return { frame: height || seeded ? viewport.frame : { generation: 0, rows: [], total: 0 } };
    });
    const [, renderList] = React.useState<Frame<T>>();
    // A suspended fill must leave the committed empty viewport and its subscriptions intact.
    const filling = !!(showImmediately && height && data?.length && !viewport.geometry.length);
    let { frame } = stream;
    if (filling) {
        const draft = new Viewport<T>();
        draft.drawLimit = viewport.drawLimit;
        frame = draft.update(layout());
    }
    const slots = React.useMemo(() => {
        if (!props.recycleItems) return;
        const pool = new Slots<T>(viewport);
        pool.assign(frame);
        return pool;
    }, [!!props.recycleItems, !!(showImmediately && data?.length)]);
    const activeSlots = React.useRef(slots);
    React.useLayoutEffect(() => {
        activeSlots.current = slots;
        if (!filling) slots?.assign(viewport.frame, stream.place?.(viewport, stream.frame));
    }, [slots, viewport]);
    const publish = React.useCallback((next: Frame<T>) => {
        const origin = stream.place?.(viewport, next);
        activeSlots.current?.assign(next, origin);
        if (next === stream.frame) return;
        stream.frame = next;
        // A native child can commit frames that leave the list's own render unchanged.
        if (stream.notify && !stream.queued && stream.same?.(next)) return stream.notify(next);
        stream.queued = !!stream.notify;
        renderList(next);
    }, []);
    const [controls] = React.useState(() => {
        const owner = new Controls(viewport, publish);
        if (isNative && (showImmediately || !getFixedItemSize))
            owner.mode = props.experimental_adaptiveRender?.initialMode ?? "normal";
        return owner;
    });
    React.useEffect(() => {
        if (!height || viewport.drawLimit === Infinity) return;
        const widen = () => {
            if (viewport.drawLimit === Infinity) return;
            const distance = Math.max(viewport.inputs.drawDistance ?? 250, scrollLookahead(viewport) / 1.5);
            const next = viewport.drawLimit! + Math.max(1, viewport.height / 2);
            // Both ends grow at once. Fold a final fraction of a row into this commit.
            viewport.drawLimit = (distance - next) * 2 > viewport.geometry.estimate ? next : Infinity;
            if (distance > 50)
                publish(viewport.update({ height: viewport.height, inputs: viewport.inputs, suppressFollow: true }));
            if (viewport.drawLimit !== Infinity) timer = setTimeout(widen, 16);
        };
        let timer = setTimeout(widen, initialDelay(props, ios));
        return () => clearTimeout(timer);
    }, [viewport, height > 0, sourceKey]);
    const edges = offsets(controls.inset);
    const sync = () => {
        access.current = data;
        committedRender.current = renderNext;
        diagnostics?.props(props, controls.props);
        controls.placing = placing;
        controls.props = props;
        controls.host = host;
        if (!props.experimental_adaptiveRender && controls.mode !== "normal")
            controls.events.adaptive("normal", "initial");
    };
    React.useLayoutEffect(sync);
    React.useLayoutEffect(() => {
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
        box,
        headerSize,
        footerSize,
        estimate,
        ...Object.values(edges),
        nativeAnchor,
        controls.anchorOffset,
        horizontal,
        sourceKey,
        viewport,
        data,
        dataSource,
        synchronous,
        extraData,
        ...layoutKeys.map((key) => props[key]),
    ]);
    React.useLayoutEffect(() => {
        const pin = props.alwaysRender;
        if (!viewport.inputs || viewport.inputs.alwaysRender === pin) return;
        if (viewport.pinsFit(pin)) viewport.inputs.alwaysRender = pin;
        else box.layout?.();
    }, [box, viewport, props.alwaysRender]);
    React.useLayoutEffect(() => {
        if (!dataSource || !height) return;
        return dataSource.subscribe((edit) => publish(viewport.mutate(dataSource, edit)));
    }, [dataSource, viewport, height > 0]);

    const hostPosition = React.useRef({
        extent: 0,
        offset: isNative ? viewport.scroll : 0,
        restore: false,
        shift: 0,
    }).current;
    const placement = (shown: Frame<T>) => {
        let expected = hostPosition.offset + viewport.shift - hostPosition.shift;
        // Fixed rows reveal immediately. UIKit can keep the offset from the estimated height,
        // so write the measured end when it differs. While rows still need measurement,
        // let UIKit land first to avoid a queued write undoing a later resize.
        if (
            isNative &&
            seedRows &&
            !shown.rows.every((row) => row.fixed) &&
            placing &&
            !controls.moving &&
            !controls.active &&
            !hostPosition.restore &&
            Math.abs(viewport.scroll - viewport.endOffset) < 1
        )
            expected = viewport.scroll;
        if (isNative && endHeld(viewport) && expected > shown.total - height)
            expected = Math.max(viewport.minOffset, shown.total - height);
        // Another list can move a shared web scroll owner without changing our clamped offset.
        const writes =
            (isNative &&
                hostPosition.restore &&
                !controls.active &&
                viewport.inputs.maintainScrollAtEnd &&
                (viewport.intent ?? viewport.nearEnd())) ||
            (isNative && viewport.inputs.inverted && hostPosition.extent !== shown.total - height) ||
            (controls.moving && (viewport.request || controls.host?.current?.getRawScrollOffset)) ||
            Math.abs((viewport.initialOffset ?? viewport.scroll) - expected) >= placementTolerance;
        return { expected, writes };
    };
    // Rows moved by a scroll correction render with the epoch that commit assigns to it.
    const adjustment = (shown: Frame<T>) =>
        controls.adjustments +
        Number(viewport.frame === shown && !!viewport.height && !controls.moving && placement(shown).writes);
    const commit = (shown: Frame<T>) => {
        controls.pendingKey?.();
        // Revealing Suspense can replace the frame before layout effects reconnect.
        if (controls.detached) hostPosition.restore = true;
        if (viewport.frame !== shown || !viewport.height || (isNative && seedRows && !height)) return;
        const { expected, writes } = placement(shown);
        const request = viewport.initialOffset ?? viewport.scroll;
        viewport.initialOffset = undefined;
        hostPosition.offset = expected;
        hostPosition.shift = viewport.shift;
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
        if (!isNative) viewport.beforePrepend = undefined;
        hostPosition.restore = false;
        hostPosition.extent = shown.total - height;
        if (!isNative) diagnostics?.web(controls.props, viewport);
        controls.commit();
    };
    React.useLayoutEffect(() => {
        if (stream.ran !== frame) commit(frame);
    }, [frame, viewport, write, controls, height, placing]);

    const observe = React.useCallback(
        (observed: number, nativeSize?: number, timestamp?: number) => {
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
        },
        [viewport, controls],
    );
    React.useImperativeHandle(listRef, () => controls.ref, [controls]);
    React.useLayoutEffect(() => {
        controls.onPhysicalScroll = observe;
        return controls.attach();
    }, [controls, observe]);

    // Keep array replacement off the cell props until a renderer actually reads the array.
    const cellData = filling ? data : access.tracked ? viewport.inputs?.data : undefined;
    const { dataKey, dataVersion } = filling ? props : (viewport.inputs ?? {});
    // The first render of a replacement still has the previous rows. Pair them with their renderer.
    const renderItem = filling
        ? renderNext
        : data !== viewport.inputs?.data ||
            dataSource !== viewport.inputs?.dataSource ||
            sourceKey !== dataKey ||
            props.dataVersion !== dataVersion
          ? committedRender.current
          : renderNext;
    const owner = React.useMemo(
        () => ({ controls, size: { height: horizontal ? cross : height, width: horizontal ? height : cross } }),
        [controls, height, cross, horizontal],
    );
    const cell = React.useCallback(
        (
            row: Pick<Row<T>, "index" | "item" | "type" | "version" | "last">,
            identity: string,
            renderSeparator?: RenderSeparator<T>,
        ) => {
            return React.createElement(Cell<T>, {
                controls,
                data: cellData,
                dataKey,
                dataVersion,
                identity,
                index: row.index,
                item: row.item,
                last: row.last,
                renderItem,
                separator: renderSeparator,
                size: owner.size,
                type: row.type,
                version: row.version,
            });
        },
        [cellData, dataKey, dataVersion, controls, owner, renderItem],
    );
    React.useImperativeHandle(props.refScrollView, () => host?.current, [host]);
    return {
        adjustment,
        cell,
        commit,
        controls,
        footerSize,
        frame,
        hostPosition,
        observe,
        provide: (children: React.ReactNode) => React.createElement(Context.Provider, { value: owner }, children),
        publish,
        // Zero is a measured edge. An estimate cannot authorize the opening reveal.
        ready:
            height > 0 &&
            !!frame.generation &&
            measuredHeader === viewport.inputs?.header &&
            measuredFooter === viewport.inputs?.footer,
        resize,
        setFooter,
        setHeader,
        setSeparator,
        slots,
        stream,
        sync,
        viewport,
    };
}
