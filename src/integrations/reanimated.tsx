import * as React from "react";
import { type ComponentProps, useCallback } from "react";
import {
    Animated,
    type LayoutChangeEvent,
    type NativeScrollEvent,
    Platform,
    type ScrollViewProps,
    type StyleProp,
    type View,
    type ViewStyle,
} from "react-native";
import Reanimated, {
    executeOnUIRuntimeSync,
    makeMutable,
    runOnUI,
    type SharedValue,
    useAnimatedRef,
    useScrollViewOffset,
} from "react-native-reanimated";

import {
    internal,
    LegendList,
    type LegendListDataSourceProps,
    type LegendListProps,
    type LegendListRef,
    type StickyHeaderConfig,
} from "@legendapp/list/react-native";

const { POSITION_OUT_OF_VIEW, typedMemo, useArr$, useCombinedRef } = internal;
const { peek$, useStateContext } = internal;

type KeysToOmit =
    | "getFixedItemSize"
    | "getItemType"
    | "itemsAreEqual"
    | "ItemSeparatorComponent"
    | "keyExtractor"
    | "onItemSizeChanged"
    | "renderItem";

type PropsBase<ItemT> = LegendListProps<ItemT>;
type AnimatedScrollView = React.ElementRef<typeof Reanimated.ScrollView>;
type ReanimatedScrollViewProps = Omit<ComponentProps<typeof Reanimated.ScrollView>, "ref">;
type ReanimatedScrollRenderProps = ReanimatedScrollViewProps & {
    ref?: React.Ref<AnimatedScrollView>;
};

type ReanimatedLayoutAnimation = ComponentProps<typeof Reanimated.View>["layout"];
const ItemLayoutAnimationContext = React.createContext<ReanimatedLayoutAnimation>(undefined);

export interface AnimatedLegendListSharedValues {
    activeStickyIndex?: SharedValue<number>;
    isAtEnd?: SharedValue<boolean>;
    isAtStart?: SharedValue<boolean>;
    isNearEnd?: SharedValue<boolean>;
    isNearStart?: SharedValue<boolean>;
    isWithinMaintainScrollAtEndThreshold?: SharedValue<boolean>;
    scrollOffset?: SharedValue<number>;
}

interface AnimatedLegendListAdditionalProps {
    animatedProps?: ComponentProps<typeof Reanimated.ScrollView>["animatedProps"];
    refScrollView?: React.Ref<AnimatedScrollView>;
    sharedValues?: AnimatedLegendListSharedValues;
    /**
     * Reanimated layout transition applied to each item container position view.
     * Example: `LinearTransition.duration(280)`.
     */
    itemLayoutAnimation?: ReanimatedLayoutAnimation;
}

export interface AnimatedLegendListPropsBase<ItemT>
    extends Omit<PropsBase<ItemT>, KeysToOmit | "refScrollView">,
        AnimatedLegendListAdditionalProps {}

type ReanimatedScrollBridgeProps = ReanimatedScrollViewProps & {
    forwardedRef?: React.Ref<AnimatedScrollView>;
    scrollOffset?: SharedValue<number>;
    renderScrollComponent?: (props: ReanimatedScrollRenderProps) => React.ReactElement | null;
};

// Let RN own the scrolling surface and its sticky event together. Reanimated
// still handles the caller's animated props and styles.
const ScrollView =
    Platform.OS === "android"
        ? Reanimated.createAnimatedComponent<React.ComponentType<ScrollViewProps>>(Animated.ScrollView)
        : Reanimated.ScrollView;

function CustomScrollComponent({ renderScrollComponent, forwardedRef, ...props }: ReanimatedScrollBridgeProps) {
    return renderScrollComponent!({ ...props, ref: forwardedRef, scrollEventThrottle: 1 });
}

