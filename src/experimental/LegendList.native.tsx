import * as React from "react";
import * as ReactNative from "react-native";
import {
    Animated,
    Dimensions,
    I18nManager,
    type LayoutChangeEvent,
    type NativeScrollEvent,
    PixelRatio,
    Platform,
    RefreshControl,
    ScrollView,
    type ScrollViewProps,
    StyleSheet,
    UIManager,
    View,
    type ViewStyle,
} from "react-native";

import type { SynchronousScrollAdapter, SynchronousScrollControllerProps } from "@/types.base";
import type { Controls } from "./Controls";
import { getOptions } from "./getOptions";
import { abs, finite, max, min } from "./math";
import { acknowledge, expectOffset, nativeMotion } from "./nativeMotion";
import { type Pin, type StickyDriver, stickyShift, stickyTranslation, useNativeSticky } from "./nativeSticky";
import { Position, type PositionComponent } from "./Position.native";
import { cloneElement, memo, useCallback, useLayoutEffect, useMemo, useReducer, useRef, useState } from "./reactHooks";
import { Commit, Line, Pool, type Signal, useListener } from "./slots";
import { endHeld, markerTranslation, nativeOffset, needsInitialRows, scrollTo } from "./window.native";

export { internal } from "./Position.native";

import {
    CustomScroll,
    component,
    contentPadding,
    type Handle,
    hostProps,
    type ListProps,
    placementTolerance,
    type RenderSeparator,
    useScrollCallback,
    useViewport,
} from "./useViewport";
import { type Frame, type Row, stickyTravel } from "./Viewport";
import { normalizeProps, sameValues } from "./validation";

type NativeWindow = Parameters<NonNullable<SynchronousScrollControllerProps["onWindow"]>>[0];

type Props<T> = ListProps<T> &
    Omit<ScrollViewProps, keyof ListProps<T> | "children"> & {
        synchronous?: SynchronousScrollAdapter;
        positionComponentInternal?: PositionComponent;
        animatedPropsInternal?: unknown;
        contentExtentComponentInternal?: React.ComponentType<React.PropsWithChildren<{ committedSize: number }>>;
    };

type NativeView = React.ComponentRef<typeof View>;
type NativeScroller = React.ComponentRef<typeof ScrollView>;
type Mutable<T> = { -readonly [P in keyof T]: T[P] };

function topPadding(style?: ViewStyle | null) {
    return Number(style?.paddingTop ?? style?.paddingVertical ?? style?.padding) || 0;
}

// Fabric can supply the size at commit. Later changes belong to onLayout.
function measureNow(node: Partial<Pick<NativeView, "measure">> | null, read: (width: number, height: number) => void) {
    let synchronous = true;
    node?.measure?.((_x, _y, width, height) => {
        if (synchronous) read(width, height);
    });
    synchronous = false;
}
function useEdgeMeasure(horizontal: boolean | undefined, setSize: (size: number) => void) {
    return useCallback(
        (node: NativeView | null) => {
            measureNow(node, (width, height) => setSize(horizontal ? width : height));
        },
        [horizontal, setSize],
    );
}

function position(h: boolean | undefined, offset: number): Mutable<ViewStyle> {
    return h
        ? { flexDirection: "row", height: "100%", position: "absolute", start: offset, top: 0 }
        : { position: "absolute", top: offset, width: "100%" };
}

// AppKit ignores layer translations for accessibility. The optional native row
// adds the block to its frame after Yoga has laid out the subtree near zero.
type BlockView = React.ComponentType<React.ComponentPropsWithRef<typeof View> & { blockOffset: number }>;
type MacNative = { NativeComponentRegistry: { get(name: string, config: () => object): BlockView } };
let macRow: BlockView | null | undefined;
function lineView(
    props: React.ComponentProps<typeof View> & { style: Mutable<ViewStyle> },
    ref: React.Ref<NativeView>,
) {
    const { style } = props;
    const top = style.top;
    if (finite(top) && top >= 2 ** 22) {
        const low = top % 2 ** 22;
        const block = top - low;
        if (Platform.OS === "ios") {
            style.top = low;
            style.transform = [{ translateY: block }];
        } else if (Platform.OS === "macos") {
            if (macRow === undefined) {
                const name = "LegendListRowBlock";
                // A Fabric-only view has no legacy view manager to supply its prop config.
                macRow = UIManager.hasViewManagerConfig(name)
                    ? (ReactNative as unknown as MacNative).NativeComponentRegistry.get(name, () => ({
                          uiViewClassName: name,
                          validAttributes: { blockOffset: true },
                      }))
                    : null;
            }
            const Block = macRow;
            if (Block) {
                style.top = low;
                return <Block {...props} blockOffset={block} ref={ref} />;
            }
        }
    }
    return <View {...props} ref={ref} />;
}

type NativeProps<T> = Pick<ReturnType<typeof useViewport<T>>, "cell" | "controls"> & {
    signal?: Signal<T>;
    outer: number;
    rounding?: number;
    row: Row<T>;
    top: number;
    attached: Set<number>;
    inferCross?: boolean;
    epsilon: number;
    h: boolean;
    synchronous: boolean;
    start: ViewStyle["start"];
    size: ViewStyle["width"];
    ready: boolean;
    separator?: RenderSeparator<T>;
    backdrop?: NonNullable<Props<T>["stickyHeaderConfig"]>["backdropComponent"];
    custom?: PositionComponent;
    active: boolean;
    driver?: StickyDriver;
    pinStart?: number;
    travel?: number;
    release?: number;
    reverseOrigin?: number;
    epoch: number;
    moving: boolean;
};

