import * as React from "react";
import {
    I18nManager,
    PixelRatio,
    RefreshControl,
    ScrollView,
    type ScrollViewProps,
    StyleSheet,
    View,
    type ViewStyle,
} from "react-native";

import type { SynchronousScrollAdapter } from "@/types.base";
import { Position, type PositionComponent } from "./Position.native";

export { internal } from "./Position.native";

import { component, type Handle, type ListProps, useViewport } from "./useViewport";
import type { Row } from "./Viewport";

type Props<T> = ListProps<T> &
    Omit<ScrollViewProps, keyof ListProps<T> | "children"> & {
        synchronous?: SynchronousScrollAdapter;
        positionComponentInternal?: PositionComponent;
        animatedPropsInternal?: unknown;
    };

function List<T>(props: Props<T>, ref: React.ForwardedRef<Handle>) {
    const host = React.useRef<ScrollView>(null);
    const { horizontal: h, ItemSeparatorComponent: Separator } = props;
    const rtl = props.rtl ?? I18nManager?.isRTL;
    const axis = h ? "width" : "height";
    const content = StyleSheet.flatten(props.contentContainerStyle);
    const pad = (h ? content?.paddingHorizontal : content?.paddingVertical) ?? content?.padding;
    const before = Number((h ? content?.paddingLeft : content?.paddingTop) ?? pad) || 0;
    const after = Number((h ? content?.paddingRight : content?.paddingBottom) ?? pad) || 0;
    const write = React.useCallback(
        (offset: number) => host.current?.scrollTo(h ? { animated: false, x: offset } : { animated: false, y: offset }),
        [h],
    );
    const Controller = !h && (props.numColumns ?? 1) === 1 ? props.synchronous?.getController() : undefined;
    const {
        frame,
        observe,
        publish,
        cell,
        controls,
        resize,
        viewport,
        setHeader,
        setFooter,
        setSeparator,
        setCross,
        insetStart,
        insetEnd,
        footerSize,
    } = useViewport(props, ref, write, !!Controller, host, before, after);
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
            cells.current.get(row.slot)?.measure((_x, _y, width, measuredHeight) => {
                const raw = h ? width : measuredHeight;
                const known = viewport.geometry.size(row.index);
                const height = Math.abs(raw - known) <= 1 / PixelRatio.get() + 0.01 ? known : raw;
                if (collecting) measurements.push([row, height]);
                else publish(viewport.update({ frame, measurements: [[row, height]] }));
            });
        }
        collecting = false;
        if (measurements.length) publish(viewport.update({ frame, measurements }));
    }, [frame, publish, viewport, h]);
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

    React.useLayoutEffect(() => {
        controls.measure = scheduleMeasure;
        return () => {
            controls.measure = undefined;
        };
    }, [controls, scheduleMeasure]);
    const position = (offset: number): ViewStyle =>
        h
            ? { flexDirection: "row", height: "100%", position: "absolute", start: offset, top: 0 }
            : { position: "absolute", top: offset, width: "100%" };
    const scrollProps: ScrollViewProps & React.RefAttributes<ScrollView> = {
        ...(props.animatedPropsInternal ? { animatedProps: props.animatedPropsInternal } : {}),
        bounces: props.bounces,
        children: (
            <>
                <View
                    nativeID={Controller ? "legend-list-sync-row-layer" : undefined}
                    style={{ [axis]: frame.total, direction: rtl ? "rtl" : "ltr" }}
                >
                    {frame.rows.map((row, i) => {
                        const key = props.recycleItems ? row.slot : row.key;
                        const refView = (node: View | null) => {
                            if (node) {
                                cells.current.set(row.slot, node);
                                viewport.elements.set(row.index, node);
                            } else {
                                cells.current.delete(row.slot);
                                viewport.elements.delete(row.index);
                            }
                        };
                        const ready =
                            !props.experimental_hideItemsUntilMeasured ||
                            row.fixed ||
                            viewport.geometry.known(row.index) !== undefined;
                        const top = viewport.leading + row.top;
                        const gap = props.columnWrapperStyle?.columnGap ?? props.columnWrapperStyle?.gap ?? 0;
                        const multi = (props.numColumns ?? 1) > 1;
                        const column = viewport.geometry.column(row.index);
                        const width = viewport.geometry.span(row.index);
                        const available = viewport.inputs.cross ?? 0;
                        const unit = (available + gap) / (props.numColumns ?? 1);
                        const style: ViewStyle = {
                            ...position(top),
                            ...(!h &&
                                (multi && gap && available
                                    ? { start: column * unit, width: width * unit - gap }
                                    : { start: row.left, width: row.width })),
                            opacity: ready ? undefined : 0,
                            zIndex: row.sticky ? 1 : undefined,
                        };
                        const children = (
                            <>
                                {row.sticky && component(props.stickyHeaderConfig?.backdropComponent)}
                                {cell(row)}
                                {Separator && !viewport.last(row.index) && (
                                    <View
                                        onLayout={
                                            i === 0
                                                ? (event) => setSeparator(event.nativeEvent.layout[axis])
                                                : undefined
                                        }
                                    >
                                        <Separator leadingItem={row.item!} />
                                    </View>
                                )}
                            </>
                        );
                        const attributes = {
                            children,
                            collapsable: false,
                            nativeID: Controller ? `legend-list-sync-row:${row.index}` : undefined,
                            onLayout: row.fixed ? undefined : scheduleMeasure,
                            style,
                        };
                        const custom = props.positionComponentInternal;
                        if (custom)
                            return (
                                <Position
                                    {...attributes}
                                    active={controls.active}
                                    component={custom}
                                    epoch={controls.adjustments}
                                    horizontal={!!h}
                                    id={row.slot}
                                    identity={row.key}
                                    key={key}
                                    moving={controls.moving}
                                    position={top}
                                    ready={ready}
                                    refView={refView}
                                />
                            );
                        return <View key={key} {...attributes} ref={refView} />;
                    })}
                    {props.ListHeaderComponent && (
                        <View
                            onLayout={(e) => setHeader(e.nativeEvent.layout[axis])}
                            style={[position(insetStart), props.ListHeaderComponentStyle]}
                        >
                            {component(props.ListHeaderComponent)}
                        </View>
                    )}
                    {!viewport.geometry.length && component(props.ListEmptyComponent)}
                    {props.ListFooterComponent && (
                        <View
                            onLayout={(e) => setFooter(e.nativeEvent.layout[axis])}
                            style={[position(frame.total - insetEnd - footerSize), props.ListFooterComponentStyle]}
                        >
                            {component(props.ListFooterComponent)}
                        </View>
                    )}
                </View>
                {Controller && generation > 0 && (
                    <Controller generation={generation} onPrepare={preparation.onPrepare} scrollViewRef={host} />
                )}
            </>
        ),
        contentContainerStyle: [
            content,
            h
                ? { paddingHorizontal: 0, paddingLeft: 0, paddingRight: 0 }
                : { paddingBottom: 0, paddingTop: 0, paddingVertical: 0 },
        ],
        contentInsetAdjustmentBehavior: "never",
        decelerationRate: props.decelerationRate,
        horizontal: h,
        keyboardDismissMode: props.keyboardDismissMode,
        keyboardShouldPersistTaps: props.keyboardShouldPersistTaps,
        nativeID: Controller
            ? (props.synchronous?.getScrollViewNativeID?.(props.nativeID) ?? props.nativeID)
            : props.nativeID,
        nestedScrollEnabled: props.nestedScrollEnabled,
        onContentSizeChange: props.onContentSizeChange,
        onLayout: (event) => {
            resize(event.nativeEvent.layout[axis]);
            setCross(event.nativeEvent.layout[h ? "height" : "width"]);
            props.onLayout?.(event);
        },
        onMomentumScrollBegin: (event) => {
            controls.active = true;
            props.onMomentumScrollBegin?.(event);
        },
        onMomentumScrollEnd: (event) => {
            controls.active = false;
            props.onMomentumScrollEnd?.(event);
        },
        onScroll: (event) => {
            const value = event.nativeEvent.contentOffset[h ? "x" : "y"];
            if (Math.abs(value - viewport.scroll) > 1 / PixelRatio.get() + 0.01) observe(value);
            if (controls.interacted) props.onUserScroll?.();
            props.onScroll?.(event);
        },
        onScrollBeginDrag: (event) => {
            controls.cancel();
            controls.active = true;
            controls.interacted = true;
            viewport.held = undefined;
            props.onScrollBeginDrag?.(event);
        },
        onScrollEndDrag: (event) => {
            controls.active = false;
            props.onScrollEndDrag?.(event);
        },
        pagingEnabled: props.pagingEnabled,
        ref: host,
        refreshControl:
            props.refreshControl ??
            (props.onRefresh ? (
                <RefreshControl
                    onRefresh={props.onRefresh}
                    progressViewOffset={props.progressViewOffset}
                    refreshing={!!props.refreshing}
                />
            ) : undefined),
        removeClippedSubviews: false,
        scrollEnabled: props.scrollEnabled,
        scrollEventThrottle: props.scrollEventThrottle ?? 16,
        showsHorizontalScrollIndicator: props.showsHorizontalScrollIndicator,
        showsVerticalScrollIndicator: props.showsVerticalScrollIndicator,
        snapToInterval: props.snapToInterval,
        snapToOffsets:
            props.snapToIndices?.map((index) => viewport.leading + viewport.positionAtIndex(index)) ??
            props.snapToOffsets,
        style: props.style,
        testID: props.testID,
    };
    return props.renderScrollComponent ? props.renderScrollComponent(scrollProps) : <ScrollView {...scrollProps} />;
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
