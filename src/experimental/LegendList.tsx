import * as React from "react";

import { Cell, type Handle, type ListProps, useViewport } from "./useViewport";
import type { Row } from "./Viewport";

type Props<T> = ListProps<T> & {
    className?: string;
    style?: React.CSSProperties;
};

function List<T>(props: Props<T>, ref: React.ForwardedRef<Handle>) {
    const host = React.useRef<HTMLDivElement>(null);
    const write = React.useCallback((offset: number) => {
        host.current!.scrollTop = offset;
    }, []);
    const { frame, observe, publish, renderItem, resize, viewport } = useViewport(props, ref, write);

    React.useLayoutEffect(() => {
        const node = host.current!;
        const measure = () => resize(node.clientHeight);
        measure();
        const observer = new ResizeObserver(measure);
        observer.observe(node);
        return () => observer.disconnect();
    }, [resize]);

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
            if (row.fixed) continue;
            const child = children[i]!;
            cells.set(child, row);
            observer.observe(child);
        }
        return () => observer.disconnect();
    }, [frame, viewport]);

    return (
        <div
            className={props.className}
            onScroll={(event) => {
                const observed = event.currentTarget.scrollTop;
                if (observed !== viewport.scroll) observe(observed);
            }}
            ref={host}
            style={{ ...props.style, overflowAnchor: "none", overflowY: "auto" }}
        >
            <div style={{ height: frame.total, position: "relative" }}>
                {frame.rows.map((row) => (
                    <div
                        key={props.recycleItems ? row.slot : row.key}
                        style={{ left: row.left, position: "absolute", top: row.top, width: row.width }}
                    >
                        <Cell
                            generation={frame.generation}
                            index={row.index}
                            item={row.item}
                            renderItem={renderItem}
                            version={row.version}
                        />
                    </div>
                ))}
            </div>
        </div>
    );
}

export const LegendList = React.forwardRef(List) as <T>(
    props: Props<T> & React.RefAttributes<Handle>,
) => React.ReactElement;
