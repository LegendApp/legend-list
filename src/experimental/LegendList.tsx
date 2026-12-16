import * as React from "react";

import { type ListInputs, type Row, type Target, Viewport } from "./Viewport";

interface Props<T> extends ListInputs<T> {
    recycleItems?: boolean;
    renderItem: (info: { item: T; index: number }) => React.ReactNode;
    style: React.CSSProperties;
}

interface Handle {
    getState(): { contentLength: number; positionAtIndex(index: number): number; scroll: number };
    scrollToEnd(options?: { animated: false }): Promise<void>;
    scrollToIndex(options: { index: number; animated: false }): Promise<void>;
    scrollToOffset(options: { offset: number; animated: false }): Promise<void>;
}

type CellProps<T> = Pick<Row<T>, "item" | "index"> & Pick<Props<T>, "renderItem">;

const Cell = React.memo(function RenderItem<T>({ item, index, renderItem }: CellProps<T>) {
    return renderItem({ index, item });
}) as <T>(props: CellProps<T>) => React.ReactElement;

function List<T>(props: Props<T>, ref: React.ForwardedRef<Handle>) {
    const {
        data,
        dataVersion,
        drawDistance,
        estimatedItemSize,
        initialScrollIndex,
        keyExtractor,
        maintainScrollAtEnd,
        maintainVisibleContentPosition,
    } = props;
    const host = React.useRef<HTMLDivElement>(null);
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
        };
        const node = host.current!;
        let height = -1;
        function resize() {
            if (height === node.clientHeight) return;
            height = node.clientHeight;
            publish(viewport.update({ height, inputs }));
        }
        resize();
        const observer = new ResizeObserver(resize);
        observer.observe(node);
        return () => observer.disconnect();
    }, [
        viewport,
        data,
        dataVersion,
        drawDistance,
        estimatedItemSize,
        initialScrollIndex,
        keyExtractor,
        maintainScrollAtEnd,
        maintainVisibleContentPosition,
    ]);

    React.useLayoutEffect(() => {
        if (viewport.frame !== frame) return;
        const node = host.current!;
        if (node.scrollTop !== viewport.scroll) node.scrollTop = viewport.scroll;
        for (const resolve of requests.current.splice(0)) resolve();
    }, [frame, viewport]);

    React.useLayoutEffect(() => {
        const cells = new Map<Element, Row<T>>();
        const observer = new ResizeObserver((entries) => {
            const measurements: [Row<T>, number][] = [];
            for (const entry of entries) {
                const row = cells.get(entry.target);
                if (row) measurements.push([row, entry.contentRect.height]);
            }
            if (measurements.length) publish(viewport.update({ frame, measurements }));
        });
        const children = host.current!.firstElementChild!.children;
        for (const [i, row] of frame.rows.entries()) {
            const child = children[i]!;
            cells.set(child, row);
            observer.observe(child);
        }
        return () => observer.disconnect();
    }, [frame, viewport]);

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

    return (
        <div
            onScroll={(event) => {
                const observed = event.currentTarget.scrollTop;
                if (observed !== viewport.scroll) publish(viewport.update({ observed }));
            }}
            ref={host}
            style={{ ...props.style, overflowAnchor: "none", overflowY: "auto" }}
        >
            <div style={{ height: frame.total, position: "relative" }}>
                {frame.rows.map((row) => (
                    <div
                        key={props.recycleItems ? row.slot : row.key}
                        style={{ position: "absolute", top: row.top, width: "100%" }}
                    >
                        <Cell index={row.index} item={row.item} renderItem={props.renderItem} />
                    </div>
                ))}
            </div>
        </div>
    );
}

export const LegendList = React.forwardRef(List) as <T>(
    props: Props<T> & React.RefAttributes<Handle>,
) => React.ReactElement;
