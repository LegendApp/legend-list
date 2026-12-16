import * as React from "react";

import type { DataSource } from "@/data-source";
import type { LegendListPropsBase, LegendListRef } from "@/types.base";
import { Controls } from "./Controls";
import { Context } from "./hooks";
import { type Row, Viewport } from "./Viewport";

type Common<T> = Omit<
    LegendListPropsBase<T, object>,
    "data" | "renderItem" | "children" | "dataSource" | "synchronous" | "onScroll"
> & {
    horizontal?: boolean;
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
    width: number;
    height: number;
    generation: number;
    version?: number;
    renderItem: (info: Pick<Row<T>, "item" | "index" | "type">) => React.ReactNode;
};
export const Cell = React.memo(function RenderItem<T>(props: CellProps<T>) {
    const { item, index, type, renderItem } = props;
    return React.createElement(Context.Provider, { value: props }, renderItem({ index, item, type }));
}) as <T>(props: CellProps<T>) => React.ReactElement;

export function component(value: ListProps<unknown>["ListHeaderComponent"]) {
    return !value || React.isValidElement(value) ? value : React.createElement(value);
}

export function useViewport<T>(
    props: ListProps<T>,
    listRef: React.ForwardedRef<Handle>,
    write: (offset: number) => void,
    synchronous = false,
    host?: React.RefObject<unknown>,
    paddingStart = 0,
    paddingEnd = 0,
) {
    const { dataSource, extraData, horizontal } = props;
    const [height, resize] = React.useState(
        props.showImmediately ? (props.estimatedListSize?.[horizontal ? "width" : "height"] ?? 0) : 0,
    );
    const [cross, setCross] = React.useState(0);
    const [header, setHeader] = React.useState<number>();
    const [footer, setFooter] = React.useState(0);
    const [separator, setSeparator] = React.useState(0);
    const hostOffset = React.useRef(0);
    const data = React.useMemo(
        () => props.data ?? (dataSource ? undefined : (React.Children.toArray(props.children) as T[])),
        [props.data, dataSource, props.children],
    );
    const renderItem = React.useMemo(() => {
        if (props.dataSource) {
            const render = props.renderItem;
            return (row: Pick<Row<T>, "item" | "index" | "type">) =>
                render({ ...row, dataSource: props.dataSource, extraData, type: row.type });
        }
        const render = props.renderItem;
        if (!render) return ({ item }: Pick<Row<T>, "item">) => item as React.ReactNode;
        return ({ item, index, type }: Pick<Row<T>, "item" | "index" | "type">) =>
            render({ data: data!, extraData, index, item: item!, type });
    }, [props.renderItem, data, dataSource, extraData]);
    const [viewport] = React.useState(() => new Viewport<T>());
    const [frame, publish] = React.useState(viewport.frame);
    const [controls] = React.useState(() => new Controls(viewport, publish));
    const inset = controls.inset ?? props.contentInset;
    const insetStart = paddingStart + (inset?.[horizontal ? "left" : "top"] ?? 0);
    const insetEnd =
        paddingEnd + (inset?.[horizontal ? "right" : "bottom"] ?? 0) + (props.contentInsetEndAdjustment ?? 0);
    const headerSize = props.ListHeaderComponent ? (header ?? props.estimatedHeaderSize ?? 0) : 0;
    const footerSize = props.ListFooterComponent ? footer : 0;
    const estimate = (props.estimatedItemSize ?? 100) + (props.ItemSeparatorComponent ? separator : 0);
    React.useLayoutEffect(() => {
        controls.props = props;
        controls.host = host;
    });
    React.useLayoutEffect(() => {
        if (height > 0)
            publish(
                viewport.update({
                    height,
                    inputs: {
                        ...props,
                        anchorOffset: controls.anchorOffset,
                        cross,
                        data,
                        estimatedItemSize: estimate,
                        estimateFromRows: !props.estimatedItemSize && !props.getFixedItemSize,
                        footer: footerSize,
                        header: headerSize,
                        insetEnd,
                        insetStart,
                        synchronous,
                    },
                }),
            );
    }, [
        height,
        cross,
        headerSize,
        footerSize,
        insetStart,
        insetEnd,
        estimate,
        controls.anchorOffset,
        horizontal,
        props.rtl,
        props.columnWrapperStyle,
        props.dataKey,
        props.alwaysRender,
        props.stickyHeaderIndices,
        props.stickyHeaderConfig,
        props.alignItemsAtEnd,
        props.anchoredEndSpace,
        props.maintainScrollAtEndThreshold,
        viewport,
        data,
        dataSource,
        props.dataVersion,
        props.drawDistance,
        synchronous,
        props.getFixedItemSize,
        props.estimatedItemSize,
        props.experimental_hideItemsUntilMeasured,
        extraData,
        props.itemsAreEqual,
        props.onItemSizeChanged,
        props.getItemType,
        props.initialScrollAtEnd,
        props.initialScrollIndex,
        props.initialScrollOffset,
        props.keyExtractor,
        props.maintainScrollAtEnd,
        props.maintainVisibleContentPosition,
        props.numColumns,
        props.overrideItemLayout,
    ]);
    React.useLayoutEffect(() => {
        if (!dataSource || !height) return;
        return dataSource.subscribe((edit) => publish(viewport.mutate(dataSource, edit)));
    }, [dataSource, viewport, height > 0]);

    React.useLayoutEffect(() => {
        if (viewport.frame !== frame || !viewport.height) return;
        if (controls.moving || Math.abs(viewport.scroll - hostOffset.current) >= 0.001) {
            if (!controls.moving) controls.adjustments++;
            hostOffset.current = viewport.scroll;
            write(viewport.scroll);
        }
        controls.commit();
    }, [frame, viewport, write, controls]);

    const observe = React.useCallback(
        (observed: number) => {
            if (viewport.generation === 0 || !controls.enabled) return;
            const before = viewport.frame;
            const next = viewport.update({ observed });
            hostOffset.current = viewport.scroll;
            if (next === before) controls.commit();
            else publish(next);
        },
        [viewport, controls],
    );
    React.useImperativeHandle(listRef, () => controls.ref, [controls]);
    React.useLayoutEffect(() => controls.events.dispose, [controls]);

    function cell(row: Row<T>) {
        return React.createElement(Cell<T>, {
            controls,
            generation: frame.generation,
            height: horizontal ? cross : height,
            identity: row.key,
            index: row.index,
            item: row.item,
            last: viewport.last(row.index),
            renderItem,
            type: row.type,
            version: row.version,
            width: horizontal ? height : cross,
        });
    }
    React.useLayoutEffect(() => {
        const ref = props.refScrollView;
        if (typeof ref === "function") ref(host?.current);
        else if (ref) ref.current = host?.current;
        return () => {
            if (typeof ref === "function") ref(null);
            else if (ref) ref.current = null;
        };
    }, [host, props.refScrollView]);
    return {
        cell,
        controls,
        footerSize,
        frame,
        insetEnd,
        insetStart,
        observe,
        publish,
        renderItem,
        resize,
        setCross,
        setFooter,
        setHeader,
        setSeparator,
        viewport,
    };
}