const ReanimatedScrollBridge = typedMemo(function ReanimatedScrollBridgeComponent({
    forwardedRef,
    scrollOffset,
    renderScrollComponent,
    ...props
}: ReanimatedScrollBridgeProps) {
    const animatedScrollRef = useAnimatedRef<AnimatedScrollView>();

    const combinedRef = useCombinedRef<AnimatedScrollView>(animatedScrollRef, forwardedRef);

    // useScrollViewOffset keeps its first target. Remount just the tracker when it changes.
    const ScrollOffsetTracker = React.useMemo(() => {
        if (!scrollOffset) return;
        return function TrackScrollOffset() {
            useScrollViewOffset(animatedScrollRef, scrollOffset);
            return null;
        };
    }, [animatedScrollRef, scrollOffset]);

    return (
        <>
            {ScrollOffsetTracker && <ScrollOffsetTracker />}
            {renderScrollComponent ? (
                <CustomScrollComponent
                    {...props}
                    forwardedRef={combinedRef}
                    renderScrollComponent={renderScrollComponent}
                />
            ) : (
                <ScrollView {...props} ref={combinedRef} />
            )}
        </>
    );
});

interface PositionComponentInternalProps {
    nativeID?: string;
    id: number;
    horizontal: boolean;
    style: StyleProp<ViewStyle>;
    refView: React.RefObject<View | null>;
    onLayout: (event: LayoutChangeEvent) => void;
    stickyHeaderConfig?: StickyHeaderConfig;
    children: React.ReactNode;
}

const ReanimatedPositionView = typedMemo(function ReanimatedPositionViewComponent(
    props: PositionComponentInternalProps,
) {
    const ctx = useStateContext();
    const { id, horizontal, style, refView, children, ...rest } = props;
    const layoutTransition = React.useContext(ItemLayoutAnimationContext);
    const itemKeySignal = `containerItemKey${id}` as const;
    const [positionValue = POSITION_OUT_OF_VIEW, layoutReady = true, scrollActiveOrItemKey] = useArr$([
        `containerPosition${id}`,
        `containerLayoutReady${id}`,
        // Without a transition, track assignments like the regular position view.
        layoutTransition ? "isScrollActive" : itemKeySignal,
    ]);
    const prevItemKeyRef = React.useRef<string | undefined>(undefined);
    let shouldSkipTransitionForRecycleReuse = false;

    if (layoutTransition) {
        const itemKey = peek$(ctx, itemKeySignal);

        shouldSkipTransitionForRecycleReuse =
            itemKey !== undefined && prevItemKeyRef.current !== undefined && prevItemKeyRef.current !== itemKey;
        if (itemKey !== undefined) {
            prevItemKeyRef.current = itemKey;
        }
    } else {
        prevItemKeyRef.current = undefined;
    }

    const previousAdjustment = React.useRef(ctx.state.layoutAdjustmentEpoch);
    const wasAdjusted = previousAdjustment.current !== ctx.state.layoutAdjustmentEpoch;
    previousAdjustment.current = ctx.state.layoutAdjustmentEpoch;
    const shouldSkipLayoutTransition = wasAdjusted || scrollActiveOrItemKey === true || !!ctx.state.scrollingTo;

    // Layout transitions require positional layout props instead of transform.
    // An unmeasured row stays laid out but invisible when hideItemsUntilMeasured is on,
    // matching PositionView on the new architecture.
    const viewStyle = React.useMemo(
        () => [style, horizontal ? { left: positionValue } : { top: positionValue }, !layoutReady && { opacity: 0 }],
        [horizontal, layoutReady, positionValue, style],
    );

    return (
        <Reanimated.View
            layout={shouldSkipTransitionForRecycleReuse || shouldSkipLayoutTransition ? undefined : layoutTransition}
            ref={refView}
            style={viewStyle}
            {...rest}
            pointerEvents={layoutReady ? undefined : "none"}
        >
            {children}
        </Reanimated.View>
    );
});

type LegendListForwardedRefProps<ItemT> = (
    | AnimatedLegendListPropsBase<ItemT>
    | Omit<AnimatedLegendListDataSourceProps<ItemT>, KeysToOmit>
) & {
    /**
     * Internal bridge-only prop used to feed Reanimated animatedProps into LegendList's ScrollView.
     * Not part of the public AnimatedLegendList API.
     */
    animatedPropsInternal?: ComponentProps<typeof Reanimated.ScrollView>["animatedProps"];
    refLegendList: (r: LegendListRef | null) => void;
    /**
     * Internal: comma-joined event props Reanimated replaced with its empty listener.
     * A string keeps the memoized shell's props equal across renders.
     */
    workletEventNamesInternal?: string;
};

