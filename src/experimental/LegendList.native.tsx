/** @jsxRuntime automatic */
import * as React from "react";
import type {
    LayoutChangeEvent,
    NativeScrollEvent,
    NativeSyntheticEvent,
    ScrollViewProps,
    ViewStyle,
} from "react-native";

import type { SynchronousScrollAdapter, SynchronousScrollControllerProps } from "@/types.base";
import type { Controls } from "./Controls";
import { cancelFrame, timestamp as currentTime } from "./clock";
import { listLength } from "./Geometry";
import { abs, finite, max, min } from "./math";
import { ReactNative } from "./nativeHost";
import { acknowledge, expectOffset, nativeMotion } from "./nativeMotion";
import { type Pin, type StickyDriver, stickyShift, stickyTranslation, useNativeSticky } from "./nativeSticky";
import { Position, type PositionComponent } from "./Position.native";
import { cloneElement, memo, useCallback, useLayoutEffect, useMemo, useReducer, useRef, useState } from "./reactHooks";
import { Commit, Line, Pool, type Signal, useListener } from "./slots";
import { endHeld, markerTranslation, nativeOffset, scrollTo } from "./window.native";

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
    useContentGap,
    useScrollCallback,
    useViewport,
} from "./useViewport";
import { bottomAlignedIndex, columnGap, type Frame, type Row, stickyTravel } from "./Viewport";
import { normalizeProps, sameValues } from "./validation";

// Keep Platform.OS visible to Metro in both CommonJS and ES modules.
const Platform = ReactNative.Platform;

type NativeWindow = Parameters<NonNullable<SynchronousScrollControllerProps["onWindow"]>>[0];

type Props<T> = ListProps<T> &
    Omit<ScrollViewProps, keyof ListProps<T> | "children"> & {
        synchronous?: SynchronousScrollAdapter;
        positionComponentInternal?: PositionComponent;
        animatedPropsInternal?: unknown;
        contentExtentComponentInternal?: React.ComponentType<React.PropsWithChildren<{ committedSize: number }>>;
    };

type NativeView = React.ComponentRef<typeof ReactNative.View>;
type NativeScroller = React.ComponentRef<typeof ReactNative.ScrollView>;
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

function position(h: boolean | undefined, offset: number): Mutable<ViewStyle> {
    return h
        ? { flexDirection: "row", height: "100%", position: "absolute", start: offset, top: 0 }
        : { position: "absolute", top: offset, width: "100%" };
}

// AppKit ignores layer translations for accessibility. The optional native row
// adds the block to its frame after Yoga has laid out the subtree near zero.
type BlockView = React.ComponentType<React.ComponentPropsWithRef<typeof ReactNative.View> & { blockOffset: number }>;
type MacNative = { NativeComponentRegistry: { get(name: string, config: () => object): BlockView } };
let macRow: BlockView | false | undefined;

type LineProps = Omit<React.ComponentProps<typeof ReactNative.View>, "style"> & { style: Mutable<ViewStyle> };
function lineView(props: LineProps, ref: React.Ref<NativeView>, style = props.style) {
    const top = style.top;
    if (finite(top) && top >= 2 ** 22) {
        const low = top % 2 ** 22;
        const block = top - low;
        if (ReactNative.Platform.OS === "ios") {
            style.top = low;
            style.transform = [{ translateY: block }];
        }
        if (Platform.OS === "macos") {
            if (macRow === undefined) {
                const name = "LegendListRowBlock";
                // A Fabric-only view has no legacy view manager to supply its prop config.
                macRow =
                    ReactNative.UIManager.hasViewManagerConfig(name) &&
                    (ReactNative as unknown as MacNative).NativeComponentRegistry.get(name, () => ({
                        uiViewClassName: name,
                        validAttributes: { blockOffset: true },
                    }));
            }
            const Block = macRow;
            if (Block) {
                style.top = low;
                return <Block {...props} blockOffset={block} ref={ref} style={style} />;
            }
        }
    }
    return <ReactNative.View {...props} ref={ref} style={style} />;
}

