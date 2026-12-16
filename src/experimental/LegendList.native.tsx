import * as React from "react";
import {
    Dimensions,
    I18nManager,
    type LayoutChangeEvent,
    PixelRatio,
    Platform,
    RefreshControl,
    ScrollView,
    type ScrollViewProps,
    StyleSheet,
    View,
    type ViewStyle,
} from "react-native";

import type { SynchronousScrollAdapter } from "@/types.base";
import { type MotionProps, nativeMotion } from "./nativeMotion";
import { Position, type PositionComponent } from "./Position.native";

export { internal } from "./Position.native";

import { component, type Handle, hostProps, type ListProps, useViewport } from "./useViewport";
import type { Row } from "./Viewport";

type Props<T> = ListProps<T> &
    MotionProps &
    Omit<ScrollViewProps, keyof ListProps<T> | "children"> & {
        synchronous?: SynchronousScrollAdapter;
        positionComponentInternal?: PositionComponent;
        animatedPropsInternal?: unknown;
        contentExtentComponentInternal?: React.ComponentType<React.PropsWithChildren<{ committedSize: number }>>;
    };

function List<T>(props: Props<T>, ref: React.ForwardedRef<Handle>) {
    const host = React.useRef<ScrollView>(null);
    const { horizontal: h, ItemSeparatorComponent: Separator } = props;
    const rtl = props.rtl ?? I18nManager?.isRTL;
    const axis = h ? "width" : "height";
    const content = StyleSheet.flatten(props.contentContainerStyle);
    const pad = (h ? content?.paddingHorizontal : content?.paddingVertical) ?? content?.padding;
    const crossPad = (h ? content?.paddingVertical : content?.paddingHorizontal) ?? content?.padding;
    const padding =
        (Number((h ? content?.paddingTop : content?.paddingLeft) ?? crossPad) || 0) +
        (Number((h ? content?.paddingBottom : content?.paddingRight) ?? crossPad) || 0);
    const before = Number((h ? content?.paddingLeft : content?.paddingTop) ?? pad) || 0;
    const after = Number((h ? content?.paddingRight : content?.paddingBottom) ?? pad) || 0;
    const write = React.useCallback(
        (offset: number) => host.current?.scrollTo(h ? { animated: false, x: offset } : { animated: false, y: offset }),
        [h],
    );
    const Controller = !h && (props.numColumns ?? 1) === 1 ? props.synchronous?.getController() : undefined;
    const {
        frame,
        hostOffset,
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
    } = useViewport(
        props,
        ref,
        write,
        Controller && Platform.OS === "macos" ? "macos" : !!Controller,
        host,
        before,
        after,
        () => Dimensions.get("window")[axis],
    );
    const motion = React.useMemo(() => nativeMotion(controls, !!h), [controls, h]);
    React.useLayoutEffect(motion.mount, [motion]);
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
                    viewport.update({ dragging: false, generation });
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
            onScrollbarDrag(dragging: boolean) {
                if (active) publish(viewport.update({ dragging, generation }));
            },
        };
    }, [generation, viewport, publish]);
    React.useLayoutEffect(() => (Controller ? preparation.attach() : undefined), [Controller, preparation]);

    const cells = React.useRef(new Map<number, View>());
    const measure = React.useCallback(
        (requested?: Set<string>) => {
            if (frame !== viewport.frame) return;
            const measurements: [Row<T>, number][] = [];
            let collecting = true;
            for (const row of frame.rows) {
                if (row.fixed || (requested && !requested.has(row.key))) continue;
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
        },
        [frame, publish, viewport, h],
    );
    React.useLayoutEffect(measure, [measure]);
    const scheduleMeasure = React.useMemo(() => {
        let pending: Set<string> | null | undefined;
        return (key?: unknown) => {
            const scheduled = pending !== undefined;
            if (typeof key !== "string") pending = null;
            else if (pending !== null) {
                pending ??= new Set();
                pending.add(key);
            }
            if (!scheduled)
                queueMicrotask(() => {
                    const requested = pending;
                    pending = undefined;
                    measure(requested ?? undefined);
                });
        };
    }, [measure]);

    React.useLayoutEffect(() => {
        controls.measure = scheduleMeasure;
        return () => {
            controls.measure = undefined;
        };
    }, [controls, scheduleMeasure]);
    const cross = h ? "height" : "width";
    const inferCross = controls.inferCross;
    const measureIntrinsic = (event: LayoutChangeEvent) => {
        controls.growCross(event.nativeEvent.layout[cross]);
        scheduleMeasure();
    };
    const position = (offset: number): ViewStyle =>
        h
            ? { flexDirection: "row", height: "100%", position: "absolute", start: offset, top: 0 }
            : { position: "absolute", top: offset, width: "100%" };
    const Extent = !h && props.contentExtentComponentInternal;
    const committedSize = Math.max(
        0,
        frame.total - (props.anchoredEndSpaceOwnerInternal === "scroll" ? viewport.trailing : 0),
    );
    const layer = (
        <View
            nativeID={Controller ? "legend-list-sync-row-layer" : undefined}
            style={{
                [axis]: committedSize,
                [h ? "minHeight" : "minWidth"]: controls.intrinsic,
                direction: rtl ? "rtl" : "ltr",
            }}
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
                    ...(inferCross && !multi && { [cross]: undefined }),
                    opacity: ready ? undefined : 0,
                    zIndex: row.sticky ? 1 : undefined,
                };
                const children = (
                    <>
                        {row.sticky && component(props.stickyHeaderConfig?.backdropComponent)}
                        {cell(row)}
                        {Separator && !viewport.last(row.index) && (
                            <View
                                onLayout={i === 0 ? (event) => setSeparator(event.nativeEvent.layout[axis]) : undefined}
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
                    onLayout: inferCross ? measureIntrinsic : row.fixed ? undefined : scheduleMeasure,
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
                    style={[
                        position(
                            committedSize -
                                (props.anchoredEndSpaceOwnerInternal === "scroll" ? 0 : viewport.trailing) -
                                insetEnd -
                                footerSize,
                        ),
                        props.ListFooterComponentStyle,
                    ]}
                >
                    {component(props.ListFooterComponent)}
                </View>
            )}
        </View>
    );
    const scrollProps: ScrollViewProps & React.RefAttributes<ScrollView> = {
        ...hostProps(props),
        ...(props.animatedPropsInternal ? { animatedProps: props.animatedPropsInternal } : {}),
        children: (
            <>
                {Extent ? <Extent committedSize={committedSize}>{layer}</Extent> : layer}
                {Controller && generation > 0 && (
                    <Controller
                        generation={generation}
                        onPrepare={preparation.onPrepare}
                        onScrollbarDrag={preparation.onScrollbarDrag}
                        scrollViewRef={host}
                    />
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
        horizontal: h,
        nativeID: Controller
            ? (props.synchronous?.getScrollViewNativeID?.(props.nativeID) ?? props.nativeID)
            : props.nativeID,
        onLayout: (event) => {
            resize(event.nativeEvent.layout[axis]);
            controls.inferCross = event.nativeEvent.layout[cross] - padding < 10;
            setCross(event.nativeEvent.layout[cross]);
            props.onLayout?.(event);
        },
        onMomentumScrollBegin: (event) => {
            motion.momentum();
            props.onMomentumScrollBegin?.(event);
        },
        onMomentumScrollEnd: (event) => {
            motion.settle();
            props.onMomentumScrollEnd?.(event);
        },
        onScroll: (event) => {
            const value = event.nativeEvent.contentOffset[h ? "x" : "y"];
            if (controls.enabled && Number.isFinite(value)) controls.observed = value;
            motion.scroll(value, event);
            // A previous write can reach JS between the next jump and its React commit.
            const epsilon = controls.moving ? 1 / PixelRatio.get() + 0.01 : 0.001;
            if (
                Number.isFinite(value) &&
                Math.abs(value - viewport.scroll) > epsilon &&
                (controls.active || Math.abs(value - hostOffset.current) > epsilon)
            )
                observe(value);
            props.onScroll?.(event);
        },
        onScrollBeginDrag: (event) => {
            motion.drag();
            props.onScrollBeginDrag?.(event);
        },
        onScrollEndDrag: (event) => {
            motion.release();
            props.onScrollEndDrag?.(event);
        },
        onScrollToTop: (event) => {
            motion.reset();
            controls.gesture();
            props.onScrollToTop?.(event);
        },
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
        scrollEventThrottle: props.scrollEventThrottle ?? 16,
        snapToOffsets:
            props.snapToIndices?.map((index) => viewport.leading + viewport.positionAtIndex(index)) ??
            props.snapToOffsets,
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