type MomentumEventName = "onMomentumScrollBegin" | "onMomentumScrollEnd";
type ScrollWorkletHandler = {
    eventNames: string[];
    worklet: (event: NativeScrollEvent & { eventName: MomentumEventName }) => void;
};

// Reanimated registers native worklet event handlers on the scroll view and passes an empty listener
// down in their place. LegendList would otherwise throttle that no-op on every scroll event.
function useWorkletEventProps(
    props: Record<string, unknown> & AnimatedLegendListAdditionalProps,
    legendList: LegendListRef | null,
) {
    const names: string[] = [];
    let begin: ScrollWorkletHandler | undefined;
    let end: ScrollWorkletHandler | undefined;
    for (const key in props) {
        const handler = (props[key] as { workletEventHandler?: ScrollWorkletHandler } | null | undefined)
            ?.workletEventHandler;
        // Web handlers carry JS listeners, which LegendList must still receive.
        if (handler && !("listeners" in handler)) {
            for (const name of handler.eventNames.length > 0 ? handler.eventNames : [key]) {
                if (name === "onMomentumScrollBegin") begin = handler;
                if (name === "onMomentumScrollEnd") end = handler;
                // A JS handler passed under the same name can win over the placeholder; leave it alone.
                if (typeof props[name] !== "function") {
                    names.push(name);
                }
            }
        }
    }
    // Paced Android commands have no native momentum events. The UI may have
    // already scrolled further than the latest receipt available to JS.
    const jsEndTracksUI =
        typeof props.onMomentumScrollEnd === "function" &&
        (!!props.sharedValues?.scrollOffset || names.includes("onScroll"));
    const paced = Platform.OS === "android" && !!(begin || end || jsEndTracksUI);
    // useScrollViewOffset subscribes in a passive effect. Keep its target stable
    // so a scroll during a caller's layout effect cannot go to a retired value.
    const owned = React.useMemo(() => (paced ? { scrollOffset: makeMutable(0) } : undefined), [paced]);
    const supplied = props.sharedValues?.scrollOffset;
    const offset = owned?.scrollOffset ?? supplied;
    React.useLayoutEffect(() => {
        if (legendList && offset) setSharedValueValue(offset, legendList.getState().scroll);
    }, [legendList, offset]);

    React.useLayoutEffect(() => {
        if (!legendList || !owned || !supplied) return;
        const current = owned.scrollOffset;
        executeOnUIRuntimeSync(() => {
            "worklet";
            supplied.value = current.value;
            current.addListener(0, (value) => {
                supplied.value = value;
            });
        })();
        return () => {
            executeOnUIRuntimeSync(() => {
                "worklet";
                current.removeListener(0);
            })();
        };
    }, [legendList, owned, supplied]);

    const horizontal = !!props.horizontal;
    const onProgrammaticMomentumInternal = React.useMemo(() => {
        if (!offset || !paced) return;
        return (eventName: MomentumEventName, event: NativeScrollEvent, readOffset?: boolean) => {
            const worklet = (eventName === "onMomentumScrollBegin" ? begin : end)?.worklet;
            const axis = horizontal ? "x" : "y";
            if (worklet) {
                runOnUI((receipt: NativeScrollEvent) => {
                    "worklet";
                    const contentOffset = { ...receipt.contentOffset, [axis]: offset.value };
                    worklet({ ...receipt, contentOffset, eventName });
                })(event);
            }
            if (readOffset) {
                const value = offset.value;
                if (value !== event.contentOffset[axis]) {
                    return { ...event, contentOffset: { ...event.contentOffset, [axis]: value } };
                }
            }
        };
    }, [begin, end, horizontal, offset, paced]);
    return {
        onProgrammaticMomentumInternal,
        sharedValues: owned ?? props.sharedValues,
        workletEventNamesInternal: names.length > 0 ? names.join(",") : undefined,
    };
}