type NativeProps<T> = Pick<ReturnType<typeof useViewport<T>>, "cell" | "controls"> & {
    signal?: Signal<T>;
    outer: number;
    rounding?: number;
    row: Row<T>;
    clipItemOverflow?: Props<T>["clipItemOverflow"];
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
    attributes,
    signal,
    origin,
    outer,
    rounding,
    refView,
}: {
    attributes: LineProps;
    signal: Signal<T>;
    origin: number;
    outer: number;
    rounding?: number;
    refView: React.Ref<NativeView>;
}) {
    const [top = 0, move] = useState(signal.top);
    // Setting an unchanged position on mount can cost a commit.
    useListener(signal, "move", move, () => signal.top !== top && move(signal.top));
    const fromEnd = top < 0;
    const y = origin + top + (fromEnd ? outer : 0);
    const offset = rounding ? Math.round(y * rounding) / rounding : y;
    const style: ViewStyle = fromEnd
        ? { ...attributes.style, marginTop: offset, top: "100%" }
        : { ...attributes.style, top: offset };
    return lineView(attributes, refView, style);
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
        ready,
        backdrop,
        custom,
        top,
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
        [index, fixed],
    );
    // The last curve committed to this animated view.
    const previous = useRef<{ pin: Pin; shift: number }>(undefined);
    const animated = driver && "offset" in driver ? driver : undefined;
    const curve = useMemo(() => {
        if (!animated) return;
        const pin: Pin = { distance: travel!, release, reverseOrigin, start: pinStart! };
        const shift = stickyShift(previous.current, pin, animated.current(), controls.active, controls.moving);
        return { pin, shift, translation: stickyTranslation(animated.offset, pin) };
    }, [animated, pinStart, travel, release, reverseOrigin]);
    useLayoutEffect(() => {
        if (previous.current && curve && previous.current !== curve) animated!.refresh();
        previous.current = curve;
        if (signal) signal.pin = curve?.pin;
    }, [signal, curve]);
    const style = position(h, top + (curve?.shift ?? 0));
    if (!h) {
        style.start = props.start;
        style.width = props.size;
    }
    if (inferCross) style[cross] = undefined;
    if (!ready) style.opacity = 0;
    if (sticky) style.zIndex = index + 1000;
    const clip = props.clipItemOverflow ?? true;
    if (clip && !sticky && !custom && row.item !== undefined && (clip === true || clip(row.item, index))) {
        style.overflow = "hidden";
    }
    const cell = props.cell(row, identity, props.separator);
    const children = backdrop ? (
        <>
            <ReactNative.View style={{ inset: 0, pointerEvents: "none", position: "absolute" }}>
                {component(backdrop)}
            </ReactNative.View>
            {cell}
        </>
    ) : (
        cell
    );
    const attributes = {
        children,
        collapsable: false,
        // A pinned header can be far from its inline row. The marker carries its row layer position.
        nativeID: props.synchronous ? `legend-list-sync-row:${index}${sticky ? `:${top}` : ""}` : undefined,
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
        // A pinned header floats over other rows. Its content decides what takes their touches.
        pointerEvents: sticky ? ("box-none" as const) : undefined,
        style,
    };
    if (sticky && driver && "Header" in driver) {
        const { Header } = driver;
        const limit = min(max(0, travel), 2 ** 53 - 1);
        return <Header {...attributes} ref={refView} stickyLimit={limit} stickyStart={pinStart} />;
    }
    if (curve) {
        const axisKey = h ? "translateX" : "translateY";
        const correction = curve.shift ? [{ [axisKey]: -curve.shift }] : [];
        // During a gesture Fabric can commit a stale JS transform over the native animation.
        // Commit only the layout correction until the native driver pins the row again.
        return (
            <ReactNative.Animated.View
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
                component={custom}
                horizontal={h}
                id={row.slot}
                refView={refView}
                value={{
                    active: props.active,
                    identity,
                    position: top,
                    ready,
                    state: { layoutAdjustmentEpoch: props.epoch, scrollingTo: props.moving },
                }}
            />
        );
    if (signal)
        return (
            <PlacedView
                attributes={attributes}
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
    }, [measure]);
    return null;
}

type Receipt = {
    awaiting?: boolean;
    // Runs when native stops reporting after an end write.
    check?: ReturnType<typeof setTimeout>;
    confirm?: boolean;
    correction?: number;
    // An end write that native has yet to report.
    end?: number;
    expires: number;
    // The end that the list held last.
    goal?: number;
    momentum?: boolean;
    mounted?: number;
    reach: number;
    // The end that a check has written again.
    retried?: number;
    timestamp?: number;
};

// Native can report older offsets before it applies an end write. Android can also apply the write after a later
// commit that moves the anchor, and lose that move. The reader has not left the end in either case.
function confirmEnd<T>(
    receipt: Receipt,
    owner: Controls<T>,
    value: number,
    write: (offset: number, controls: Controls<T>) => void,
) {
    if (receipt.end === undefined && receipt.check === undefined) return;
    const { view } = owner;
    clearTimeout(receipt.check);
    receipt.check = undefined;
    // An inset or an `on` option can move the end without the list following it.
    const wanted = () =>
        !owner.active &&
        !owner.moving &&
        !!owner.props.maintainScrollAtEnd &&
        view.intent !== false &&
        !endHeld(view) &&
        (view.atEnd || abs(view.endOffset - receipt.goal!) <= 1);
    if (!wanted() || (receipt.end !== undefined && currentTime() > receipt.expires)) {
        receipt.end = undefined;
        return;
    }
    receipt.check = setTimeout(() => {
        receipt.check = receipt.end = undefined;
        if (!wanted() || !view.followingEnd || abs(view.endOffset - value) <= 1) return;
        receipt.retried = view.endOffset;
        owner.motion?.toEnd?.(write);
    }, 100);
}