// Moving an existing row only updates its host view. Keep the children and
// measurement callback from the last content render.
function PlacedView<T>({
    signal,
    origin,
    outer,
    rounding,
    refView,
    ...props
}: {
    signal: Signal<T>;
    origin: number;
    outer: number;
    rounding?: number;
    refView: React.Ref<NativeView>;
    style: ViewStyle;
} & Omit<React.ComponentProps<typeof View>, "style">) {
    const [top = 0, move] = useState(signal.top);
    // Setting an unchanged position on mount can cost a commit.
    useListener(signal, "move", move, () => signal.top !== top && move(signal.top));
    const fromEnd = top < 0;
    const y = origin + top + (fromEnd ? outer : 0);
    const offset = rounding ? Math.round(y * rounding) / rounding : y;
    props.style = fromEnd ? { ...props.style, marginTop: offset, top: "100%" } : { ...props.style, top: offset };
    return lineView(props, refView);
}

const NativeRow = memo(function RenderNativeRow<T>(props: NativeProps<T>) {
    const {
        row,
        outer,
        rounding,
        signal,
        controls,
        attached,
        inferCross,
        epsilon,
        h,
        synchronous,
        start,
        size,
        ready,
        separator,
        backdrop,
        custom,
        top,
        active,
        epoch,
        moving,
        driver,
        pinStart,
        travel,
        release,
        reverseOrigin,
    } = props;
    const { key: identity, fixed, index } = row;
    const sticky = travel !== undefined;
    const axis = h ? "width" : "height";
    const cross = h ? "height" : "width";
    const refView = useCallback(
        (node: NativeView | null) => {
            if (node) {
                if (!fixed) attached.add(index);
                controls.view.elements.set(index, node);
            } else {
                attached.delete(index);
                controls.view.elements.delete(index);
            }
        },
        [controls, attached, index, fixed],
    );
    // The last curve committed to this animated view.
    const previous = useRef<{ pin: Pin; shift: number }>(undefined);
    const animated = driver && "offset" in driver ? driver : undefined;
    const curve = useMemo(() => {
        if (!animated || pinStart === undefined || travel === undefined) return;
        const pin: Pin = { distance: travel, release, reverseOrigin, start: pinStart };
        const shift = stickyShift(previous.current, pin, animated.current(), controls.active, controls.moving);
        return { pin, shift, translation: stickyTranslation(animated.offset, pin) };
    }, [animated, pinStart, travel, release, reverseOrigin]);
    useLayoutEffect(() => {
        previous.current = curve;
        if (signal) signal.pin = curve?.pin;
    }, [signal, curve]);
    const style = position(h, top + (curve?.shift ?? 0));
    if (!h) {
        style.start = start;
        style.width = size;
    }
    if (inferCross) style[cross] = undefined;
    if (!ready) style.opacity = 0;
    if (sticky) style.zIndex = index + 1000;
    const cell = props.cell(row, identity, separator);
    const children = backdrop ? (
        <>
            <View style={{ inset: 0, pointerEvents: "none", position: "absolute" }}>{component(backdrop)}</View>
            {cell}
        </>
    ) : (
        cell
    );
    const attributes = {
        children,
        collapsable: false,
        // A pinned header can be far from its inline row. The marker carries its row layer position.
        nativeID: synchronous ? `legend-list-sync-row:${index}${sticky ? `:${top}` : ""}` : undefined,
        onLayout:
            fixed && !inferCross
                ? undefined
                : (event: LayoutChangeEvent) => {
                      const layout = event.nativeEvent.layout;
                      if (inferCross) controls.growCross(layout[cross]);
                      if (
                          !fixed &&
                          (!ready ||
                              controls.hidden ||
                              abs(layout[axis] - controls.view.geometry.size(index)) > epsilon)
                      )
                          controls.measure?.(identity, "onLayout");
                  },
        style,
    };
    if (sticky && driver && "Header" in driver) {
        const { Header } = driver;
        const limit = finite(travel) ? max(0, travel) : Number.MAX_SAFE_INTEGER;
        return <Header {...attributes} ref={refView} stickyLimit={limit} stickyStart={pinStart} />;
    }
    if (curve) {
        const axisKey = h ? "translateX" : "translateY";
        const correction = curve.shift ? [{ [axisKey]: -curve.shift }] : [];
        // During a gesture Fabric can commit a stale JS transform over the native animation.
        // Commit only the layout correction until the native driver pins the row again.
        return (
            <Animated.View
                {...attributes}
                {...(controls.active &&
                    !controls.moving && {
                        passthroughAnimatedPropExplicitValues: { style: { transform: correction } },
                    })}
                ref={refView}
                style={[style, { transform: [{ [axisKey]: curve.translation }, ...correction] as never }]}
            />
        );
    }
    if (custom)
        return (
            <Position
                {...attributes}
                active={active}
                component={custom}
                epoch={epoch}
                horizontal={h}
                id={row.slot}
                identity={identity}
                moving={moving}
                position={top}
                ready={ready}
                refView={refView}
            />
        );
    if (signal)
        return (
            <PlacedView
                {...attributes}
                origin={top}
                outer={outer}
                refView={refView}
                rounding={rounding}
                signal={signal}
            />
        );
    return lineView(attributes, refView);
}) as <T>(props: NativeProps<T>) => React.ReactElement;

// Row hooks request a read alongside a state change. Wake only this component
// so Fabric has committed the new heights before we read the requested rows.
function MeasureRequests<T>({
    controls,
    measure,
    pending,
}: {
    controls: Controls<T>;
    measure: (requested?: boolean) => void;
    pending: Set<string>;
}) {
    const [epoch, request] = useReducer((v: number) => v + 1, 0);
    const scheduled = useRef(false);
    useLayoutEffect(() => {
        scheduled.current = false;
        if (pending.size) measure(true);
    }, [epoch]);
    useLayoutEffect(() => {
        controls.measure = (key, source) => {
            if (controls.hidden) return measure();
            if (source === "onLayout") {
                // Batch native events unless a hook needs the next commit.
                if (!pending.size)
                    queueMicrotask(() => {
                        if (!scheduled.current && pending.size) measure(true);
                    });
            } else if (!scheduled.current) {
                scheduled.current = true;
                request();
            }
            pending.add(key);
        };
        return () => {
            controls.measure = undefined;
        };
    }, [controls, measure, pending]);
    return null;
}