function setSharedValueValue<T>(sharedValue: SharedValue<T> | undefined, value: T) {
    if (!sharedValue) {
        return;
    }

    const sharedValueWithMethods = sharedValue as SharedValue<T> & {
        get?: () => T;
        set?: (value: T) => void;
        value: T;
    };

    if (typeof sharedValueWithMethods.set === "function") {
        sharedValueWithMethods.set(value);
    } else {
        sharedValueWithMethods.value = value;
    }
}

function useAnimatedLegendListSharedValuesSync(
    legendList: LegendListRef | null,
    sharedValues: AnimatedLegendListSharedValues | undefined,
) {
    React.useEffect(() => {
        if (!legendList || !sharedValues) {
            return;
        }

        const state = legendList.getState();
        setSharedValueValue(sharedValues.activeStickyIndex, state.activeStickyIndex);
        setSharedValueValue(sharedValues.isAtEnd, state.isAtEnd);
        setSharedValueValue(sharedValues.isAtStart, state.isAtStart);
        setSharedValueValue(sharedValues.isNearEnd, state.isNearEnd);
        setSharedValueValue(sharedValues.isNearStart, state.isNearStart);
        setSharedValueValue(
            sharedValues.isWithinMaintainScrollAtEndThreshold,
            state.isWithinMaintainScrollAtEndThreshold,
        );

        const unsubscribers = [
            sharedValues.activeStickyIndex
                ? state.listen("activeStickyIndex", (value) =>
                      setSharedValueValue(sharedValues.activeStickyIndex, value),
                  )
                : undefined,
            sharedValues.isAtEnd
                ? state.listen("isAtEnd", (value) => setSharedValueValue(sharedValues.isAtEnd, value))
                : undefined,
            sharedValues.isAtStart
                ? state.listen("isAtStart", (value) => setSharedValueValue(sharedValues.isAtStart, value))
                : undefined,
            sharedValues.isNearEnd
                ? state.listen("isNearEnd", (value) => setSharedValueValue(sharedValues.isNearEnd, value))
                : undefined,
            sharedValues.isNearStart
                ? state.listen("isNearStart", (value) => setSharedValueValue(sharedValues.isNearStart, value))
                : undefined,
            sharedValues.isWithinMaintainScrollAtEndThreshold
                ? state.listen("isWithinMaintainScrollAtEndThreshold", (value) =>
                      setSharedValueValue(sharedValues.isWithinMaintainScrollAtEndThreshold, value),
                  )
                : undefined,
        ];

        return () => {
            for (const unsubscribe of unsubscribers) {
                unsubscribe?.();
            }
        };
    }, [legendList, sharedValues]);
}

