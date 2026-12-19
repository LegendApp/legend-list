import * as React from "react";
import {
    type ForwardedRef,
    useCallback,
    useEffect,
    useImperativeHandle,
    useLayoutEffect,
    useMemo,
    useRef,
} from "react";

import { ListComponent } from "@/components/ListComponent";
import { SynchronousScroll, useScrollController } from "@/components/SynchronousScroll";
import { devChecks } from "@/components/useDevChecks";
import { resetAdaptiveRender } from "@/core/adaptiveRender";
import {
    handleBootstrapInitialScrollFooterLayout,
    handleBootstrapInitialScrollLayoutChange,
} from "@/core/bootstrapInitialScroll";
import { calculateItemsInView } from "@/core/calculateItemsInView";
import { cancelImperativeScroll, syncScrollActive } from "@/core/cancelImperativeScroll";
import { interruptUserScroll } from "@/core/cancelScroll";
import { checkFinishedScrollFallback } from "@/core/checkFinishedScroll";
import { checkStructuralDataChange } from "@/core/checkStructuralDataChange";
import { commitLayout, finishDataChange, publishViewport } from "@/core/commitLayout";
import { invalidateContainerMeasurements } from "@/core/containerItemMetadata";
import { resetContainerLayoutReady } from "@/core/containerLayoutReady";
import { applyDataSourceMutationBatches } from "@/core/DataSourceMutationCoordinator";
import { observeDataSource } from "@/core/DataSourceObserver";
import { doInitialAllocateContainers } from "@/core/doInitialAllocateContainers";
import { doMaintainScrollAtEnd } from "@/core/doMaintainScrollAtEnd";
import { getEndAlignedViewOffset } from "@/core/endOfContentTarget";
import { clearInitialScrollAnchor, clearPreservedInitialScrollTarget } from "@/core/finishInitialScroll";
import { handleLayout } from "@/core/handleLayout";
import { resolveIndexedData } from "@/core/IndexedData";
import { advanceCurrentInitialScrollSession, resolveInitialScrollOffset } from "@/core/initialScroll";
import { handleInitialScrollDataChange, initializeInitialScrollOnMount } from "@/core/initialScrollLifecycle";
import { restoreItemSizeEstimates, saveItemSizeEstimates } from "@/core/itemSizeCache";
import {
    commitEstimateChange,
    rebuildLayoutStoreExact,
    syncLayoutStoreState,
    syncLayoutStoreStructure,
} from "@/core/layoutStoreLifecycle";
import { onScroll } from "@/core/onScroll";
import { resetLayoutCachesForDataChange } from "@/core/resetLayoutCachesForDataChange";
import { ScheduledWork, WorkKey } from "@/core/ScheduledWork";
import { ScrollAdjustHandler } from "@/core/ScrollAdjustHandler";
import { scrollTo } from "@/core/scrollTo";
import { scrollToEnd } from "@/core/scrollToEnd";
import { maybeUpdateAnchoredEndSpace } from "@/core/updateAnchoredEndSpace";
import { updateScroll } from "@/core/updateScroll";
import { armUserScrollSettle, settleUserScroll } from "@/core/userMomentum";
import { useWrapIfItem } from "@/core/useWrapIfItem";
import {
    areViewabilityConfigsEqual,
    clearViewability,
    hasViewabilityConsumers,
    recordViewabilityInteraction,
    requestViewabilityRecalculation,
    resetViewabilityTimers,
    setupViewability,
} from "@/core/viewability";
import { useCombinedRef } from "@/hooks/useCombinedRef";
import { useInit } from "@/hooks/useInit";
import { useOnLayoutSync } from "@/hooks/useOnLayoutSync";
import { getWindowSize } from "@/platform/getWindowSize";
import { Platform } from "@/platform/Platform";
import type { LayoutRectangle, NativeScrollEvent, NativeSyntheticEvent } from "@/platform/platform-types";
import { RefreshControl } from "@/platform/RefreshControl";
import { StyleSheet } from "@/platform/StyleSheet";
import { subscribeScreenReader } from "@/platform/screenReader";
import type { LooseScrollView, LooseScrollViewProps, LooseView, ViewStyle } from "@/platform/scrollview-types";
import { useStickyScrollHandler } from "@/platform/useStickyScrollHandler";
import { getContentSize } from "@/state/getContentSize";
import { Signal } from "@/state/Signal";
import { ContainerStyleContext, listen$, peek$, StateProvider, set$, useStateContext } from "@/state/state";
import type { DataSourceMutationBatch, LegendListDataSource, LegendListMetrics, LegendListRef } from "@/types.base";
import type {
    AnchoredEndSpaceOwner,
    InternalState,
    LegendListDataSourcePropsBase,
    LegendListPropsBase,
    LegendListScrollerRef,
} from "@/types.internal";
import { typedForwardRef, typedMemo } from "@/types.internal";
import type { StylesAsSharedValue } from "@/typesInternal";
import { createColumnWrapperStyle } from "@/utils/createColumnWrapperStyle";
import { createImperativeHandle } from "@/utils/createImperativeHandle";
import { prepareReachedEdgeForNextUserScroll } from "@/utils/edgeReachedGate";
import { getAlwaysRenderIndices } from "@/utils/getAlwaysRenderIndices";
import { resumeJumpBuffer } from "@/utils/getEffectiveDrawDistance";
import { getRenderedItem } from "@/utils/getRenderedItem";
import { extractPadding, isArray } from "@/utils/helpers";
import { normalizeLayoutSize } from "@/utils/layoutMeasurement";
import { normalizeMaintainScrollAtEnd } from "@/utils/normalizeMaintainScrollAtEnd";
import { normalizeMaintainVisibleContentPosition } from "@/utils/normalizeMaintainVisibleContentPosition";
import { getStylePaddingEnd, isHorizontalRTLProps } from "@/utils/rtl";
import { resetInitialRenderState } from "@/utils/setInitialRenderState";
import { useThrottledOnScroll } from "@/utils/throttledOnScroll";