function List<T>(inputProps: Props<T>, ref: React.ForwardedRef<Handle>) {
    const ios = Platform.OS === "ios";
    const android = Platform.OS === "android";
    const macos = Platform.OS === "macos";
    const normalized = normalizeProps(inputProps);
    const host = useRef<NativeScroller>(null);
    const { horizontal: h, ItemSeparatorComponent: Separator } = normalized;
    const content = StyleSheet.flatten(normalized.contentContainerStyle);
    // Rows are positioned absolutely. Geometry uses rowGap along the scroll axis on both orientations.
    const spacing = useMemo(() => {
        const gap = (v: unknown) => (finite(v) ? v : 0);
        const rowGap = gap(content?.rowGap ?? content?.gap);
        const columnGap = gap(content?.columnGap ?? content?.gap);
        if (rowGap || columnGap) return { columnGap: h ? rowGap : columnGap, rowGap: h ? columnGap : rowGap };
    }, [h, content?.rowGap, content?.columnGap, content?.gap]);
    const props: Props<T> =
        spacing && !normalized.columnWrapperStyle ? { ...normalized, columnWrapperStyle: spacing } : normalized;
    const rtl = props.rtl ?? I18nManager?.isRTL;
    const axis = h ? "width" : "height";
    const coordinate = h ? "x" : "y";
    const { before, after, padding } = contentPadding(
        content,
        h,
        rtl,
        content?.paddingHorizontal,
        content?.paddingVertical,
    );
    const headerOverlay =
        (StyleSheet.flatten(props.ListHeaderComponentStyle) as ViewStyle | undefined)?.position === "absolute";
    const footerOverlay =
        (StyleSheet.flatten(props.ListFooterComponentStyle) as ViewStyle | undefined)?.position === "absolute";
    // Fabric reports momentum end for instant corrections as well as gestures.
    const [receipt] = useState<{
        awaiting?: boolean;
        correction?: number;
        momentum?: boolean;
        timestamp?: number;
        confirm?: boolean;
        reach: number;
    }>(() => ({ reach: 0 }));
    const write = useCallback((offset: number, owner: Controls<T>) => {
        receipt.awaiting = true;
        // Measurement can move the anchor again after UIKit has ended deceleration.
        const correction = owner.active || owner.view.frame.correction === offset;
        receipt.correction = correction && !owner.moving ? nativeOffset(owner, offset) : undefined;
        if (owner.motion?.write) return owner.motion.write(offset);
        if (host.current) expectOffset(owner, offset);
        scrollTo(owner, offset);
    }, []);
    const columns = props.numColumns ?? 1;
    const adapter = !h && columns === 1 && Platform.OS !== "web" ? props.synchronous : undefined;
    const Controller = useMemo(() => adapter?.getController(), [adapter]);
    // Native windows replace JS scroll samples for choosing rows. Observers and imperative scrolls still need samples.
    const {
        experimental_hideItemsUntilMeasured: hideUntilMeasured,
        getFixedItemSize,
        renderScrollComponent,
        animatedPropsInternal,
    } = props;
    const observesRange = props.onFirstVisibleItemChanged || props.onStartReached || props.onEndReached;
    const distance = props.drawDistance ?? 250;
    const nativeWindow = !!Controller && distance > 0 && (ios || android);
    const [sampled, setSampled] = useState(false);
    const suppress =
        nativeWindow &&
        !sampled &&
        !renderScrollComponent &&
        !props.snapToIndices &&
        !props.stickyHeaderIndices?.length &&
        !props.viewabilityConfigCallbackPairs?.length &&
        !props.automaticallyAdjustKeyboardInsets &&
        !props.anchoredEndSpace &&
        !animatedPropsInternal &&
        !props.onScroll &&
        !props.onUserScroll &&
        !props.onMetricsChange &&
        !observesRange &&
        !props.onViewableItemsChanged &&
        !props.viewabilityConfig &&
        !props.onStickyHeaderChange &&
        !props.maintainScrollAtEnd &&
        !props.experimental_adaptiveRender;
    // On iOS even an accurate scrollTo during a gesture can end deceleration.
    // Let Fabric shift the live offset so we keep travel since the last sample.
    const anchor =
        !h &&
        !macos &&
        props.maintainVisibleContentPosition !== false &&
        (suppress || !!getFixedItemSize || (android && !!props.dataSource) || ((ios || android) && "gesture"));
    const wrapped = anchor === "gesture" && renderScrollComponent;
    const [forwarded, setForwarded] = useState<() => boolean>();
    const nativeAnchor = wrapped ? forwarded : anchor;
    const anchored = props.initialScrollAtEnd || props.initialScrollIndex != null;
    const [visible, reveal] = useReducer(
        () => true,
        !!(props.showImmediately || (getFixedItemSize && !ios && !android) || !anchored),
    );
    const placing = ios && !visible;
    const opening = nativeWindow && ios ? adapter?.getOpening?.(props, placing, content?.minHeight) : undefined;
    const {
        adjustment,
        commit,
        frame,
        outdated,
        slots,
        hostPosition,
        observe,
        publish,
        cell,
        provide,
        controls,
        resize,
        viewport,
        setHeader,
        setFooter,
        setSeparator,
        footerSize,
        ready,
        stream,
        sync,
    } = useViewport(
        props,
        ref,
        write,
        Controller && macos ? "macos" : !!Controller,
        host,
        before,
        after,
        () => Dimensions.get("window")[axis],
        {
            footerOverlay,
            headerOverlay,
            inverted: !!(h && rtl),
            ios,
            minSize: h ? content?.minWidth : content?.minHeight,
            nativeAnchor,
            placing: !visible,
            seedRows: opening?.seed,
        },
    );
    const checkAnchor = () => {
        if (wrapped) {
            const read = () =>
                controls.ref.getScrollResponder()?.props?.maintainVisibleContentPosition?.minIndexForVisible === 0;
            const enabled = read();
            setForwarded((last) => (enabled ? (last ?? read) : undefined));
        }
    };
    const readHeader = useEdgeMeasure(h, setHeader);
    const readFooter = useEdgeMeasure(h, setFooter);
    const [initial] = useState(() => {
        let value = anchored ? undefined : props.initialScrollOffset;
        if (value == null && viewport.height && viewport.scroll) value = nativeOffset(controls, viewport.scroll);
        if (value !== undefined) return { x: h ? value : 0, y: h ? 0 : value };
    });
    const onScroll = useScrollCallback(props.onScroll, props.scrollEventThrottle);
    const [coordinateEpoch, refreshCoordinates] = useReducer((n: number) => n + 1, 0);
    const generation = frame.generation;
    // Mount the iOS offset with the measured rows. After reveal UIKit owns the offset.
    const placed = useRef(initial);
    const mountOffset = placing && !h && generation ? { x: 0, y: viewport.scroll } : placed.current;
    const motion = useMemo(() => nativeMotion(controls, !!h), [controls, h]);
    useLayoutEffect(() => {
        if (visible || !ready) return;
        // A size callback may only cover separators in an otherwise measured chat.
        if (frame.rows.length && frame.rows.every((row) => row.fixed)) return reveal();
        return motion.waitForInitial(reveal, initial?.[coordinate]);
    }, [motion, visible, ready, initial, h]);
    useLayoutEffect(motion.mount, [motion]);

    useLayoutEffect(() => {
        if (!nativeWindow) return;
        const update = () => setSampled(controls.moving || controls.events.observing);
        controls.sampling = update;
        update();
        return () => {
            controls.sampling = undefined;
        };
    }, [controls, nativeWindow]);
    const windowDistance = nativeWindow ? distance : 0;

    const [attach, preparation] = useMemo(() => {
        let timeout: ReturnType<typeof setTimeout>;
        let active = false;
        const readOffsetRef: SynchronousScrollControllerProps["readOffsetRef"] =
            nativeWindow && ios ? { current: null } : undefined;
        const readOffset = () => {
            if (controls.moving || controls.hidden || viewport.landing || generation !== viewport.generation) return;
            const offset = readOffsetRef?.current?.(generation, viewport.height);
            if (finite(offset)) return offset!;
        };
        const sampleAt = (offset: number) => {
            return { after: receipt.reach, before: receipt.reach, generation, offset, viewport: viewport.height };
        };
        const refreshSample = () => {
            // UIKit can still report the old offset while the write is in flight.
            if (receipt.awaiting && !receipt.confirm) return;
            const live = readOffset();
            if (live === undefined || abs(live - (viewport.sample?.offset ?? viewport.scroll)) <= 1) return;
            if (viewport.sample) viewport.sample.offset = live;
            else viewport.sample = sampleAt(live);
        };
        const release = () => publish(viewport.update({ generation, prepare: null }));
        // Without scroll events a confirmed position also places the host.
        const confirm = (offset: number) => {
            controls.observed = offset;
            hostPosition.offset = viewport.scroll;
        };
        return [
            function attachController() {
                if (!Controller) return;
                active = true;
                if (readOffsetRef) viewport.refreshSample = refreshSample;
                return () => {
                    active = false;
                    viewport.refreshSample = undefined;
                    clearTimeout(timeout);
                    viewport.update({ dragging: false, generation });
                    release();
                };
            },
            {
                onPrepareScroll(prepare: number | null, reported?: number, animated?: boolean) {
                    if (!active) return;
                    clearTimeout(timeout);
                    const currentOffset = readOffset() ?? reported;
                    const { confirm: confirmed } = receipt;
                    const window =
                        receipt.reach && currentOffset !== undefined && !controls.moving
                            ? sampleAt(currentOffset)
                            : undefined;
                    publish(
                        viewport.update({ animated, confirm: confirmed, currentOffset, generation, prepare, window }),
                    );
                    if (confirmed && window && viewport.sample === window) confirm(window.offset);
                    if (prepare === null && window) return;
                    // Native refreshes the pin during a stall. A lost acknowledgement must not retain both windows.
                    timeout = setTimeout(release, 500);
                },
                onScrollbarDrag(dragging: boolean) {
                    if (active) publish(viewport.update({ dragging, generation }));
                },
                onWindow(request: NativeWindow) {
                    const { currentOffset } = request;
                    if (
                        !active ||
                        !receipt.reach ||
                        controls.moving ||
                        !finite(currentOffset) ||
                        beforeShift(request.content, currentOffset) ||
                        abs(request.viewport - viewport.height) >= 1
                    )
                        return;
                    const { confirm: confirmed } = receipt;
                    const shown = viewport.frame;
                    // A second swipe can overtake an event queued on the JS thread.
                    const at = readOffset() ?? currentOffset;
                    // Keep the actual viewport as well as the requested buffer.
                    const step = request.offset - currentOffset;
                    const travel = at - currentOffset;
                    const window = {
                        after: max(0, request.after + step - max(0, travel)),
                        before: max(0, request.before - step + min(0, travel)),
                        generation,
                        offset: at,
                        speed: request.speed,
                        viewport: request.viewport,
                    };
                    const next = viewport.update({ confirm: confirmed, generation, window });
                    if (confirmed && viewport.sample === window) confirm(at);
                    if (next !== shown) publish(next);
                },
                readOffsetRef,
                resolveScrollTagRef: { current: null as (() => void) | null },
            },
        ] as const;
    }, [generation, viewport, publish, Controller, nativeWindow]);
    useLayoutEffect(attach, [attach]);

    const { resolveScrollTagRef } = preparation;
    useLayoutEffect(() => {
        placed.current = mountOffset;
        receipt.confirm = suppress;
        receipt.reach = windowDistance;
        resolveScrollTagRef.current?.();
    });

    const followEnd = (shown: Frame<T>) => {
        if (shown !== viewport.frame || !viewport.queuedEnd || endHeld(viewport)) return;
        const ticket = requestAnimationFrame(() => {
            if (!viewport.queuedEnd || endHeld(viewport)) return;
            viewport.queuedEnd = false;
            const mode = viewport.inputs.maintainScrollAtEnd;
            if (mode && !controls.moving) {
                const end = viewport.destination({ end: true });
                if (viewport.scroll === end) write(end, controls);
                else if (getOptions(mode)?.animated) void controls.ref.scrollToEnd({ animated: true });
                else publish(viewport.update({ target: { end: true } }));
            }
        });
        return () => cancelAnimationFrame(ticket);
    };
    useLayoutEffect(
        () => (stream.ran !== frame ? followEnd(frame) : undefined),
        [controls, frame, publish, viewport, write],
    );

    const ratio = PixelRatio.get();
    const epsilon = 1 / ratio + 0.01;
    // At large offsets Fabric subtracts rounded float coordinates to measure Android rows.
    const isDistant = () => android && viewport.scroll >= 2 ** 18;
    const distant = isDistant();
    const rowEpsilon = distant ? max(epsilon, 0.5) : epsilon;
    const measuredExtra = useRef(props.extraData);
    // A scroll can publish a new frame between a row's onLayout and the queued measurement.
    const [attached] = useState(() => new Set<number>());
    const [pending] = useState(() => new Set<string>());
    const committed = useRef(frame);
    const measure = useCallback(
        (requested = false) => {
            const shown = committed.current;
            if (shown !== viewport.frame) return;
            const all = controls.hidden || measuredExtra.current !== viewport.inputs?.extraData;
            if (!all && !pending.size && !attached.size && slots && !slots.needsMeasurement) return;
            const measurements: [Row<T>, number][] = [];
            if (!requested) measuredExtra.current = viewport.inputs?.extraData;
            let collecting = true;
            let hostVisible: boolean | undefined;
            function record(row: Row<T>, value: number) {
                if (collecting) measurements.push([row, value]);
                else controls.measureRows(shown, [[row, value]]);
            }
            function empty(row: Row<T>) {
                // Fabric reports every descendant of a hidden tab as 0×0. A visible horizontal row can also be empty.
                if (hostVisible) record(row, 0);
                if (hostVisible !== undefined) return;
                const node: Partial<Pick<NativeView, "measure">> | null = controls.ref.getAnimatableRef();
                controls.hidden = true;
                node?.measure?.((_x, _y, width, height) => {
                    if (shown !== viewport.frame) return;
                    hostVisible = width > 0 || height > 0;
                    controls.hidden = !hostVisible;
                    if (hostVisible) record(row, 0);
                });
            }
            function read(row: Row<T>) {
                const node = viewport.elements.get(row.index) as NativeView | undefined;
                node?.measure((_x, _y, width, measuredHeight) => {
                    if (shown !== viewport.frame) return;
                    if (!width && !measuredHeight) return empty(row);
                    const raw = h ? width : measuredHeight;
                    const known = viewport.geometry.size(row.index);
                    record(row, abs(raw - known) > rowEpsilon ? raw : known);
                });
            }
            if (all) controls.hidden = false;
            for (const row of shown.rows) {
                if (row.fixed) continue;
                if (
                    !all &&
                    !pending.has(row.key) &&
                    (requested || (!attached.has(row.index) && viewport.geometry.known(row.index) !== undefined))
                )
                    continue;
                read(row);
            }
            // A released row stays where it was. Its size still places the rows after it.
            for (const key of pending) {
                const row = viewport.released.get(key);
                if (row && !row.fixed) read(row);
            }
            collecting = false;
            pending.clear();
            if (!requested) attached.clear();
            controls.measureRows(shown, measurements);
        },
        [viewport, h, rowEpsilon, controls, attached, pending, slots],
    );
    const remeasure = () => {
        if (controls.hidden) measure();
    };
    useLayoutEffect(() => {
        committed.current = frame;
        if (stream.ran !== frame) measure();
    }, [frame, measure]);
    const followNativeEnd = !!(
        opening?.follow &&
        (props.initialScrollAtEnd || viewport.landing?.initial) &&
        viewport.atEnd
    );
    const declared = h && StyleSheet.flatten(props.style)?.height;
    const layout = useCallback(
        (width: number, height: number) => {
            const cross = h ? height : width;
            controls.fitCross(cross - padding);
            // The two edges of a recycled row can round in opposite directions.
            resize(
                h ? width : height,
                finite(declared) && declared > 0 && abs(cross - declared) <= epsilon ? declared : cross,
            );
        },
        [controls, h, padding, resize, declared, epsilon],
    );
    const readHostLayout = useCallback(() => {
        measureNow(controls.ref.getAnimatableRef(), (width, height) => {
            if (width > 0 && height > 0 && !(macos && (h ? width : height) > Dimensions.get("window")[axis] + 1))
                layout(width, height);
        });
    }, [axis, controls, h, layout, macos]);
    useLayoutEffect(readHostLayout, [readHostLayout]);
    const inferCross = controls.inferCross;
    // Keep recycled native views in their original slots as the visible range moves.
    const needsHeader = !!Controller && !!props.stickyHeaderIndices?.length;
    const Header = useMemo(() => (needsHeader ? adapter?.getStickyHeader?.() : undefined), [needsHeader, adapter]);
    const sticky = useNativeSticky(controls, host, !!h, refreshCoordinates, Header);
    const Extent = !h && props.contentExtentComponentInternal;
    const outer = () =>
        (viewport.inputs?.outside ?? 0) + (props.anchoredEndSpaceOwnerInternal === "scroll" ? viewport.trailing : 0);
    const sizeOf = ({ total }: Frame<T>) => max(0, total - outer());
    // The percentage resolves against the row layer. Insets outside it belong in the offset.
    // The total always includes the outer space, so a new total alone never moves the origin.
    const origin = viewport.leading;
    const rowOuter = props.alignItemsAtEnd ? outer() : 0;
    const multi = columns > 1;
    const gap = props.columnWrapperStyle?.columnGap ?? props.columnWrapperStyle?.gap ?? 0;
    const available = viewport.inputs?.cross ?? 0;
    const unit = (available + gap) / columns;
    const custom = props.positionComponentInternal;
    const epoch = custom ? adjustment(frame) : 0;
    // The raw offset where an RTL header starts to pin, in the host's scroll coordinates.
    const reverseOrigin = sticky && h && rtl ? nativeOffset(controls, 0, frame.total) : undefined;
    const pixels = multi && gap && available;
    // Only the first mounted row reports the separator size used in the estimate.
    const renderSeparator = useMemo(
        () =>
            Separator &&
            ((item: T, index: number) => (
                <View
                    onLayout={
                        index === viewport.frame.rows[0]?.index
                            ? (event) => setSeparator(event.nativeEvent.layout[axis])
                            : undefined
                    }
                >
                    <Separator leadingItem={item} />
                </View>
            )),
        [Separator, viewport, setSeparator, axis],
    );
    const renderRow = useCallback(
        (row: Row<T>) => {
            const following = viewport.headers?.next.get(row.index);
            const driver = following !== undefined ? sticky : undefined;
            const signal = !h && !custom && (following === undefined || driver) ? slots?.signals[row.slot] : undefined;
            const natural = driver ? viewport.geometry.offset(row.index) : row.top;
            const location = viewport.leading + natural;
            const top = distant ? Math.round(location * ratio) / ratio : location;
            const inset = props.stickyHeaderConfig?.offset ?? 0;
            // Fabric rounds the inline position after converting it to a float. Use the same origin
            // for the native pin without moving the inline header away from the adjacent rows.
            const pin = driver && "Header" in driver ? Math.round(Math.fround(top) * ratio) / ratio : top;
            const travel =
                following === undefined ? undefined : stickyTravel(viewport.geometry, row.index, following, natural);
            // A bounded header returns inline once it has scrolled out past the following header.
            const exit = driver ? viewport.geometry.size(row.index) + max(0, inset) : 0;
            return (
                <NativeRow
                    active={!!custom && controls.active}
                    attached={attached}
                    backdrop={following !== undefined ? props.stickyHeaderConfig?.backdropComponent : undefined}
                    cell={cell}
                    controls={controls}
                    custom={custom}
                    driver={driver}
                    epoch={driver ? coordinateEpoch : epoch}
                    epsilon={rowEpsilon}
                    h={!!h}
                    inferCross={inferCross && !multi}
                    // Fabric can keep the old native transform when an Animated header changes identity.
                    key={props.recycleItems && !(driver && "offset" in driver) ? row.type : row.key}
                    moving={!!custom && controls.moving}
                    outer={rowOuter}
                    pinStart={driver ? pin - inset : undefined}
                    ready={!hideUntilMeasured || !viewport.geometry.needsSize(row)}
                    release={exit > 0 ? travel! + exit : undefined}
                    reverseOrigin={driver && h && rtl ? reverseOrigin : undefined}
                    rounding={signal && distant ? ratio : undefined}
                    row={row}
                    separator={row.lastRow ? undefined : renderSeparator}
                    signal={signal}
                    size={pixels ? viewport.geometry.span(row.index) * unit - gap : row.width}
                    start={pixels ? viewport.geometry.column(row.index) * unit : row.left}
                    synchronous={!!Controller}
                    top={signal && !driver ? origin : top}
                    travel={travel}
                />
            );
        },
        [
            viewport,
            viewport.leading,
            rowOuter,
            slots,
            viewport.headers,
            sticky,
            coordinateEpoch,
            reverseOrigin,
            h,
            rtl,
            custom,
            custom && controls.active,
            epoch,
            custom && controls.moving,
            controls,
            cell,
            props.stickyHeaderConfig?.backdropComponent,
            props.stickyHeaderConfig?.offset,
            props.recycleItems,
            hideUntilMeasured,
            distant,
            ratio,
            rowEpsilon,
            inferCross,
            multi,
            renderSeparator,
            pixels,
            unit,
            gap,
            Controller,
        ],
    );
    // Everything this render reads from a frame and the state published with it.
    // The row layer renders its own size, so most lists don't render again when the total changes.
    const readsTotal = followNativeEnd || reverseOrigin !== undefined;
    const shapeOf = (next: Frame<T>) => [
        // The controller tags each window with the current generation, including cache resets.
        Controller && next.generation,
        readsTotal && next.total,
        viewport.inputs?.cross,
        viewport.inputs?.outside,
        viewport.height,
        viewport.leading,
        viewport.trailing,
        viewport.headers,
        !viewport.geometry.length,
        controls.snapOffsets(props.snapToIndices),
        isDistant(),
        controls.inferCross,
        controls.intrinsic,
        controls.inset,
        controls.anchorOffset,
    ];
    const shape = shapeOf(frame);
    // Until reveal, keep the parent frame current so its layout effect can deliver readiness.
    const same = (next: Frame<T>) => visible && !custom && sameValues(shapeOf(next), shape);
    const run = (next: Frame<T>) => {
        sync();
        commit(next);
        resolveScrollTagRef.current?.();
        const cancel = followEnd(next);
        committed.current = next;
        measure();
        return cancel;
    };
    // Native coverage checks apply only to the virtualized rows.
    // The scroll extent also includes padding, headers, and footers.
    const layerID = Controller ? "legend-list-sync-row-layer" : undefined;
    function edge(
        child: Props<T>["ListHeaderComponent"],
        style: Props<T>["ListHeaderComponentStyle"],
        overlay: boolean,
        offset: number,
        readEdge: typeof readHeader,
        setSize: (size: number) => void,
    ) {
        return (
            child && (
                <View
                    onLayout={overlay ? undefined : (e) => setSize(e.nativeEvent.layout[axis])}
                    ref={overlay ? undefined : readEdge}
                    style={overlay ? style : [position(h, offset), style]}
                >
                    {component(child)}
                </View>
            )
        );
    }
    const pool = slots && <Pool render={renderRow} slots={slots} />;
    const requests = <MeasureRequests controls={controls} measure={measure} pending={pending} />;
    const header = edge(
        props.ListHeaderComponent,
        props.ListHeaderComponentStyle,
        headerOverlay,
        before,
        readHeader,
        setHeader,
    );
    const placeholder = !frame.rows.length && !viewport.geometry.length && component(props.ListEmptyComponent);
    const footer = component(props.ListFooterComponent);
    const layer = (
        <Commit frame={frame} outdated={outdated} run={run} same={same} stream={stream}>
            {(shown, hold) => {
                const extent = sizeOf(shown);
                const markRows = layerID && !h && extent !== viewport.geometry.total;
                const rows = (
                    <View
                        nativeID={markRows ? undefined : layerID}
                        onLayout={remeasure}
                        style={{
                            [axis]: extent,
                            opacity: visible ? 1 : 0,
                            [h ? "minHeight" : "minWidth"]: controls.intrinsic,
                            direction: rtl ? "rtl" : "ltr",
                        }}
                    >
                        {markRows && (
                            <View
                                nativeID={layerID}
                                pointerEvents="none"
                                style={{ ...position(false, viewport.leading), height: viewport.geometry.total }}
                            />
                        )}
                        {hold(
                            () =>
                                pool ||
                                (viewport.startsAtEnd
                                    ? [...shown.rows].sort((a, b) => a.slot - b.slot)
                                    : shown.rows
                                ).map((row) => (
                                    <Line
                                        key={row.key}
                                        render={renderRow}
                                        row={row}
                                        state={hideUntilMeasured ? shown.rows : sticky && viewport.geometry.revision}
                                    />
                                )),
                        )}
                        {requests}
                        {header}
                        {placeholder}
                        {edge(
                            footer,
                            props.ListFooterComponentStyle,
                            footerOverlay,
                            viewport.content - viewport.trailing - after - footerSize,
                            readFooter,
                            setFooter,
                        )}
                    </View>
                );
                return (
                    <>
                        {nativeAnchor && (
                            <View
                                collapsable={false}
                                style={{
                                    height: 0,
                                    position: "absolute",
                                    // Fabric skips markers above the live offset. Keep the origin fixed
                                    // beyond long histories and apply small deltas in the transform.
                                    top: ios ? 2 ** 30 : 10_000_000,
                                    transform: [
                                        {
                                            translateY: markerTranslation(
                                                viewport.shift,
                                                ratio,
                                                ios && "nativeFabricUIManager" in globalThis,
                                            ),
                                        },
                                    ],
                                    width: 0,
                                }}
                            />
                        )}
                        {Extent ? <Extent committedSize={extent}>{rows}</Extent> : rows}
                    </>
                );
            }}
        </Commit>
    );
    const refresh = props.refreshControl as React.ReactElement<{ progressViewOffset?: number }> | undefined;
    const refreshPadding =
        refresh || props.onRefresh ? topPadding(StyleSheet.flatten(props.style)) + topPadding(content) : 0;
    // An event sent before Fabric mounts shifted rows still has the old offset and content height.
    // Keep forwarding callbacks, but don't move the rows back for it.
    const beforeShift = (size: number | undefined, offset: number) => {
        const { beforeShift: prior, shiftFrom: from, scroll } = viewport;
        if (!prior) return false;
        if (
            size &&
            abs(size - prior) <= epsilon &&
            abs(viewport.frame.total - size) > epsilon &&
            (from === undefined || abs(offset - from) < abs(scroll - from) / 2)
        )
            return true;
        viewport.beforeShift = undefined;
        return false;
    };
    const scrollProps: Mutable<ScrollViewProps> & React.RefAttributes<NativeScroller> = {
        ...hostProps(props),
        ...((animatedPropsInternal && { animatedProps: animatedPropsInternal }) as object | undefined),
        children: (
            <>
                {layer}
                {Controller && generation > 0 && (
                    <Controller
                        {...preparation}
                        cacheRowGeometry={
                            ios &&
                            !custom &&
                            !Extent &&
                            !renderScrollComponent &&
                            !animatedPropsInternal &&
                            !content?.transform &&
                            !content?.overflow &&
                            (!needsHeader || !!Header)
                        }
                        estimatedSize={props.estimatedItemSize}
                        generation={generation}
                        initialPlacement={
                            placing || followNativeEnd
                                ? {
                                      content: frame.total,
                                      follow: followNativeEnd,
                                      height: viewport.height,
                                      offset: viewport.scroll,
                                      pending: placing && ready && !needsInitialRows(viewport),
                                  }
                                : undefined
                        }
                        onInitialPlacement={() => {
                            if (!controls.placing || viewport.frame !== frame) return;
                            // Native has revealed this frame. Deliver readiness before React takes over opacity.
                            controls.placing = false;
                            reveal();
                            controls.events.commit();
                        }}
                        prepareCommands={nativeWindow && android}
                        scrollViewRef={host}
                        suppressScrollEvents={suppress}
                        windowDistance={windowDistance}
                    />
                )}
            </>
        ),
        contentContainerStyle: [
            content,
            spacing && { columnGap: 0, gap: 0, rowGap: 0 },
            h
                ? { paddingHorizontal: 0, paddingLeft: 0, paddingRight: 0 }
                : { paddingBottom: 0, paddingTop: 0, paddingVertical: 0 },
        ],
        contentInset: props.contentInset,
        contentInsetAdjustmentBehavior: "never",
        ...(mountOffset && { contentOffset: mountOffset }),
        horizontal: h,
        maintainVisibleContentPosition: anchor ? { minIndexForVisible: 0 } : undefined,
        nativeID: (Controller && adapter?.getScrollViewNativeID?.(props.nativeID)) ?? props.nativeID,
        onContentSizeChange: (width, height) => {
            motion.mountedSize(h ? width : height);
            props.onContentSizeChange?.(width, height);
        },
        onLayout: (event) => {
            const { width, height } = event.nativeEvent.layout;
            checkAnchor();
            layout(width, height);
            remeasure();
            props.onLayout?.(event);
        },
        onMomentumScrollBegin: (event) => {
            receipt.momentum = true;
            motion.momentum();
            props.onMomentumScrollBegin?.(event);
        },
        onMomentumScrollEnd: (event) => {
            const native = event?.nativeEvent;
            const raw = native?.contentOffset?.[coordinate];
            const value = beforeShift(native?.contentSize?.height, raw) ? viewport.scroll : nativeOffset(controls, raw);
            if ((viewport.deferred || suppress) && finite(value) && value !== controls.observed) observe(value);
            motion.settle(value);
            sticky?.settle?.();
            const own =
                !receipt.momentum && receipt.correction !== undefined && abs(raw - receipt.correction) <= epsilon;
            receipt.momentum = false;
            if (own) receipt.correction = undefined;
            else props.onMomentumScrollEnd?.(event);
        },
        onScroll: (event) => {
            const { contentInset, contentOffset, contentSize, layoutMeasurement, timestamp } =
                event.nativeEvent as NativeScrollEvent & { timestamp?: number };
            const raw = contentOffset[coordinate];
            // A custom scroll host can deliver an old event after the destination has mounted.
            // Keep forwarding it, but don't replace the visible rows with the old window.
            if ((timestamp && timestamp < (receipt.timestamp ?? 0)) || beforeShift(contentSize?.height, raw))
                return onScroll?.(event);
            if (finite(timestamp)) receipt.timestamp = timestamp;
            if (!h && !props.contentInset && !controls.inset) viewport.nativeInset = contentInset?.top;
            if (h && rtl && raw < 0 && !controls.negativeRTL) {
                // Sticky headers and snap offsets use the host's coordinates.
                controls.negativeRTL = true;
                refreshCoordinates();
            }
            const value = nativeOffset(controls, raw, contentSize?.width);
            sticky?.scroll?.(raw);
            // AppKit can echo the rounded pre-resize offset before a change in row heights takes effect.
            const idle = !controls.active && !controls.moving;
            const oldOffset =
                macos &&
                receipt.awaiting &&
                idle &&
                controls.observed !== undefined &&
                abs(value - controls.observed) <= epsilon;
            if (controls.enabled && finite(value)) controls.observed = value;
            // Fabric may deliver the old scroll receipt before the resized host's onLayout.
            if (placing && abs(value - viewport.scroll) < 1) readHostLayout();
            // UIKit can follow the opening resize before the layout effect issues its correction.
            if (
                followNativeEnd &&
                idle &&
                abs(value - viewport.scroll) < 1 &&
                abs(layoutMeasurement?.height - viewport.height) < 1 &&
                abs(contentSize?.height - viewport.frame.total) < 1
            )
                hostPosition.offset = viewport.scroll;
            const settling = motion.scroll(value, event);
            // Only wait for a resize correction if placement will actually write it.
            const pendingInitial =
                viewport.landing?.initial && abs(hostPosition.offset - viewport.scroll) >= placementTolerance;
            // Do not add a rounded half-pixel to the logical anchor on every prepend.
            const tolerance = receipt.awaiting && !controls.active ? epsilon / 2 : placementTolerance;
            receipt.awaiting = false;
            if (
                finite(value) &&
                !settling &&
                !oldOffset &&
                !acknowledge(controls, value, epsilon, contentSize?.[axis]) &&
                (abs(value - viewport.scroll) > tolerance
                    ? controls.active || (!pendingInitial && abs(value - hostPosition.offset) > tolerance)
                    : // A window reported before a write landed can still hold the rows at the old offset.
                      viewport.sample && abs(value - viewport.sample.offset) > 1)
            ) {
                const scrollFrame = viewport.frame;
                observe(value, contentSize?.[axis], timestamp);
                if (onScroll && viewport.frame !== scrollFrame && observesRange) controls.events.commit();
            }
            onScroll?.(event);
        },
        onScrollBeginDrag: (event) => {
            receipt.correction = undefined;
            checkAnchor();
            motion.drag();
            props.onScrollBeginDrag?.(event);
        },
        onScrollEndDrag: (event) => {
            const native = event.nativeEvent;
            const value = native?.contentOffset?.[coordinate];
            if (
                !beforeShift(native?.contentSize?.height, value) &&
                controls.active &&
                finite(value) &&
                value !== controls.observed
            ) {
                controls.observed = nativeOffset(controls, value);
                observe(controls.observed);
            }
            motion.release();
            props.onScrollEndDrag?.(event);
        },
        onScrollToTop: (event) => {
            motion.toTop();
            props.onScrollToTop?.(event);
        },
        ref: host,
        refreshControl: refresh ? (
            refreshPadding > 0 ? (
                cloneElement(refresh, {
                    progressViewOffset: (refresh.props.progressViewOffset ?? 0) + refreshPadding,
                })
            ) : (
                refresh
            )
        ) : props.onRefresh ? (
            <RefreshControl
                onRefresh={props.onRefresh}
                progressViewOffset={(props.progressViewOffset ?? 0) + refreshPadding}
                refreshing={!!props.refreshing}
            />
        ) : undefined,
        removeClippedSubviews: false,
        scrollEventThrottle: 0,
        snapToOffsets: controls.snapOffsets(props.snapToIndices) ?? props.snapToOffsets,
    };
    if (suppress) scrollProps.onScroll = undefined;
    return provide(
        renderScrollComponent ? (
            <CustomScroll options={scrollProps} render={renderScrollComponent} />
        ) : (
            <ScrollView {...scrollProps} />
        ),
    );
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
