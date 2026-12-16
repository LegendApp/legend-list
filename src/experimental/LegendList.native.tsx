import * as React from "react";
import { ScrollView, type ScrollViewProps, View } from "react-native";

import type { SynchronousScrollAdapter } from "@/types.base";
import { Cell, type Handle, type ListProps, useViewport } from "./useViewport";
import type { Row } from "./Viewport";

type Props<T> = ListProps<T> &
    Pick<ScrollViewProps, "nativeID" | "onScroll" | "style"> & {
        synchronous?: SynchronousScrollAdapter;
    };

function List<T>(props: Props<T>, ref: React.ForwardedRef<Handle>) {
    const host = React.useRef<ScrollView>(null);
    const write = React.useCallback((y: number) => host.current?.scrollTo({ animated: false, y }), []);
    const Controller = (props.numColumns ?? 1) === 1 ? props.synchronous?.getController() : undefined;
    const { frame, observe, publish, renderItem, resize, viewport } = useViewport(props, ref, write, !!Controller);
    const generation = frame.generation;

    const preparation = React.useMemo(() => {
        let timeout: ReturnType<typeof setTimeout>;
        let active = false;
        const release = () => publish(viewport.update({ generation, prepare: null }));
        return {
            attach() {
                active = true;
                return () => {
                    active = false;
                    clearTimeout(timeout);
                    release();
                };
            },
            onPrepare(prepare: number | null, currentOffset?: number) {
                if (!active) return;
                clearTimeout(timeout);
                publish(viewport.update({ currentOffset, generation, prepare }));
                // Native refreshes the pin during a stall. A lost acknowledgement must not retain both windows.
                timeout = setTimeout(release, 500);
            },
        };
    }, [generation, viewport, publish]);
    React.useLayoutEffect(() => (Controller ? preparation.attach() : undefined), [Controller, preparation]);

    const cells = React.useRef(new Map<number, View>());
    const measure = React.useCallback(() => {
        if (frame !== viewport.frame) return;
        const measurements: [Row<T>, number][] = [];
        let collecting = true;
        for (const row of frame.rows) {
            if (row.fixed) continue;
            cells.current.get(row.slot)?.measure((_x, _y, _width, height) => {
                if (collecting) measurements.push([row, height]);
                else publish(viewport.update({ frame, measurements: [[row, height]] }));
            });
        }
        collecting = false;
        if (measurements.length) publish(viewport.update({ frame, measurements }));
    }, [frame, publish, viewport]);
    React.useLayoutEffect(measure, [measure]);
    const scheduleMeasure = React.useMemo(() => {
        let scheduled = false;
        return () => {
            if (scheduled) return;
            scheduled = true;
            queueMicrotask(() => {
                scheduled = false;
                measure();
            });
        };
    }, [measure]);

    return (
        <>
            <ScrollView
                contentInsetAdjustmentBehavior="never"
                nativeID={
                    Controller
                        ? (props.synchronous?.getScrollViewNativeID?.(props.nativeID) ?? props.nativeID)
                        : props.nativeID
                }
                onLayout={(event) => resize(event.nativeEvent.layout.height)}
                onScroll={(event) => {
                    observe(event.nativeEvent.contentOffset.y);
                    props.onScroll?.(event);
                }}
                ref={host}
                removeClippedSubviews={false}
                scrollEventThrottle={16}
                style={props.style}
            >
                <View nativeID={Controller ? "legend-list-sync-row-layer" : undefined} style={{ height: frame.total }}>
                    {frame.rows.map((row) => (
                        <View
                            collapsable={false}
                            key={props.recycleItems ? row.slot : row.key}
                            nativeID={Controller ? `legend-list-sync-row:${row.index}` : undefined}
                            onLayout={row.fixed ? undefined : scheduleMeasure}
                            ref={(node) => {
                                if (node) cells.current.set(row.slot, node);
                                else cells.current.delete(row.slot);
                            }}
                            style={{ left: row.left, position: "absolute", top: row.top, width: row.width }}
                        >
                            <Cell
                                generation={frame.generation}
                                index={row.index}
                                item={row.item}
                                renderItem={renderItem}
                                version={row.version}
                            />
                        </View>
                    ))}
                </View>
            </ScrollView>
            {Controller && generation > 0 && (
                <Controller generation={generation} onPrepare={preparation.onPrepare} scrollViewRef={host} />
            )}
        </>
    );
}
export const LegendList = React.forwardRef(List) as <T>(
    props: Props<T> & React.RefAttributes<Handle>,
) => React.ReactElement;
