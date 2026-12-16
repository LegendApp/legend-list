import * as React from "react";

import { observeDataSource } from "@/core/DataSourceObserver";
import { DataSourceAdapter } from "@/core/IndexedData";
import type { LegendListDataSource } from "@/types.base";
import { type IndexTarget, type ListInputs, type Row, type Target, Viewport } from "./Viewport";

export type ListProps<T> = Omit<ListInputs<T>, "synchronous"> & { recycleItems?: boolean; extraData?: unknown } & (
        | {
              data: readonly T[];
              dataSource?: never;
              renderItem: (info: { index: number; item: T; extraData: unknown }) => React.ReactNode;
          }
        | {
              data?: never;
              dataSource: LegendListDataSource<T>;
              renderItem: (info: {
                  index: number;
                  item: T | undefined;
                  extraData: unknown;
                  dataSource: LegendListDataSource<T>;
              }) => React.ReactNode;
          }
    );

export interface Handle {
    getState(): { contentLength: number; positionAtIndex(index: number): number; scroll: number };
    scrollToEnd(options?: { animated: false; viewOffset?: number }): Promise<void>;
    scrollToIndex(options: IndexTarget & { animated: false }): Promise<void>;
    scrollToOffset(options: { offset: number; animated: false }): Promise<void>;
}

type CellProps<T> = Pick<Row<T>, "item" | "index"> & {
    generation: number;
    renderItem: (info: Pick<Row<T>, "item" | "index">) => React.ReactNode;
};

export const Cell = React.memo(function RenderItem<T>({ item, index, renderItem }: CellProps<T>) {
    return renderItem({ index, item });
}) as <T>(props: CellProps<T>) => React.ReactElement;

export function useViewport<T>(
    props: ListProps<T>,
    ref: React.ForwardedRef<Handle>,
    write: (offset: number) => void,
    synchronous = false,
) {
    const [height, resize] = React.useState(0);
    const hostOffset = React.useRef(0);
    const { dataSource, extraData } = props;
    const renderItem = React.useMemo(() => {
        if (dataSource) {
            const render = props.renderItem;
            return ({ index, item }: Pick<Row<T>, "index" | "item">) => render({ dataSource, extraData, index, item });
        }
        const render = props.renderItem;
        return ({ index, item }: Pick<Row<T>, "index" | "item">) => render({ extraData, index, item: item! });
    }, [props.renderItem, dataSource, extraData]);
    const [viewport] = React.useState(() => new Viewport<T>());
    const [frame, publish] = React.useState(viewport.frame);
    const requests = React.useRef<Array<() => void>>([]);

    React.useLayoutEffect(() => {
        if (height > 0) publish(viewport.update({ height, inputs: { ...props, synchronous } }));
    }, [
        height,
        viewport,
        props.data,
        dataSource,
        props.dataVersion,
        props.drawDistance,
        synchronous,
        props.estimatedItemSize,
        props.getFixedItemSize,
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
        return observeDataSource(
            new DataSourceAdapter(dataSource),
            (batch, reason) => publish(viewport.mutate(dataSource, reason ? [{ type: "reset" }] : batch.operations)),
            dataSource.getLength(),
            dataSource.getRevision(),
        );
    }, [dataSource, viewport, height > 0]);

    React.useLayoutEffect(() => {
        if (viewport.frame !== frame) return;
        // Even a no-op scrollTo cancels native momentum. Ignore subpixel arithmetic noise.
        if (Math.abs(viewport.scroll - hostOffset.current) >= 0.001) {
            hostOffset.current = viewport.scroll;
            write(viewport.scroll);
        }
        for (const resolve of requests.current.splice(0)) resolve();
    }, [frame, viewport, write]);

    const observe = React.useCallback(
        (observed: number) => {
            if (viewport.generation === 0) return;
            const next = viewport.update({ observed });
            hostOffset.current = viewport.scroll;
            publish(next);
        },
        [viewport],
    );

    React.useImperativeHandle(ref, () => {
        function jump(target: Target) {
            return new Promise<void>((resolve) => {
                requests.current.push(resolve);
                publish(viewport.update({ target }));
            });
        }
        return {
            getState: () => ({
                contentLength: viewport.frame.total,
                positionAtIndex: viewport.positionAtIndex,
                scroll: viewport.scroll,
            }),
            scrollToEnd: (options) => jump({ end: true, viewOffset: options?.viewOffset }),
            scrollToIndex: (target) => jump(target),
            scrollToOffset: ({ offset }) => jump({ offset }),
        };
    }, [viewport]);

    React.useLayoutEffect(
        () => () => {
            for (const resolve of requests.current.splice(0)) resolve();
        },
        [],
    );

    return { frame, observe, publish, renderItem, resize, viewport };
}