export const LegendList = /* @__PURE__ */ typedMemo(
    // biome-ignore lint/nursery/noShadow: const function name shadowing is intentional
    /* @__PURE__ */ typedForwardRef(function LegendList<T>(
        props: (
            | LegendListPropsBase<T, LooseScrollViewProps>
            | LegendListDataSourcePropsBase<T, LooseScrollViewProps>
        ) & {
            scrollElement?: HTMLElement | null;
        },
        forwardedRef: ForwardedRef<LegendListRef>,
    ) {
        // Handle children mode - convert children to data array at the top level
        const { children, data: dataProp, dataSource, renderItem: renderItemProp, ...restProps } = props;
        const isChildrenMode = children !== undefined && dataProp === undefined && dataSource === undefined;

        const processedProps = isChildrenMode
            ? {
                  ...restProps,
                  childrenMode: true,
                  data: (isArray(children) ? children : React.Children.toArray(children)).flat(1) as T[],
                  dataSource: undefined,
                  renderItem: ({ item }: { item: T }) => item as React.ReactNode,
              }
            : {
                  ...restProps,
                  data: dataProp || [],
                  dataSource,
                  renderItem: renderItemProp!,
              };

        return <LegendListInner {...processedProps} ref={forwardedRef} />;
    }),
);

type LegendListInnerProps<T> = Omit<
    LegendListPropsBase<T, LooseScrollViewProps> | LegendListDataSourcePropsBase<T, LooseScrollViewProps>,
    "children"
> & {
    scrollElement?: HTMLElement | null;
    childrenMode?: boolean;
    data: ReadonlyArray<T>;
    dataSource?: LegendListDataSource<T>;
    renderItem: (props: any) => React.ReactNode;
};

function shouldIgnoreTransientMacOSScrollMeasurement({
    horizontal,
    layout,
    usesBootstrapInitialScroll,
}: {
    horizontal: boolean | undefined;
    layout: LayoutRectangle;
    usesBootstrapInitialScroll: boolean;
}) {
    if (Platform.OS !== "macos" || !usesBootstrapInitialScroll) {
        return false;
    }
    const scrollAxis = horizontal ? "width" : "height";
    const otherAxis = horizontal ? "height" : "width";
    const measuredLength = layout[scrollAxis];
    const measuredOtherAxisLength = layout[otherAxis];
    const windowLength = getWindowSize()[scrollAxis];

    // Fabric can report padding- or content-sized bounds during bootstrap.
    // These are not viewport measurements and would disable virtualization.
    return (
        (Number.isFinite(measuredOtherAxisLength) && measuredOtherAxisLength <= 0) ||
        (Number.isFinite(measuredLength) &&
            Number.isFinite(windowLength) &&
            windowLength > 0 &&
            measuredLength > windowLength + 1)
    );
}

