import * as React from "react";

import { type ListInputs, type Row, type Target, Viewport } from "./Viewport";

export interface ListProps<T> extends ListInputs<T> {
    recycleItems?: boolean;
    renderItem: (info: { item: T; index: number }) => React.ReactNode;
}

export interface Handle {
    getState(): { contentLength: number; positionAtIndex(index: number): number; scroll: number };
    scrollToEnd(options?: { animated: false }): Promise<void>;
    scrollToIndex(options: { index: number; animated: false }): Promise<void>;
    scrollToOffset(options: { offset: number; animated: false }): Promise<void>;
}

type CellProps<T> = Pick<Row<T>, "item" | "index"> & Pick<ListProps<T>, "renderItem">;

export const Cell = React.memo(function RenderItem<T>({ item, index, renderItem }: CellProps<T>) {
    return renderItem({ index, item });
}) as <T>(props: CellProps<T>) => React.ReactElement;

export function useViewport<T>(props: ListProps<T>, ref: React.ForwardedRef<Handle>, write: (offset: number) => void) {
    const [height, resize] = React.useState(0);
    const hostOffset = React.useRef(0);
    const {
        data,
        dataVersion,
        drawDistance,
        estimatedItemSize,
        initialScrollIndex,
        keyExtractor,
        maintainScrollAtEnd,
        maintainVisibleContentPosition,
        numColumns,
        overrideItemLayout,
    } = props;
    const [viewport] = React.useState(() => new Viewport<T>());
    const [frame, publish] = React.useState(viewport.frame);
    const requests = React.useRef<Array<() => void>>([]);

    React.useLayoutEffect(() => {
        const inputs = {
            data,
            dataVersion,
            drawDistance,
            estimatedItemSize,
            initialScrollIndex,
            keyExtractor,
            maintainScrollAtEnd,
            maintainVisibleContentPosition,
            numColumns,
            overrideItemLayout,
        };
        if (height > 0) publish(viewport.update({ height, inputs }));
    }, [
        height,
        viewport,
        data,
        dataVersion,
        drawDistance,
        estimatedItemSize,
        initialScrollIndex,
        keyExtractor,
        maintainScrollAtEnd,
        maintainVisibleContentPosition,
        numColumns,
        overrideItemLayout,
    ]);

    React.useLayoutEffect(() => {
        if (viewport.frame !== frame) return;
        if (viewport.scroll !== hostOffset.current) {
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
            scrollToEnd: () => jump({ end: true }),
            scrollToIndex: ({ index }) => jump({ index }),
            scrollToOffset: ({ offset }) => jump({ offset }),
        };
    }, [viewport]);

    React.useLayoutEffect(
        () => () => {
            for (const resolve of requests.current.splice(0)) resolve();
        },
        [],
    );

    return { frame, observe, publish, resize, viewport };
}