function List<T>(inputProps: Props<T>, ref: React.ForwardedRef<Handle>) {
    const ios = ReactNative.Platform.OS === "ios";
    const android = ReactNative.Platform.OS === "android";
    const macos = Platform.OS === "macos";
    const normalized = normalizeProps(inputProps);
    const host = useRef<NativeScroller>(null);
    const { horizontal: h, ItemSeparatorComponent: Separator } = normalized;
    const content = ReactNative.StyleSheet.flatten(normalized.contentContainerStyle);
    const { props, spacing } = useContentGap(normalized, content);
    const rtl = props.rtl ?? ReactNative.I18nManager?.isRTL;
    const axis = h ? "width" : "height";
    const coordinate = h ? "x" : "y";
    const { before, after, padding } = contentPadding(
        content,
        h,
        rtl,
        content?.paddingHorizontal,
        content?.paddingVertical,
    );
    const isOverlay = (style: Props<T>["ListHeaderComponentStyle"]) =>
        (ReactNative.StyleSheet.flatten(style) as ViewStyle | undefined)?.position === "absolute";
    const headerOverlay = isOverlay(props.ListHeaderComponentStyle);
    const footerOverlay = isOverlay(props.ListFooterComponentStyle);
    // Fabric reports momentum end for instant corrections as well as gestures.
    const [receipt] = useState<Receipt>(() => ({ expires: 0, reach: 0 }));
    const write = useCallback((offset: number, owner: Controls<T>) => {
        // The reveal supplies this offset. A queued command could run again after the measured rows mount.
        if (reservation?.pending) return expectOffset(owner, offset);
        if (ios && !owner.active) owner.view.held?.receipts?.record(hostPosition.offset);
        receipt.awaiting = true;
        const following = !macos && !owner.active && !!owner.props.maintainScrollAtEnd && owner.view.atEnd;
        // A check for an earlier report cannot tell where this write lands.
        if (!owner.moving) {
            clearTimeout(receipt.check);
            receipt.check = undefined;
        }
        if (offset !== receipt.retried) receipt.retried = undefined;
        receipt.end = following && receipt.retried === undefined ? offset : undefined;
        receipt.goal = offset;
        // A busy Android phone can take seconds to report a write.
        receipt.expires = currentTime() + (android ? 4000 : 500);
        // Measurement can move the anchor again after UIKit has ended deceleration.
        receipt.correction =
            !owner.moving && (owner.active || owner.view.frame.correction === offset) ? offset : undefined;
        if (owner.motion?.write) return owner.motion.write(offset);
        if (host.current) expectOffset(owner, offset);
        scrollTo(owner, offset);
    }, []);
    const columns = props.numColumns ?? 1;
    const adapter = !h && columns === 1 ? props.synchronous : undefined;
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
    const anchored = props.initialScrollAtEnd || props.initialScrollIndex != null;
    const knownInset = props.initialContentInsetEndInternal !== undefined;
    // Android clamps offsets to the previous height. Reserve space until reveal.
    const [reservation] = useState(() => {
        if (!android || h || (renderScrollComponent && !knownInset)) return;
        const index = bottomAlignedIndex(props.initialScrollIndex);
        if (
            nativeWindow &&
            !props.showImmediately &&
            !props.anchoredEndSpace &&
            index !== undefined &&
            index === listLength(props) - 1
        )
            return { end: false, pending: true };
        if (props.initialScrollAtEnd) return { end: true, pending: true };
    });
    const [revealed, reveal] = useReducer(
        () => true,
        !!((props.showImmediately && !reservation) || (getFixedItemSize && !ios && !android) || !anchored),
    );
    // An empty Android list shows its header and placeholder. It opens when its first rows arrive.
    const unfilled = reservation?.end && !revealed && !props.children && !listLength(props);
    const lateRef = useRef(unfilled);
    if (unfilled) lateRef.current = true;
    const late = lateRef.current;
    const visible = revealed || unfilled;
    const placing = ios && !visible;
    const reserving = !!reservation && !visible;
    // Android can clamp the reveal offset to the very first layout, before any rows exist.
    const gridEstimate =
        reserving && columns > 1
            ? Math.ceil(listLength(props) / (props.overrideItemLayout ? 1 : columns)) * (props.estimatedItemSize ?? 100)
            : 0;
    const fillsFromEnd =
        (reserving && reservation.end) || (placing && !h && !nativeWindow && !!props.initialScrollAtEnd);
    // A measured opening can move away from the seed before iOS confirms its offset.
    // Fixed Android openings also need scroll samples to confirm placement.
    const suppress =
        nativeWindow &&
        !placing &&
        (visible || !getFixedItemSize) &&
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
    const readAnchor = useCallback(
        (): boolean =>
            controls.ref.getScrollResponder()?.props?.maintainVisibleContentPosition?.minIndexForVisible === 0,
        [],
    );
    // The anchor has to mount before an Android opening is revealed, which can come before the first onLayout.
    const [forwarded, setForwarded] = useState<(() => boolean) | undefined>(() =>
        reservation ? readAnchor : undefined,
    );
    const nativeAnchor = wrapped ? forwarded : anchor;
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
        placeholder,
        ready,
        stream,
    } = useViewport(
        props,
        ref,
        write,
        Controller && macos ? "macos" : !!Controller,
        host,
        before,
        after,
        () => ReactNative.Dimensions.get("window")[axis],
        {
            fillsFromEnd,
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
        if (!wrapped) return;
        const enabled = readAnchor();
        setForwarded(() => (enabled ? readAnchor : undefined));
    };
    const ratio = ReactNative.PixelRatio.get();
    const epsilon = 1 / ratio + 0.01;
    const [headerSize, footerSize] = useMemo(
        () =>
            [setHeader, setFooter].map((setSize) => {
                // An end-aligned footer moves when its size changes, and a fractional size can snap one
                // pixel smaller or larger depending on position. Keep the larger one so it settles.
                const tolerance = props.alignItemsAtEnd && setSize === setFooter ? epsilon : 0;
                const accept = (size: number) =>
                    setSize((last) => (last! > size && last! - size <= tolerance ? last : size));
                return {
                    onLayout: (event: LayoutChangeEvent) => accept(event.nativeEvent.layout[axis]),
                    ref: (node: NativeView | null) => measureNow(node, (width, height) => accept(h ? width : height)),
                };
            }),
        [h, epsilon, props.alignItemsAtEnd],
    );
    const [placement] = useState(() => {
        const value =
            (anchored ? undefined : props.initialScrollOffset) ??
            (viewport.height && viewport.scroll ? nativeOffset(controls, viewport.scroll) : undefined) ??
            (ios && !h && !anchored && props.contentInset?.top && props.contentInset.top > 0
                ? -props.contentInset.top
                : undefined);
        const seed = value === undefined ? undefined : { x: 0, y: 0, [coordinate]: value };
        return { offset: reserving ? undefined : seed, seed };
    });
    const onScroll = useScrollCallback(props.onScroll, props.scrollEventThrottle);
    const [coordinateEpoch, refreshCoordinates] = useReducer((n: number) => n + 1, 0);
    const generation = frame.generation;
    // iOS tracks measurements until reveal. Android applies the offset once, on reveal.
    let mountOffset = placement.offset;
    if ((placing && !h && generation) || (reservation && revealed && !late && !mountOffset)) {
        // React Native truncates contentOffset but rounds scroll commands.
        const y = reservation?.pending ? (Math.round(viewport.scroll * ratio) + 0.25) / ratio : viewport.scroll;
        mountOffset = { x: 0, y };
    }
    const motion = useMemo(() => nativeMotion(controls, !!h, reservation), [h]);
    const waitingForRows = ready && reserving && (viewport.filling || viewport.needsRows(reservation.end));
    // Android applies an offset before the layout of the same frame, so a mounted scroll view would clamp it to
    // the empty content. It follows the anchor after layout. The command corrects it once the rows have mounted.
    const open = () => {
        reveal();
        if (!late) return;
        hostPosition.offset = controls.observed = min(controls.observed ?? 0, max(0, viewport.endOffset));
        viewport.shift += viewport.scroll - hostPosition.offset;
        motion.mountedSize(0);
        motion.write(viewport.scroll);
    };
    useLayoutEffect(() => {
        if (visible || !ready) return;
        if (waitingForRows) {
            // A detached row can miss its measurement. Never leave the list hidden.
            const timer = setTimeout(open, 450);
            return () => clearTimeout(timer);
        }
        if (reserving) return open();
        // A followed end can still receive the old screen-sized offset after the host shrinks.
        const retargeted = opening?.follow && props.initialScrollAtEnd && placement.seed?.y !== viewport.scroll;
        // Android can drop the first write while it mounts the content view, so fixed rows still wait.
        const needsOffset = android && (viewport.scroll !== 0 || nativeOffset(controls, 0) !== 0);
        if (!retargeted && !needsOffset && frame.rows.length && frame.rows.every((row) => row.fixed)) return reveal();
        return motion.waitForInitial(reveal, placement.seed?.[coordinate]);
    }, [motion, visible, ready, waitingForRows]);
    useLayoutEffect(() => {
        // A timed-out end fill still needs a normal window around the unmeasured row.
        if (!fillsFromEnd && viewport.filling) {
            viewport.filling = false;
            publish(viewport.relayout());
        }
    }, [fillsFromEnd]);
    useLayoutEffect(motion.mount, [motion]);
    useLayoutEffect(
        () => () => {
            clearTimeout(receipt.check);
            receipt.check = receipt.end = undefined;
        },
        [],
    );

    useLayoutEffect(() => {
        if (!nativeWindow) return;
        const update = () => setSampled(controls.moving || !!controls.events.observers);
        controls.sampling = update;
        update();
        return () => {
            controls.sampling = undefined;
        };
    }, [nativeWindow]);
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
        const resample = () => {
            // UIKit can still report the old offset while the write is in flight.
            if (receipt.awaiting && !receipt.confirm) return;
            const live = readOffset();
            if (live === undefined || abs(live - (viewport.sample?.offset ?? viewport.scroll)) <= 1) return;
            viewport.sample = { ...(viewport.sample ?? sampleAt(live)), offset: live };
        };
        const release = () => publish(viewport.update({ generation, prepare: null }));
        // A confirmation is in host coordinates. The layout effect will apply any pending shift once.
        const confirm = (offset: number) => {
            controls.observed = offset;
            hostPosition.offset = viewport.scroll - (viewport.shift - hostPosition.shift);
        };
        return [
            function attachController() {
                if (!Controller) return;
                active = true;
                if (readOffsetRef) viewport.resample = resample;
                return () => {
                    active = false;
                    viewport.resample = undefined;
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
                    const confirmed = receipt.confirm;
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
                onWindow(request: NativeWindow & { epoch?: number }) {
                    if (Platform.OS === "macos") {
                        // Refill at the last observed position before coasting, without confirming a new offset.
                        if (
                            !active ||
                            controls.moving ||
                            request.epoch !== generation ||
                            abs(request.viewport - viewport.height) >= 1
                        )
                            return;
                        const shown = viewport.frame;
                        const next = viewport.update({ generation, window: undefined });
                        if (next !== shown) publish(next);
                        return;
                    }
                    const { currentOffset } = request;
                    if (
                        !active ||
                        !receipt.reach ||
                        controls.moving ||
                        !finite(currentOffset) ||
                        staleOffset(request.content, currentOffset) ||
                        abs(request.viewport - viewport.height) >= 1
                    )
                        return;
                    const shown = viewport.frame;
                    // A second swipe can overtake an event queued on the JS thread.
                    const at = readOffset() ?? currentOffset;
                    // Keep the actual viewport as well as the requested buffer.
                    const step = request.offset - currentOffset;
                    const travel = at - currentOffset;
                    const window = {
                        ...request,
                        after: max(0, request.after + step - max(0, travel)),
                        before: max(0, request.before - step + min(0, travel)),
                        generation,
                        offset: at,
                    };
                    const next = viewport.update({ confirm: receipt.confirm, generation, window });
                    if (receipt.confirm && viewport.sample === window) confirm(at);
                    if (next !== shown) publish(next);
                },
                readOffsetRef,
                resolveScrollTagRef: { current: null as (() => void) | null },
            },
        ] as const;
    }, [generation, Controller, nativeWindow]);
    useLayoutEffect(attach, [attach]);

    const { resolveScrollTagRef } = preparation;
    useLayoutEffect(() => {
        if (reserving) viewport.nativeSize = reservedExtent(frame.total || gridEstimate);
        placement.offset = mountOffset;
        if (visible && reservation?.pending) {
            if (reservation.end) viewport.openedAtEnd = viewport.atEnd;
            receipt.awaiting = true;
            reservation.pending = false;
        }
        receipt.confirm = suppress;
        receipt.reach = windowDistance;
        resolveScrollTagRef.current?.();
    });

    const followEnd = (shown: Frame<T>) => {
        if (shown !== viewport.frame || !viewport.queuedEnd || endHeld(viewport)) return;
        const ticket = requestAnimationFrame(() => {
            if (!viewport.queuedEnd || endHeld(viewport)) return;
            viewport.queuedEnd = false;
            motion.toEnd(write);
        });
        return () => cancelFrame(ticket);
    };
    useLayoutEffect(() => (stream.ran !== frame ? followEnd(frame) : undefined), [frame]);

    // At large offsets Fabric subtracts rounded float coordinates to measure Android rows.
    const isDistant = () => android && viewport.scroll >= 2 ** 18;
    const distant = isDistant();
    const rowEpsilon = max(epsilon, distant ? 0.5 : 0);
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
                if (
                    !row.fixed &&
                    (all ||
                        pending.has(row.key) ||
                        (!requested && (attached.has(row.index) || viewport.geometry.needsSize(row))))
                )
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
        [h, rowEpsilon, slots],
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
    const declared = h && ReactNative.StyleSheet.flatten(props.style)?.height;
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
        [padding, resize, declared, epsilon],
    );
    const readHostLayout = useCallback(() => {
        measureNow(controls.ref.getAnimatableRef(), (width, height) => {
            if (
                width > 0 &&
                height > 0 &&
                !(macos && (h ? width : height) > ReactNative.Dimensions.get("window")[axis] + 1)
            )
                layout(width, height);
        });
    }, [layout]);
    useLayoutEffect(readHostLayout, [readHostLayout]);
    // Keep recycled native views in their original slots as the visible range moves.
    const needsHeader = !!Controller && !!props.stickyHeaderIndices?.length;
    const Header = useMemo(() => (needsHeader ? adapter?.getStickyHeader?.() : undefined), [needsHeader, adapter]);
    const sticky = useNativeSticky(controls, host, coordinate, refreshCoordinates, Header);
    const Extent = !h && props.contentExtentComponentInternal;
    // Until the scroll view applies its inset, the layer owns the entire gap, including anchored blank space.
    const pendingInset = knownInset && controls.inset === undefined;
    const outer = () =>
        (viewport.inputs?.outside ?? 0) + (props.anchoredEndSpaceOwnerInternal === "scroll" ? viewport.trailing : 0);
    // The percentage resolves against the row layer. Insets outside it belong in the offset.
    // The total always includes the outer space, so a new total alone never moves the origin.
    const origin = viewport.leading;
    const rowOuter = props.alignItemsAtEnd && !pendingInset ? outer() : 0;
    const multi = columns > 1;
    const gap = columnGap(props.columnWrapperStyle);
    // Columns share the row layer, which is inside the content padding.
    const available = max(0, (viewport.inputs?.cross ?? 0) - padding);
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
                <ReactNative.View
                    onLayout={
                        index === viewport.frame.rows[0]?.index
                            ? (event) => setSeparator(event.nativeEvent.layout[axis])
                            : undefined
                    }
                >
                    {/* Retain createElement's defaultProps handling for user separators. */}
                    {React.createElement(Separator, { leadingItem: item })}
                </ReactNative.View>
            )),
        [Separator, axis],
    );
    const renderRow = useCallback(
        (row: Row<T>) => {
            const following = viewport.headers?.next.get(row.index);
            const driver = following === undefined ? undefined : sticky;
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
            const exit = driver && viewport.geometry.size(row.index) + max(0, inset);
            return (
                <NativeRow
                    active={!!custom && controls.active}
                    attached={attached}
                    backdrop={following === undefined ? undefined : props.stickyHeaderConfig?.backdropComponent}
                    cell={cell}
                    clipItemOverflow={props.clipItemOverflow}
                    controls={controls}
                    custom={custom}
                    driver={driver}
                    epoch={driver ? coordinateEpoch : epoch}
                    epsilon={rowEpsilon}
                    h={!!h}
                    inferCross={controls.inferCross && !multi}
                    key={props.recycleItems && !(driver && "offset" in driver) ? row.type : row.key}
                    // Fabric can keep the old native transform when an Animated header changes identity.
                    moving={!!custom && controls.moving}
                    outer={rowOuter}
                    pinStart={driver ? pin - inset : undefined}
                    ready={!hideUntilMeasured || !viewport.geometry.needsSize(row)}
                    release={exit ? travel! + exit : undefined}
                    reverseOrigin={driver && reverseOrigin}
                    rounding={distant ? ratio : undefined}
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
            viewport.leading,
            rowOuter,
            slots,
            viewport.headers,
            sticky,
            coordinateEpoch,
            reverseOrigin,
            h,
            custom,
            custom && controls.active,
            epoch,
            custom && controls.moving,
            cell,
            props.clipItemOverflow,
            props.stickyHeaderConfig?.backdropComponent,
            props.stickyHeaderConfig?.offset,
            hideUntilMeasured,
            distant,
            ratio,
            controls.inferCross,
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
    const shapeOf = (next: Frame<T>) => [
        // The controller tags each window with the current generation, including cache resets.
        Controller && next.generation,
        (followNativeEnd || reverseOrigin !== undefined) && next.total,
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
        size: typeof headerSize,
    ) {
        return (
            child && (
                <ReactNative.View
                    {...(!overlay && size)}
                    style={[!overlay && !placeholder && position(h, offset), style]}
                >
                    {component(child)}
                </ReactNative.View>
            )
        );
    }
    const pool = slots && <Pool render={renderRow} slots={slots} />;
    const header = edge(props.ListHeaderComponent, props.ListHeaderComponentStyle, headerOverlay, before, headerSize);
    const footer = component(props.ListFooterComponent);
    const layer = (
        <Commit frame={frame} outdated={outdated} run={run} same={same} stream={stream}>
            {(shown, hold) => {
                const contentSize = max(0, shown.total - outer());
                const extent = reserving
                    ? reservedExtent(shown.total || gridEstimate)
                    : pendingInset
                      ? shown.total
                      : contentSize;
                const markRows = layerID && !h && extent !== viewport.geometry.total;
                const rows = (
                    <ReactNative.View
                        nativeID={markRows ? undefined : layerID}
                        onLayout={remeasure}
                        style={{
                            ...(h && { flexDirection: "row" }),
                            ...(placeholder
                                ? {
                                      flexGrow: 1,
                                      justifyContent: props.alignItemsAtEnd ? "flex-end" : content?.justifyContent,
                                  }
                                : { [axis]: extent }),
                            opacity: visible ? 1 : 0,
                            [h ? "minHeight" : "minWidth"]: controls.intrinsic,
                            direction: rtl ? "rtl" : "ltr",
                        }}
                    >
                        {markRows && (
                            <ReactNative.View
                                nativeID={layerID}
                                pointerEvents="none"
                                style={{ ...position(false, origin), height: viewport.geometry.total }}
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
                        <MeasureRequests controls={controls} measure={measure} pending={pending} />
                        {header}
                        {placeholder}
                        {edge(
                            footer,
                            props.ListFooterComponentStyle,
                            footerOverlay,
                            origin + viewport.geometry.total,
                            footerSize,
                        )}
                    </ReactNative.View>
                );
                return (
                    <>
                        {nativeAnchor && (
                            <ReactNative.View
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
                        {/* Keep both the reservation and the temporary gap out of the keyboard wrapper’s minimum. */}
                        {Extent ? <Extent committedSize={reserving ? 0 : contentSize}>{rows}</Extent> : rows}
                    </>
                );
            }}
        </Commit>
    );
    const refresh = props.refreshControl as React.ReactElement<{ progressViewOffset?: number }> | undefined;
    const refreshPadding = topPadding(ReactNative.StyleSheet.flatten(props.style)) + topPadding(content);
    // An event sent before Fabric mounts shifted rows still has the old offset and content height.
    // Keep forwarding callbacks, but don't move the rows back for it.
    const staleOffset = (size: number | undefined, offset: number) => {
        const { beforeShift: prior, shiftFrom: from, scroll } = viewport;
        if (viewport.deferred && viewport.shift !== hostPosition.shift) return true;
        // Native keeps end insets outside contentSize, but the total includes them.
        const total = viewport.frame.total - outer();
        // A separate resize may already have changed the reported height. Compare it with both extents.
        if (
            prior &&
            size &&
            abs(total - size) > max(epsilon, abs(size - prior)) &&
            (from === undefined || abs(offset - from) < abs(scroll - from) / 2)
        )
            return true;
        viewport.beforeShift = undefined;
        // Masonry is vertical, so its correction receipts are already in host coordinates.
        return !controls.active && !controls.moving && viewport.held?.receipts?.stale(offset, scroll, epsilon);
    };
    // Take the offset where motion ended, unless Fabric has yet to mount shifted rows.
    const finish = (event: NativeSyntheticEvent<NativeScrollEvent> | undefined, moving: unknown) => {
        const native = event?.nativeEvent;
        const raw = native?.contentOffset?.[coordinate] as number;
        if (staleOffset(native?.contentSize?.height, raw)) return viewport.scroll;
        const value = nativeOffset(controls, raw, native?.contentSize?.width);
        if (!finite(value)) return;
        if (moving && value !== controls.observed) {
            controls.observed = value;
            observe(value);
        }
        return value;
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
                                      pending: placing && ready && !viewport.needsRows(),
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
            placeholder
                ? props.alignItemsAtEnd && { flexGrow: 1 }
                : h
                  ? { paddingEnd: 0, paddingHorizontal: 0, paddingLeft: 0, paddingRight: 0, paddingStart: 0 }
                  : { paddingBottom: 0, paddingTop: 0, paddingVertical: 0 },
        ],
        contentInsetAdjustmentBehavior: "never",
        ...(mountOffset && { contentOffset: mountOffset }),
        maintainVisibleContentPosition: anchor ? { minIndexForVisible: 0 } : undefined,
        nativeID: (Controller && adapter?.getScrollViewNativeID?.(props.nativeID)) ?? props.nativeID,
        onContentSizeChange: (width, height) => {
            motion.mountedSize(h ? width : height);
            if (!reserving) props.onContentSizeChange?.(width, height);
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
            const value = finish(event, viewport.deferred || suppress);
            motion.settle(value);
            sticky?.settle?.();
            const own = !receipt.momentum && abs(value! - receipt.correction!) <= epsilon;
            receipt.momentum = false;
            if (own) receipt.correction = undefined;
            else props.onMomentumScrollEnd?.(event);
        },
        onScroll: suppress
            ? undefined
            : (event) => {
                  const { contentInset, contentOffset, contentSize, layoutMeasurement, timestamp } =
                      event.nativeEvent as NativeScrollEvent & { timestamp?: number };
                  // Keep tracking motion while Fabric mounts a shift. Only the list sees the new coordinates yet.
                  const pendingOffset = viewport.deferred ? viewport.shift - hostPosition.shift : 0;
                  const raw = contentOffset[coordinate] + pendingOffset;
                  // A custom scroll host can deliver an old event after the destination has mounted.
                  // Keep forwarding it, but don't replace the visible rows with the old window.
                  if (
                      (timestamp && timestamp < (receipt.timestamp ?? 0)) ||
                      (!pendingOffset && staleOffset(contentSize?.height, raw))
                  ) {
                      confirmEnd(receipt, controls, nativeOffset(controls, raw, contentSize?.width), write);
                      return onScroll?.(event);
                  }
                  if (finite(timestamp)) receipt.timestamp = timestamp;
                  if (!h && !props.contentInset && !controls.inset) viewport.nativeInset = contentInset?.top;
                  if (h && rtl && raw < 0 && !ios && !controls.reversed) {
                      // Sticky headers and snap offsets use the host's coordinates. iOS always measures
                      // from the far end, so a negative offset there is only a bounce.
                      controls.reversed = true;
                      refreshCoordinates();
                  }
                  const value = nativeOffset(controls, raw, contentSize?.width);
                  sticky?.scroll?.(raw);
                  // AppKit can echo the rounded pre-resize offset before a change in row heights takes effect.
                  const idle = !controls.active && !controls.moving;
                  const oldOffset = macos && receipt.awaiting && idle && abs(value - controls.observed!) <= epsilon;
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
                  if (viewport.atEnd) receipt.goal = viewport.endOffset;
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
                      hostPosition.offset -= pendingOffset;
                      if (onScroll && viewport.frame !== scrollFrame && observesRange) controls.events.commit();
                  }
                  confirmEnd(receipt, controls, value, write);
                  if (receipt.end !== undefined) {
                      viewport.intent = true;
                      if (abs(value - receipt.end) <= epsilon) {
                          const moved = viewport.endOffset - value > 1;
                          // Android reports the write before the anchor moves with the rows of a later commit.
                          receipt.end = moved && android ? viewport.endOffset : undefined;
                      }
                  }
                  onScroll?.(event);
              },
        onScrollBeginDrag: (event) => {
            clearTimeout(receipt.check);
            receipt.check = receipt.correction = receipt.end = undefined;
            checkAnchor();
            viewport.nativeSize = event?.nativeEvent?.contentSize?.[axis] ?? viewport.nativeSize;
            motion.drag();
            props.onScrollBeginDrag?.(event);
        },
        onScrollEndDrag: (event) => {
            finish(event, controls.active);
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
            <ReactNative.RefreshControl
                onRefresh={props.onRefresh}
                progressViewOffset={(props.progressViewOffset ?? 0) + refreshPadding}
                refreshing={!!props.refreshing}
            />
        ) : undefined,
        removeClippedSubviews: false,
        scrollEventThrottle: 0,
        snapToOffsets: controls.snapOffsets(props.snapToIndices) ?? props.snapToOffsets,
    };
    return provide(
        renderScrollComponent ? (
            <CustomScroll options={scrollProps} render={renderScrollComponent} />
        ) : (
            <ReactNative.ScrollView {...scrollProps} />
        ),
    );
}
// The minimum reservation leaves subpixel precision for ordinary lists.
const reservedExtent = (total: number) => max(500_000, 2 * total);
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