// biome-ignore lint/nursery/noShadow: const function name shadowing is intentional
const LegendListInner = /* @__PURE__ */ typedForwardRef(function LegendListInner<T>(
    props: LegendListInnerProps<T>,
    forwardedRef: ForwardedRef<LegendListRef>,
) {
    useEffect(subscribeScreenReader, []);
    const {
        alignItemsAtEnd = false,
        anchoredEndSpace,
        alwaysRender,
        columnWrapperStyle,
        contentContainerStyle: contentContainerStyleProp,
        contentInset,
        data: dataProp = [],
        dataSource,
        dataKey,
        dataVersion,
        drawDistance = 250,
        contentInsetEndAdjustment,
        estimatedItemSize: estimatedItemSizeProp = 100,
        estimatedListSize,
        extraData,
        getFixedItemSize,
        getItemType,
        horizontal,
        rtl,
        estimatedHeaderSize,
        initialScrollAtEnd = false,
        initialScrollIndex: initialScrollIndexProp,
        initialScrollOffset: initialScrollOffsetProp,
        experimental_adaptiveRender,
        experimental_hideItemsUntilMeasured,
        itemsAreEqual,
        keyExtractor: keyExtractorProp,
        ListEmptyComponent,
        ListFooterComponent,
        ListFooterComponentStyle,
        ListHeaderComponent,
        maintainScrollAtEnd = false,
        maintainScrollAtEndThreshold = 0.1,
        maintainVisibleContentPosition: maintainVisibleContentPositionProp,
        numColumns: numColumnsPropRaw = 1,
        overrideItemLayout,
        onEndReached,
        onEndReachedThreshold = 0.5,
        onItemSizeChanged,
        onMetricsChange,
        onUserScroll,
        onLayout: onLayoutProp,
        onLoad,
        onReady,
        onMomentumScrollBegin,
        onMomentumScrollEnd,
        onRefresh,
        onScroll: onScrollProp,
        onScrollBeginDrag,
        onScrollEndDrag,
        onStartReached,
        onStartReachedThreshold = 0.5,
        onStickyHeaderChange,
        onFirstVisibleItemChanged,
        onViewableItemsChanged,
        progressViewOffset,
        recycleItems = false,
        refreshControl,
        refreshing,
        showImmediately = false,
        refScrollView,
        renderScrollComponent,
        renderItem,
        scrollEventThrottle,
        snapToIndices,
        stickyHeaderIndices: stickyHeaderIndicesProp,
        style: styleProp,
        synchronous,
        useWindowScroll = false,
        scrollElement,
        viewabilityConfig,
        viewabilityConfigCallbackPairs,
        ...rest
    } = props;
    let numColumnsProp = numColumnsPropRaw ?? 1;
    if (!Number.isInteger(numColumnsProp) || numColumnsProp < 1) {
        devChecks?.invalidColumns(numColumnsProp);
        numColumnsProp = 1;
    }
    const estimatedItemSize = normalizeLayoutSize(estimatedItemSizeProp, 100);

    const keyExtractor = useMemo(
        () =>
            dataSource
                ? (_item: T, index: number) => dataSource.getKey(index)
                : (keyExtractorProp ?? ((_item: T, index: number) => index.toString())),
        [dataSource, keyExtractorProp],
    );
    const wrappedKeyExtractor = useWrapIfItem(keyExtractor);
    const ctx = useStateContext();
    const indexedData = resolveIndexedData(ctx.state?.indexedData, dataProp, dataSource, wrappedKeyExtractor);
    const dataLength = indexedData.getLength();
    const dataSourceRevision = dataSource?.getRevision();

    const animatedPropsInternal = (props as any).animatedPropsInternal as StylesAsSharedValue<LooseScrollViewProps>;
    const {
        anchoredEndSpaceOwnerInternal,
        contentExtentComponentInternal,
        hasItemLayoutAnimationInternal,
        nativeAnimatedScrollViewInternal,
        positionComponentInternal,
        ...restProps
    } = rest as typeof rest &
        Pick<
            InternalState["props"],
            "contentExtentComponentInternal" | "hasItemLayoutAnimationInternal" | "positionComponentInternal"
        > & { anchoredEndSpaceOwnerInternal?: AnchoredEndSpaceOwner; nativeAnimatedScrollViewInternal?: boolean };
    const anchoredEndSpaceOwner = anchoredEndSpaceOwnerInternal ?? "list";

    const contentContainerStyleBase = StyleSheet.flatten(contentContainerStyleProp) as ViewStyle | undefined;
    const useAlignItemsAtEndPadding =
        alignItemsAtEnd && !horizontal && contentContainerStyleBase?.minHeight == null && dataLength > 0;
    const shouldFlexGrow =
        alignItemsAtEnd &&
        !useAlignItemsAtEndPadding &&
        (horizontal ? contentContainerStyleBase?.minWidth == null : contentContainerStyleBase?.minHeight == null);
    const contentContainerMinSizeStyle = horizontal
        ? contentContainerStyleBase?.minWidth
        : contentContainerStyleBase?.minHeight;
    const contentContainerMinSize =
        typeof contentContainerMinSizeStyle === "number" && Number.isFinite(contentContainerMinSizeStyle)
            ? contentContainerMinSizeStyle
            : undefined;
    const contentContainerStyle: ViewStyle = {
        ...contentContainerStyleBase,
        ...(alignItemsAtEnd && !useAlignItemsAtEndPadding
            ? {
                  display: "flex",
                  flexDirection: horizontal ? "row" : "column",
                  ...(shouldFlexGrow ? { flexGrow: 1 } : {}),
                  justifyContent: "flex-end",
              }
            : {}),
    };
    const style = { ...StyleSheet.flatten(styleProp) };
    const stylePaddingTopState = extractPadding(style, contentContainerStyle, "Top");
    const stylePaddingBottomState = extractPadding(style, contentContainerStyle, "Bottom");
    const stylePaddingLeftState = extractPadding(style, contentContainerStyle, "Left");
    const stylePaddingRightState = extractPadding(style, contentContainerStyle, "Right");
    const stylePaddingEndState = getStylePaddingEnd({
        horizontal,
        rtl,
        stylePaddingBottom: stylePaddingBottomState,
        stylePaddingLeft: stylePaddingLeftState,
        stylePaddingRight: stylePaddingRightState,
    });
    const maintainScrollAtEndConfig = normalizeMaintainScrollAtEnd(maintainScrollAtEnd);
    const maintainVisibleContentPositionConfig = normalizeMaintainVisibleContentPosition(
        maintainVisibleContentPositionProp,
    );

    const hasInitialScrollIndex = initialScrollIndexProp !== undefined && initialScrollIndexProp !== null;
    const hasInitialScrollOffset = initialScrollOffsetProp !== undefined && initialScrollOffsetProp !== null;
    const shouldInitializeHorizontalRTL =
        !initialScrollAtEnd &&
        !hasInitialScrollIndex &&
        !hasInitialScrollOffset &&
        isHorizontalRTLProps({ horizontal, rtl });
    const initialInsetTop = Platform.OS === "ios" && !horizontal ? Math.max(0, contentInset?.top ?? 0) : 0;
    const usesBootstrapInitialScroll = initialScrollAtEnd || hasInitialScrollIndex;
    let initialScrollProp: InternalState["initialScroll"];
    if (initialScrollAtEnd) {
        initialScrollProp = {
            index: Math.max(0, dataLength - 1),
            kind: "end",
            preserveForBottomPadding: true,
            viewOffset: getEndAlignedViewOffset(stylePaddingEndState),
            viewPosition: 1,
        };
    } else if (hasInitialScrollIndex) {
        const numeric = typeof initialScrollIndexProp === "number";
        const viewPosition = numeric
            ? !hasInitialScrollOffset && dataLength > 1 && initialScrollIndexProp >= dataLength - 1
                ? 1
                : undefined
            : (initialScrollIndexProp.viewPosition ?? 0);
        const viewPositionFallback = numeric ? undefined : initialScrollIndexProp.viewPositionFallback;
        const viewOffset = numeric ? initialScrollOffsetProp : initialScrollIndexProp.viewOffset;
        const alignEnd = viewPosition === 1 && viewPositionFallback === undefined;
        initialScrollProp = {
            index: numeric ? initialScrollIndexProp : (initialScrollIndexProp.index ?? 0),
            kind: "index",
            preserveForBottomPadding: alignEnd && viewOffset === undefined ? true : undefined,
            viewOffset: viewOffset ?? (alignEnd ? getEndAlignedViewOffset(stylePaddingEndState) : 0),
            viewPosition,
            viewPositionFallback,
        };
    } else if (hasInitialScrollOffset || shouldInitializeHorizontalRTL || initialInsetTop > 0) {
        initialScrollProp = {
            contentOffset: initialScrollOffsetProp ?? -initialInsetTop,
            index: 0,
            kind: "offset",
            viewOffset: 0,
        };
    }

    const [, scheduleCommit] = React.useReducer((value: number) => value + 1, 0);

    const columnStyle = columnWrapperStyle || createColumnWrapperStyle(contentContainerStyle);
    const scrollAxisGap = horizontal
        ? (columnStyle?.columnGap ?? columnStyle?.gap)
        : (columnStyle?.rowGap ?? columnStyle?.gap);
    const nextScrollAxisGap = typeof scrollAxisGap === "number" && Number.isFinite(scrollAxisGap) ? scrollAxisGap : 0;

    const refScroller = useRef<LooseScrollView>(null);
    const adapter = !Platform.isWeb && !horizontal && numColumnsProp === 1 ? synchronous : undefined;
    const controller = useScrollController(adapter);
    const Controller = controller?.Controller;
    // Render requests cannot substitute for real scroll samples consumed by observers.
    const nativeWindow = !!(Controller && drawDistance > 0 && (Platform.OS === "android" || Platform.OS === "ios"));
    const [needsScrollSamples, setNeedsScrollSamples] = React.useState(false);
    useLayoutEffect(() => {
        if (!nativeWindow) return;
        const update = () =>
            setNeedsScrollSamples(
                !!(ctx.state.scrollingTo || ctx.mapViewabilityCallbacks.size || ctx.mapViewabilityAmountCallbacks.size),
            );
        ctx.state.onScrollTargetChanged = update;
        ctx.onRowObserversChanged = update;
        update();
        return () => {
            ctx.onRowObserversChanged = undefined;
            ctx.state.onScrollTargetChanged = undefined;
        };
    }, [ctx, nativeWindow]);
    const disconnectScroll = !!(
        nativeWindow &&
        !needsScrollSamples &&
        !anchoredEndSpace &&
        !animatedPropsInternal &&
        !onScrollProp &&
        !onUserScroll &&
        !onMetricsChange &&
        !onFirstVisibleItemChanged &&
        !onViewableItemsChanged &&
        !viewabilityConfig &&
        !viewabilityConfigCallbackPairs?.length &&
        !stickyHeaderIndicesProp?.length &&
        !onStickyHeaderChange &&
        !onStartReached &&
        !onEndReached &&
        !maintainScrollAtEnd &&
        !renderScrollComponent &&
        !scrollElement &&
        !snapToIndices &&
        !useWindowScroll &&
        !("automaticallyAdjustKeyboardInsets" in rest && rest.automaticallyAdjustKeyboardInsets)
    );
    const needsStickyHeader = !!Controller && !!stickyHeaderIndicesProp?.length;
    const StickyHeader = useMemo(
        () => (needsStickyHeader ? adapter?.getStickyHeader?.() : undefined),
        [needsStickyHeader, adapter],
    );
    const combinedRef = useCombinedRef(refScroller, refScrollView);
    const stickyHeaderIndices = stickyHeaderIndicesProp;
    const contentInsetEndAdjustmentResolved = Platform.isWeb ? contentInsetEndAdjustment : undefined;
    const alwaysRenderIndices = useMemo(() => {
        const indices = getAlwaysRenderIndices(alwaysRender, indexedData, anchoredEndSpace?.anchorIndex);
        return { key: indices.join(","), set: new Set(indices) };
    }, [
        anchoredEndSpace?.anchorIndex,
        alwaysRender?.top,
        alwaysRender?.bottom,
        alwaysRender?.indices?.join(","),
        alwaysRender?.keys && JSON.stringify(alwaysRender.keys.slice().sort()),
        indexedData,
        dataLength,
        dataSourceRevision,
        dataKey,
        dataVersion,
    ]);

    const scrollElementResolved = Platform.isWeb && !renderScrollComponent ? scrollElement : undefined;
    const useWindowScrollResolved =
        Platform.isWeb && !!useWindowScroll && scrollElementResolved === undefined && !renderScrollComponent;

    const hasExternalScroll = useWindowScrollResolved || scrollElementResolved !== undefined;

    const sizeCacheOwnerRef = useRef<object | undefined>(undefined);
    // Separator measurements depend on tail membership; keep them instance-local.
    const sizeCacheOwner = dataSource || props.ItemSeparatorComponent ? undefined : (keyExtractorProp ?? dataProp);

    if (!ctx.state) {
        const initialScrollLength = (estimatedListSize ??
            (!showImmediately ? { height: 0, width: 0 } : getWindowSize()))[horizontal ? "width" : "height"];
        const hasEstimatedInitialLayout =
            showImmediately && Number.isFinite(initialScrollLength) && initialScrollLength > 0;
        ctx.values.set("adaptiveRender", experimental_adaptiveRender?.initialMode ?? "normal");

        ctx.state = {
            averageSizes: {},
            committedDataLength: dataLength,
            containerItemKeys: new Map(),
            containerSlots: [],
            contentInsetOverride: undefined,
            dataChangeEpoch: 0,
            dataChangeKeyExtractorChanged: false,
            dataChangeNeedsScrollUpdate: false,
            didColumnsChange: false,
            didDataChange: false,
            didLoad: false,
            endBuffered: -1,
            endNoBuffer: -1,
            endReachedSnapshot: undefined,
            firstFullyOnScreenIndex: -1,
            freshDataTransitionEpoch: 0,
            handledFreshDataTransitionEpoch: 0,
            hasEstimatedInitialLayout,
            hasHadNonEmptyData: dataLength > 0,
            idCache: [],
            idsInView: [],
            indexByKey: new Map(),
            indexedData,
            initialScroll: initialScrollProp,
            isEndReached: null,
            isFirst: true,
            isStartReached: null,
            lastLayout: undefined,
            loadStartTime: Date.now(),
            nativeContentInset: undefined,
            pendingDataComparison: undefined,
            pendingNativeMVCPAdjust: undefined,
            prewarmAfterFirstPaint:
                !Platform.isWeb &&
                Platform.OS === "ios" &&
                hasEstimatedInitialLayout &&
                !horizontal &&
                numColumnsProp === 1 &&
                !!getFixedItemSize &&
                !dataSource &&
                !initialScrollProp &&
                dataLength > 0,
            props: {} as any,
            refScroller: refScroller as unknown as React.RefObject<LegendListScrollerRef | null>,
            scheduledWork: new ScheduledWork(),
            scroll: 0,
            scrollAdjustHandler: new ScrollAdjustHandler(ctx),
            scrollForNextCalculateItemsInView: undefined,
            scrollHistory: [],
            scrollLength: showImmediately && !hasEstimatedInitialLayout ? 0 : initialScrollLength,
            scrollPending: 0,
            scrollProcessingEnabled: true,
            scrollTime: 0,
            sizes: new Map(),
            sizesKnown: new Map(),
            startBuffered: -1,
            startNoBuffer: -1,
            startReachedSnapshot: undefined,
            stickyContainerPool: new Set(),
            totalSize: 0,
            viewabilityPairs: undefined,
        };

        const internalState = ctx.state;
        // Late-bind these commands so lower-level scroll modules can call back up without import cycles.
        ctx.doMaintainScrollAtEnd = () => doMaintainScrollAtEnd(ctx);
        ctx.interruptUserScroll = () => interruptUserScroll(ctx);
        ctx.scrollTo = (params) => scrollTo(ctx, params);
        ctx.scrollToEnd = (options) => scrollToEnd(ctx, options);
        internalState.triggerCalculateItemsInView = (params) => calculateItemsInView(ctx, params);
        internalState.reprocessCurrentScroll = () => updateScroll(ctx, internalState.scroll, true);

        set$(ctx, Signal.maintainVisibleContentPosition, maintainVisibleContentPositionConfig);
        if (estimatedHeaderSize !== undefined) {
            set$(ctx, "headerSize", estimatedHeaderSize);
        }
    }
    const state = ctx.state;
    const [canRender, setCanRender] = React.useState(!!state.hasEstimatedInitialLayout);
    const isFirstLocal = state.isFirst;
    const wrappedGetFixedItemSize = useWrapIfItem(getFixedItemSize);
    const wrappedGetItemType = useWrapIfItem(getItemType);
    const throttleScrollFn = useThrottledOnScroll(onScrollProp, scrollEventThrottle ?? 0);
    const nextProps: InternalState["props"] = {
        adaptiveRender: experimental_adaptiveRender,
        alignItemsAtEnd,
        alignItemsAtEndPaddingEnabled: useAlignItemsAtEndPadding,
        alwaysRenderIndicesSet: useMemo(() => alwaysRenderIndices.set, [alwaysRenderIndices.key]),
        anchoredEndSpace,
        anchoredEndSpaceOwner,
        animatedProps: animatedPropsInternal,
        contentContainerAlignItems: contentContainerStyle.alignItems,
        contentContainerMinSize,
        contentExtentComponentInternal,
        contentInset,
        contentInsetEndAdjustment: contentInsetEndAdjustmentResolved,
        data: dataProp,
        dataKey,
        dataSource,
        dataVersion,
        drawDistance,
        estimatedItemSize,
        getFixedItemSize: wrappedGetFixedItemSize,
        getItemType: wrappedGetItemType,
        hasExplicitEstimate:
            props.estimatedItemSize !== undefined &&
            estimatedItemSize > 0 &&
            estimatedItemSize === props.estimatedItemSize,
        hasExternalScroll,
        hasItemLayoutAnimationInternal,
        hasReliableKeyExtractor: !!dataSource || !!keyExtractorProp,
        hideItemsUntilMeasured: experimental_hideItemsUntilMeasured,
        horizontal: !!horizontal,
        itemsAreEqual,
        keyExtractor: wrappedKeyExtractor,
        maintainScrollAtEnd: maintainScrollAtEndConfig,
        maintainScrollAtEndThreshold,
        maintainVisibleContentPosition: maintainVisibleContentPositionConfig,
        numColumns: numColumnsProp,
        onEndReached,
        onEndReachedThreshold,
        onFirstVisibleItemChanged,
        onItemSizeChanged,
        onLoad,
        onMetricsChange,
        onMomentumScrollBegin,
        onMomentumScrollEnd,
        onReady,
        onScroll: throttleScrollFn,
        onScrollBeginDrag,
        onScrollEndDrag,
        onStartReached,
        onStartReachedThreshold,
        onStickyHeaderChange,
        onUserScroll,
        overrideItemLayout,
        positionComponentInternal,
        recycleItems: !!recycleItems,
        renderItem: renderItem!,
        rtl,
        showImmediately,
        snapToIndices,
        stickyHeaderIndicesArr: stickyHeaderIndices ?? [],
        stickyHeaderIndicesSet: useMemo(() => new Set(stickyHeaderIndices ?? []), [stickyHeaderIndices?.join(",")]),
        stylePaddingBottom: stylePaddingBottomState,
        stylePaddingLeft: stylePaddingLeftState,
        stylePaddingRight: stylePaddingRightState,
        stylePaddingTop: stylePaddingTopState,
        useWindowScroll: useWindowScrollResolved,
        viewabilityConfig,
    };

    let previousInputs: InternalState["props"] | undefined;
    let refreshFixedSizes = false;
    let refreshGeometry = false;
    const startsFreshData =
        !isFirstLocal && dataLength > 0 && (state.committedDataLength === 0 || state.props.dataKey !== dataKey);
    const preparesFreshArray = startsFreshData && !dataSource;
    const freshDataTransitionEpoch =
        state.freshDataTransitionEpoch + (startsFreshData && state.hasHadNonEmptyData ? 1 : 0);
    const commitInputs = () => {
        const previous = state.props;
        if (previous === nextProps) return;

        const sourceChanged = previous.dataSource !== dataSource;
        if (sourceChanged) {
            invalidateContainerMeasurements(state);
            resetViewabilityTimers(ctx);
            finishDataChange(state);
            state.pendingDataSourceChange = undefined;
            state.dataSourceSpanInvalidationIndex = undefined;
        }
        const axisChanged =
            !isFirstLocal && (previous.horizontal !== !!horizontal || ctx.scrollAxisGap !== nextScrollAxisGap);
        const keysChanged =
            previous.hasReliableKeyExtractor !== nextProps.hasReliableKeyExtractor ||
            (!dataSource && !!keyExtractorProp && previous.keyExtractor !== wrappedKeyExtractor);
        const dataChanged =
            previous.dataKey !== dataKey ||
            sourceChanged ||
            !!state.pendingDataSourceChange ||
            previous.dataVersion !== dataVersion ||
            (previous.data !== dataProp && checkStructuralDataChange(state, dataProp, previous.data));

        if (devChecks && keysChanged && !dataChanged && previous.hasReliableKeyExtractor)
            devChecks.changedKeyExtractor();
        if (dataChanged) {
            if (
                !initialScrollAtEnd &&
                state.didFinishInitialScroll &&
                state.initialScrollAnchor?.viewPosition === 1 &&
                state.committedDataLength > 0
            ) {
                clearPreservedInitialScrollTarget(state);
            }
            state.dataChangeEpoch++;
            state.dataChangeKeyExtractorChanged = keysChanged;
            state.dataChangeNeedsScrollUpdate = true;
            state.previousData = dataSource ? undefined : previous.data;
            if (!isFirstLocal && !nextProps.hasReliableKeyExtractor) {
                state.sizes.clear();
                if (!props.childrenMode) devChecks?.missingKeyExtractor();
            }
        }
        if (
            previous.data !== dataProp ||
            previous.getItemType !== wrappedGetItemType ||
            previous.itemsAreEqual !== itemsAreEqual ||
            previous.keyExtractor !== wrappedKeyExtractor
        ) {
            state.containerSyncAdjust = undefined;
        }

        state.didColumnsChange = numColumnsProp !== previous.numColumns || axisChanged;
        state.didDataChange = dataChanged;
        // A callback during layout can enqueue edits for the next commit.
        state.dataSourceChange = state.pendingDataSourceChange;
        state.pendingDataSourceChange = undefined;
        state.freshDataTransitionEpoch = freshDataTransitionEpoch;
        state.committedDataLength = dataLength;
        previousInputs = previous;
        const extraChanged = !Object.is(peek$(ctx, Signal.extraData), extraData);
        const fixed = !!nextProps.getFixedItemSize;
        refreshFixedSizes =
            !isFirstLocal && !preparesFreshArray && (fixed !== !!previous.getFixedItemSize || (fixed && extraChanged));
        refreshGeometry =
            !isFirstLocal &&
            !preparesFreshArray &&
            numColumnsProp > 1 &&
            (!!previous.overrideItemLayout !== !!overrideItemLayout || (!!overrideItemLayout && extraChanged));
        state.props = nextProps;
        state.indexedData = indexedData;
        ctx.scrollAxisGap = nextScrollAxisGap;
        ctx.columnWrapperStyle = columnStyle;
        sizeCacheOwnerRef.current = sizeCacheOwner;
        set$(ctx, Signal.extraData, extraData);

        if (!isFirstLocal && !dataChanged && !state.didColumnsChange && !refreshGeometry && !refreshFixedSizes) {
            if (previous.hasReliableKeyExtractor !== nextProps.hasReliableKeyExtractor) {
                rebuildLayoutStoreExact(ctx);
                syncLayoutStoreState(ctx);
            } else if (previous.estimatedItemSize !== estimatedItemSize) {
                refreshGeometry = commitEstimateChange(ctx);
            }
        } else if (isFirstLocal || !state.scrollLength || !state.layout) {
            syncLayoutStoreStructure(ctx);
        }
        if (previous.adaptiveRender && !experimental_adaptiveRender) resetAdaptiveRender(ctx);
        if (previous.hideItemsUntilMeasured && !experimental_hideItemsUntilMeasured) resetContainerLayoutReady(ctx);
    };

    const memoizedLastItemKeys = useMemo(() => {
        if (!dataLength) return [];
        return Array.from({ length: Math.min(numColumnsProp, dataLength) }, (_, i) =>
            indexedData.getKey(dataLength - 1 - i),
        );
    }, [dataLength, dataProp, dataKey, dataSource, dataSourceRevision, dataVersion, numColumnsProp]);

    if (isFirstLocal) {
        // The new provider is private until mount. Seed it for the first paint.
        commitInputs();
        publishViewport(ctx, memoizedLastItemKeys);
        resetLayoutCachesForDataChange(state);
        restoreItemSizeEstimates(ctx, estimatedListSize?.[horizontal ? "height" : "width"], sizeCacheOwnerRef.current);
        if (
            state.sizes.size ||
            (state.initialScroll && state.initialScroll.kind !== "offset") ||
            snapToIndices?.length
        ) {
            rebuildLayoutStoreExact(ctx);
        }
        syncLayoutStoreState(ctx);
    }

    const [initialContentOffset] = React.useState(() => {
        const initialScroll = state.initialScroll;
        if (!initialScroll) {
            return undefined;
        }

        const resolvedOffset = initialScroll.contentOffset ?? resolveInitialScrollOffset(ctx, initialScroll);
        return usesBootstrapInitialScroll && initialScroll.kind !== "offset" && Platform.isWeb
            ? undefined
            : resolvedOffset;
    });

    // Re-arm lifecycle ownership before layout effects can request scroll work.
    useLayoutEffect(() => {
        state.isUnmounted = false;
        if (state.userScrollContentSize !== undefined || state.isMomentumScrolling) armUserScrollSettle(ctx);
        return () => {
            saveItemSizeEstimates(ctx, sizeCacheOwnerRef.current);
            state.isUnmounted = true;
            state.maintainingScrollAtEnd = undefined;
            state.pendingMaintainScrollAtEnd = false;
            cancelImperativeScroll(state);
            syncScrollActive(ctx);
            resetViewabilityTimers(ctx);
            state.scheduledWork.dispose();
        };
    }, [ctx, state]);

    useLayoutEffect(() => {
        initializeInitialScrollOnMount(ctx, {
            alwaysDispatchInitialScroll: shouldInitializeHorizontalRTL,
            hasFooterComponent: !!ListFooterComponent,
            initialContentOffset,
        });
    }, []);

    devChecks?.useDevChecks(ctx, props);

    useLayoutEffect(() => {
        controller?.resolveScrollTagRef.current?.();
        const didDataChange = !!state.didDataChange;
        const didStartFreshData = state.handledFreshDataTransitionEpoch !== freshDataTransitionEpoch;
        state.handledFreshDataTransitionEpoch = freshDataTransitionEpoch;

        if (didStartFreshData) {
            resetInitialRenderState(ctx, {
                resetInitialScroll: !!fillInitialScroll,
                resetLayout: true,
            });
        }
        if (prepared && !didStartFreshData && previousAdaptiveRender && !experimental_adaptiveRender) {
            resetAdaptiveRender(ctx);
        }
        if (didDataChange) {
            restoreItemSizeEstimates(
                ctx,
                state.lastLayout?.[horizontal ? "height" : "width"] ??
                    estimatedListSize?.[horizontal ? "height" : "width"],
                sizeCacheOwnerRef.current,
            );
        }
        handleInitialScrollDataChange(ctx, {
            dataLength,
            didDataChange,
            didStartFreshData,
            initialScrollAtEnd,
            latestInitialScroll: initialScrollProp,
            stylePaddingEnd: stylePaddingEndState,
            useBootstrapInitialScroll: usesBootstrapInitialScroll,
        });
    };
    useLayoutEffect(() => {
        if (committed.isEmpty !== isEmpty) committed.isEmpty = isEmpty;
        if (prepared) prepared.notify();
        else commitDataChange();
    }, [
        dataLength,
        dataKey,
        dataProp,
        dataSource,
        dataSourceRevision,
        state.pendingDataSourceChange,
        dataVersion,
        freshDataTransitionEpoch,
        initialScrollAtEnd,
        stylePaddingEndState,
        usesBootstrapInitialScroll,
    ]);

    const onLayoutFooter = useCallback(
        (layout: LayoutRectangle) => {
            if (!usesBootstrapInitialScroll) {
                return;
            }

            handleBootstrapInitialScrollFooterLayout(ctx, {
                dataLength,
                footerSize: layout[horizontal ? "width" : "height"],
                initialScrollAtEnd,
                stylePaddingEnd: stylePaddingEndState,
            });
        },
        [dataLength, initialScrollAtEnd, horizontal, stylePaddingEndState, usesBootstrapInitialScroll],
    );

    const onLayoutChange = useCallback(
        (layout: LayoutRectangle, fromLayoutEffect: boolean) => {
            if (shouldIgnoreTransientMacOSScrollMeasurement({ horizontal, layout, usesBootstrapInitialScroll })) {
                return;
            }
            const previousScrollLength = state.scrollLength;
            const previousOtherAxisSize = state.otherAxisSize;
            const hadEstimatedInitialLayout = state.hasEstimatedInitialLayout;
            handleLayout(ctx, layout, setCanRender);
            maybeUpdateAnchoredEndSpace(ctx);
            const didLayoutAffectBootstrapTarget =
                previousScrollLength !== state.scrollLength || previousOtherAxisSize !== state.otherAxisSize;
            if (
                usesBootstrapInitialScroll &&
                ((hadEstimatedInitialLayout && !state.hasEstimatedInitialLayout) ||
                    (!fromLayoutEffect && didLayoutAffectBootstrapTarget))
            ) {
                handleBootstrapInitialScrollLayoutChange(ctx);
            }
            if (usesBootstrapInitialScroll) {
                return;
            }

            advanceCurrentInitialScrollSession(ctx);
        },
        [dataLength, horizontal, initialScrollAtEnd, stylePaddingEndState, usesBootstrapInitialScroll],
    );

    const { onLayout } = useOnLayoutSync({
        onLayoutChange,
        onLayoutProp,
        ref: refScroller as unknown as React.RefObject<LooseView | null>, // the type of ScrollView doesn't include measure?
        webExternalScroll: hasExternalScroll,
    });

    useLayoutEffect(() => {
        const previous = previousInputs;
        if (!previous) return;
        previousInputs = undefined;

        commitLayout(
            ctx,
            previous,
            memoizedLastItemKeys,
            refreshFixedSizes,
            refreshGeometry,
            !usesBootstrapInitialScroll && !hasInitialScrollOffset,
        );
    });

    // A new source may deliver a batch inside subscribe. Its layout must already be installed.
    useLayoutEffect(() => {
        if (!indexedData.source || dataSourceRevision === undefined) {
            return;
        }

        const receive = (batch: DataSourceMutationBatch, invalid?: string) => {
            if (state.pendingDataSourceChange?.batches === null) return;
            const reset = invalid ?? applyDataSourceMutationBatches(ctx, indexedData.source, [batch]);
            if (reset) {
                invalidateContainerMeasurements(state);
                resetViewabilityTimers(ctx);
                state.pendingDataSourceChange = { batches: null };
                state.dataSourceSpanInvalidationIndex = 0;
                if (state.layout) state.layout.spanInputs = undefined;
                if (reset !== "the data source requested a reset") devChecks?.resetDataSource(!!invalid, reset);
            } else {
                if (!state.pendingDataSourceChange) return;
                if (!state.layout) syncLayoutStoreStructure(ctx);
                if (state.dataSourceSpanInvalidationIndex === undefined) syncLayoutStoreState(ctx);
            }
            scheduleCommit();
        };
        return observeDataSource(indexedData, receive, dataLength, dataSourceRevision);
    }, [dataSource]);

    useEffect(() => {
        if (!onMetricsChange) {
            return;
        }

        let lastMetrics: LegendListMetrics | undefined;

        // Read the latest callback so an inline callback does not resubscribe and re-emit every render.
        const emitMetrics = () => {
            const metrics: LegendListMetrics = {
                footerSize: peek$(ctx, "footerSize") || 0,
                headerSize: peek$(ctx, "headerSize") || 0,
            };

            if (
                !lastMetrics ||
                metrics.headerSize !== lastMetrics.headerSize ||
                metrics.footerSize !== lastMetrics.footerSize
            ) {
                lastMetrics = metrics;
                state.props.onMetricsChange?.(metrics);
            }
        };

        emitMetrics();

        const unsubscribe = [listen$(ctx, "headerSize", emitMetrics), listen$(ctx, "footerSize", emitMetrics)];

        return () => {
            for (const unsub of unsubscribe) {
                unsub();
            }
        };
    }, [ctx, !!onMetricsChange]);

    useEffect(() => {
        const previous = state.viewabilityPairs;
        const wasActive = hasViewabilityConsumers(ctx);
        const pairs = setupViewability(
            { onViewableItemsChanged, viewabilityConfig, viewabilityConfigCallbackPairs },
            ctx,
        );
        state.viewabilityPairs = pairs;
        const active = hasViewabilityConsumers(ctx);
        if (wasActive && !active) clearViewability(ctx);
        const changed =
            previous &&
            (previous.length !== pairs.length ||
                pairs.some(
                    (pair, index) =>
                        !areViewabilityConfigsEqual(previous[index].viewabilityConfig, pair.viewabilityConfig),
                ));
        if ((active && (!previous || !wasActive)) || (changed && (active || onFirstVisibleItemChanged))) {
            requestViewabilityRecalculation(ctx);
        }
    }, [viewabilityConfig, viewabilityConfigCallbackPairs, onViewableItemsChanged]);

    useInit(() => {
        if (state.hasEstimatedInitialLayout) {
            doInitialAllocateContainers(ctx);
        }
    });

    useImperativeHandle(forwardedRef, () => createImperativeHandle(ctx, scheduleCommit), []);

    useEffect(() => {
        return () => {
            // Reconnect idle subscriptions after Strict Mode tears down pending timers.
            state.viewabilityPairs = undefined;
        };
    }, [state]);

    // Run pending scroll to end after props have settled.
    useLayoutEffect(() => {
        state.scrollRequest?.pendingEnd?.();
    });

    useEffect(() => {
        if (!Platform.isWeb || usesBootstrapInitialScroll) {
            return;
        }

        advanceCurrentInitialScrollSession(ctx);
    }, [ctx, usesBootstrapInitialScroll]);

    const fns = useMemo(
        () => ({
            getRenderedItem: (key: string, containerId: number, onReadIndex?: () => void, from = ctx) =>
                getRenderedItem(from, key, containerId, onReadIndex, state),
            onMomentumScrollBegin: (event: NativeSyntheticEvent<NativeScrollEvent>) => {
                state.isMomentumScrolling = true;
                set$(ctx, "isScrollActive", true);
                armUserScrollSettle(ctx);
                state.props.onMomentumScrollBegin?.(event as any);
            },
            onMomentumScrollEnd: (event: NativeSyntheticEvent<NativeScrollEvent>) => {
                onScroll(ctx, event, false);
                settleUserScroll(ctx);
                // This should be handled by checkFinishedScrollFrame in the scroll handler
                // but just in case it doesn't setup the falback
                checkFinishedScrollFallback(ctx);

                state.props.onMomentumScrollEnd?.(event as any);
            },
            onScroll: (event: NativeSyntheticEvent<NativeScrollEvent>) => onScroll(ctx, event),
            onScrollBeginDrag: (event: NativeSyntheticEvent<NativeScrollEvent>) => {
                state.isMomentumScrolling = false;
                state.userScrollContentSize = undefined;
                state.scheduledWork.cancel(WorkKey.endFollowRearm);
                state.isDragging = true;
                if (resumeJumpBuffer(state)) state.triggerCalculateItemsInView?.();
                if (state.initialScrollAnchor) clearInitialScrollAnchor(state);
                recordViewabilityInteraction(ctx);
                interruptUserScroll(ctx);
                state.props.onUserScroll?.();
                prepareReachedEdgeForNextUserScroll(ctx);
                state.props.onScrollBeginDrag?.(event as any);
            },
            onScrollEnd: () => prepareReachedEdgeForNextUserScroll(ctx),
            onScrollEndDrag: (event: NativeSyntheticEvent<NativeScrollEvent>) => {
                onScroll(ctx, event, false);
                state.isDragging = false;
                syncScrollActive(ctx);
                // Suspend from release through momentum, including delayed or missing pairs.
                state.userScrollContentSize = getContentSize(ctx);
                armUserScrollSettle(ctx);
                state.props.onScrollEndDrag?.(event as any);
            },
        }),
        [],
    );

    const { animatedScrollY, ...scrollHandler } = useStickyScrollHandler(
        StickyHeader ? undefined : stickyHeaderIndices,
        horizontal,
        ctx,
        fns.onScroll,
        combinedRef,
        !!renderScrollComponent && !nativeAnimatedScrollViewInternal,
        dataLength,
    );
    // Only style and sticky changes should invalidate every mounted container.
    const containerStyle = useMemo(
        () => ({
            anchoredEndSpace: !!anchoredEndSpace,
            animatedScrollY,
            columnWrapperStyle: columnStyle,
            contentContainerAlignItems: contentContainerStyle.alignItems,
            contentExtentComponentInternal,
            horizontal: !!horizontal,
            numColumns: numColumnsProp,
            positionComponentInternal,
            rtl,
            StickyHeader,
            showImmediately: nextProps.showImmediately,
            stickyHeaderIndicesSet: nextProps.stickyHeaderIndicesSet,
            synchronous: !!Controller,
        }),
        [
            !!anchoredEndSpace,
            animatedScrollY,
            !!columnStyle,
            columnStyle?.rowGap,
            columnStyle?.columnGap,
            columnStyle?.gap,
            contentContainerStyle.alignItems,
            contentExtentComponentInternal,
            horizontal,
            numColumnsProp,
            positionComponentInternal,
            rtl,
            nextProps.showImmediately,
            nextProps.stickyHeaderIndicesSet,
            StickyHeader,
            !!Controller,
        ],
    );
    const refreshControlElement = refreshControl as React.ReactElement<{ progressViewOffset?: number }> | undefined;

    return (
        <ContainerStyleContext.Provider value={containerStyle}>
            <CommitListInputs commit={commitInputs} />
            <ListComponent
                {...scrollHandler}
                {...restProps}
                {...(Controller && adapter?.getScrollViewNativeID
                    ? { nativeID: adapter.getScrollViewNativeID(restProps.nativeID) }
                    : undefined)}
                alignItemsAtEnd={alignItemsAtEnd}
                autoscrollToTopThreshold={
                    typeof maintainVisibleContentPositionProp === "object"
                        ? maintainVisibleContentPositionProp?.autoscrollToTopThreshold
                        : undefined
                }
                canRender={canRender}
                contentContainerStyle={contentContainerStyle}
                contentInset={contentInset}
                flowColumns={
                    !Platform.isWeb &&
                    !horizontal &&
                    numColumnsProp > 1 &&
                    !getFixedItemSize &&
                    !overrideItemLayout &&
                    !positionComponentInternal &&
                    !stickyHeaderIndices?.length
                        ? numColumnsProp
                        : undefined
                }
                freshDataTransitionEpoch={freshDataTransitionEpoch}
                getRenderedItem={fns.getRenderedItem}
                horizontal={horizontal!}
                initialContentOffset={initialContentOffset}
                ListEmptyComponent={dataLength === 0 ? ListEmptyComponent : undefined}
                ListFooterComponent={ListFooterComponent}
                ListFooterComponentStyle={ListFooterComponentStyle}
                ListHeaderComponent={ListHeaderComponent}
                listProps={nextProps}
                onInternalScrollBeginDrag={fns.onScrollBeginDrag}
                onInternalScrollEnd={fns.onScrollEnd}
                onInternalScrollEndDrag={fns.onScrollEndDrag}
                onLayout={onLayout!}
                onLayoutFooter={onLayoutFooter}
                onMomentumScrollBegin={fns.onMomentumScrollBegin}
                onMomentumScrollEnd={fns.onMomentumScrollEnd}
                onScroll={disconnectScroll ? undefined : scrollHandler.onScroll}
                recycleItems={recycleItems}
                refreshControl={
                    refreshControlElement
                        ? stylePaddingTopState > 0
                            ? React.cloneElement(refreshControlElement, {
                                  progressViewOffset:
                                      (refreshControlElement.props.progressViewOffset ?? 0) + stylePaddingTopState,
                              })
                            : refreshControlElement
                        : onRefresh && (
                              <RefreshControl
                                  onRefresh={onRefresh}
                                  progressViewOffset={(progressViewOffset || 0) + stylePaddingTopState}
                                  refreshing={!!refreshing}
                              />
                          )
                }
                renderScrollComponent={renderScrollComponent}
                scrollAdjustHandler={state.scrollAdjustHandler}
                scrollController={
                    !Platform.isWeb && Controller ? (
                        <SynchronousScroll
                            Controller={Controller}
                            ctx={ctx}
                            nativeWindow={nativeWindow}
                            resolveScrollTagRef={controller.resolveScrollTagRef}
                            sparseScroll={disconnectScroll}
                        />
                    ) : null
                }
                scrollElement={scrollElementResolved}
                scrollEventThrottle={0}
                snapToIndices={snapToIndices}
                stickyHeaderIndices={stickyHeaderIndices}
                style={style}
                useWindowScroll={useWindowScrollResolved}
            />
        </ContainerStyleContext.Provider>
    );
});

// Install incoming inputs before the scroll surface and rows run their layout effects.
// An interrupted render never reaches this sibling.
function CommitListInputs({ commit }: { commit: () => void }) {
    useLayoutEffect(commit);
    return null;
}