// A component that receives a ref for the Animated.ScrollView and passes it to the LegendList
const LegendListForwardedRef = typedMemo(
    // biome-ignore lint/nursery/noShadow: const function name shadowing is intentional
    React.forwardRef(function LegendListForwardedRef<ItemT>(
        props: LegendListForwardedRefProps<ItemT>,
        ref: React.Ref<AnimatedScrollView>,
    ) {
        const {
            itemLayoutAnimation,
            refLegendList,
            renderScrollComponent,
            sharedValues,
            workletEventNamesInternal,
            ...rest
        } = props;
        for (const name of workletEventNamesInternal?.split(",") ?? []) {
            delete (rest as Record<string, unknown>)[name];
        }

        const scrollOffset = sharedValues?.scrollOffset;

        const renderScrollComponentForBridge = React.useMemo<ReanimatedScrollBridgeProps["renderScrollComponent"]>(
            () =>
                renderScrollComponent
                    ? (scrollViewProps: ReanimatedScrollRenderProps) =>
                          renderScrollComponent(scrollViewProps as unknown as ScrollViewProps)
                    : undefined,
            [renderScrollComponent],
        );

        const renderReanimatedScrollComponent = useCallback(
            (scrollViewProps: ReanimatedScrollRenderProps) => {
                const { ref: forwardedRef, ...restScrollViewProps } = scrollViewProps;

                return (
                    <ReanimatedScrollBridge
                        {...restScrollViewProps}
                        forwardedRef={forwardedRef}
                        renderScrollComponent={renderScrollComponentForBridge}
                        scrollOffset={scrollOffset}
                    />
                );
            },
            [renderScrollComponentForBridge, scrollOffset],
        );

        // Lists that never animate item layout keep the plain position view. Once enabled, keep the
        // reanimated one so later toggles don't remount rows.
        const hasUsedItemLayoutAnimationRef = React.useRef(false);
        hasUsedItemLayoutAnimationRef.current ||= !!itemLayoutAnimation;

        const legendListProps = {
            ...rest,
            hasItemLayoutAnimationInternal: !!itemLayoutAnimation,
            nativeAnimatedScrollViewInternal: !renderScrollComponent,
            positionComponentInternal: hasUsedItemLayoutAnimationRef.current ? ReanimatedPositionView : undefined,
            renderScrollComponent: renderReanimatedScrollComponent,
        };

        return (
            <ItemLayoutAnimationContext.Provider value={itemLayoutAnimation}>
                <LegendList ref={refLegendList} refScrollView={ref} {...(legendListProps as LegendListProps<ItemT>)} />
            </ItemLayoutAnimationContext.Provider>
        );
    }),
);

const AnimatedLegendListComponent = Reanimated.createAnimatedComponent(LegendListForwardedRef);

type AnimatedLegendListProps<ItemT> = Omit<PropsBase<ItemT>, "refScrollView"> & AnimatedLegendListAdditionalProps;

export type AnimatedLegendListDataSourceProps<ItemT> = Omit<LegendListDataSourceProps<ItemT>, "refScrollView"> &
    AnimatedLegendListAdditionalProps;

type AnimatedLegendListDefinition = {
    <ItemT>(
        props: AnimatedLegendListDataSourceProps<ItemT> & React.RefAttributes<LegendListRef>,
    ): React.ReactElement | null;
    <ItemT>(props: AnimatedLegendListProps<ItemT> & React.RefAttributes<LegendListRef>): React.ReactElement | null;
};

type AnimatedLegendListComponentDefinition = <ItemT>(
    props: LegendListForwardedRefProps<ItemT> & { ref?: React.Ref<AnimatedScrollView> },
) => React.ReactElement | null;

const AnimatedLegendListComponentTyped =
    AnimatedLegendListComponent as unknown as AnimatedLegendListComponentDefinition;

// A component that has the shape of LegendList which passes the ref down as refLegendList
const AnimatedLegendList = typedMemo(
    // biome-ignore lint/nursery/noShadow: const function name shadowing is intentional
    React.forwardRef(function AnimatedLegendList<ItemT>(
        props: AnimatedLegendListProps<ItemT> | AnimatedLegendListDataSourceProps<ItemT>,
        ref: React.Ref<LegendListRef>,
    ) {
        const { refScrollView, ...rest } = props;
        const { animatedProps, sharedValues } = props;

        const [legendList, setLegendList] = React.useState<LegendListRef | null>(null);
        const combinedRef = useCombinedRef<LegendListRef>(
            React.useCallback((instance: LegendListRef | null) => {
                setLegendList((prev) => (prev === instance ? prev : instance));
            }, []),
            ref,
        );
        useAnimatedLegendListSharedValuesSync(legendList, sharedValues);
        const forwardedProps = {
            // Reanimated expands onScroll into placeholders. Apply explicit JS callbacks after it.
            onScroll: rest.onScroll,
            ...rest,
            animatedPropsInternal: animatedProps,
            refLegendList: combinedRef,
            ...useWorkletEventProps(rest, legendList),
        } as LegendListForwardedRefProps<ItemT>;

        return <AnimatedLegendListComponentTyped {...forwardedProps} ref={refScrollView} />;
    }),
) as AnimatedLegendListDefinition;

export { AnimatedLegendList, type AnimatedLegendListProps };
