import type { Key } from "react";
import * as React from "react";

import type { IndexedData } from "@/core/IndexedData";
import type { ListLayout } from "@/core/LayoutStore";
import type { ScheduledWork } from "@/core/ScheduledWork";
import type { ScrollAdjustHandler } from "@/core/ScrollAdjustHandler";
import type {
    AnchoredEndSpaceConfig,
    DataSourceMutationBatch,
    Insets,
    LayoutRectangle,
    LegendListDataSource,
    LegendListDataSourcePropsBase,
    LegendListPropsBase,
    LegendListRef,
    NativeScrollEvent,
    NativeSyntheticEvent,
    ScrollIndexWithOffsetAndContentOffset,
    ViewabilityConfigCallbackPairs,
    ViewStyle,
} from "@/types.base";
import type { StylesAsSharedValue } from "@/typesInternal";
import type { DrawDistanceMode } from "@/utils/getEffectiveDrawDistance";

export type { BaseScrollViewProps, LegendListDataSourcePropsBase, LegendListPropsBase } from "@/types.base";

export type ScrollAdjustmentSource = "data" | "item-size" | "layout";

export interface ScrollEventTargetLike {
    addEventListener(type: string, listener: (...args: any[]) => void): void;
    removeEventListener(type: string, listener: (...args: any[]) => void): void;
}

export interface ScrollableNodeLike {
    scrollLeft?: number;
    scrollTop?: number;
}

export interface LegendListScrollerRef {
    flashScrollIndicators(): void;
    getCurrentScrollOffset?(): number;
    getRawScrollOffset?(): number;
    isScrollInRange?(): boolean;
    getContentNode?(): unknown;
    getMaxScrollOffset?(): number;
    getNativeScrollRef?(): unknown;
    getScrollEventTarget?(): ScrollEventTargetLike | null;
    getScrollableNode(): ScrollableNodeLike | null;
    getScrollResponder(): unknown;
    scrollTo(options: { animated?: boolean; x?: number; y?: number }): void;
    scrollToEnd(options?: { animated?: boolean }): void;
}

export interface MaintainVisibleContentPositionNormalized<ItemT = any> {
    autoscrollToTopThreshold?: number;
    data: boolean;
    size: boolean;
    shouldRestorePosition?: (item: ItemT, index: number, data: readonly ItemT[]) => boolean;
}

export interface MaintainScrollAtEndNormalized {
    animated: boolean;
    onLayout: boolean;
    onItemLayout: boolean;
    onDataChange: boolean | "append";
    onFooterLayout: boolean;
}

export interface ThresholdSnapshot {
    scroll: number;
    contentSize: number;
    data: readonly unknown[] | LegendListDataSource<unknown> | undefined;
    dataLength?: number;
    dataRevision?: number;
    didRearmForData?: boolean;
    isRequestPending?: boolean;
}

export type MaintainingScrollAtEndState = "pending-instant" | "pending-animated" | "instant" | "animated";

export interface ScrollRequest {
    resolve: () => void;
    waiting?: boolean;
    pendingEnd?: () => void;
    stopAnimation?: boolean;
    supersededOffsets?: { min: number; max: number; origin: number };
}

export interface ScrollTarget {
    animated?: boolean;
    /** Absolute and end targets include the contentContainerStyle minimum; item targets align to rows. */
    clampToContentContainerMinSize?: boolean;
    index?: number;
    key?: string;
    isInitialScroll?: boolean;
    itemSize?: number;
    offset: number;
    precomputedWithViewOffset?: boolean;
    targetOffset?: number;
    viewOffset?: number;
    viewPosition?: number;
    /** Alignment used only when the item exceeds the viewport. Omit to preserve viewPosition. */
    viewPositionFallback?: "start" | "end";
}

export type BootstrapInitialScrollSession = {
    mountFrameCount: number;
    passCount: number;
    needsReevaluation?: boolean;
    scroll: number;
    seedContentOffset: number;
    visibleIndices?: readonly number[];
};

type ScrollViewport = { offset: number; stickyIndex: number };

export type InternalScrollTarget = ScrollTarget & {
    deferJumpBuffer?: boolean;
    endRetry?: { size?: number; offset: number };
    approachOffset?: number;
    rejectedNativeOffset?: number;
    sourceViewport?: ScrollViewport & {
        keys: Set<string>;
        origin?: ScrollViewport;
        awaitingCommit?: boolean;
        jump?: { index: number; offset: number; dispatch?: () => void; restore: () => void };
    };
    canSeekToStartEdge?: boolean;
    isScrollToEnd?: boolean;
    /** Web retries reissued after an animated scroll settled short of its recomputed target. */
    landingRetries?: number;
    /** Offset the latest landing retry started from, used to stop when the scroll makes no progress. */
    landingRetryFrom?: number;
    kind?: "end";
    measuredInitialEnd?: boolean;
    waitForInitialScrollCompletionFrame?: boolean;
};

interface InternalInitialScrollTarget extends ScrollIndexWithOffsetAndContentOffset {
    kind?: "index" | "end" | "offset";
    bootstrap?: BootstrapInitialScrollSession;
    completion?: {
        pendingOffset?: number;
        nativeDispatch?: "sent" | "retried";
    };
    preserveForBottomPadding?: boolean;
    preserveForFooterLayout?: boolean;
}

type LegendListPropsInternal = (
    | LegendListPropsBase<any, Record<string, any>, string | undefined>
    | LegendListDataSourcePropsBase<any, Record<string, any>, string | undefined>
) & {
    data: readonly any[];
    renderItem: (props: any) => React.ReactNode;
};

export interface ContainerItemMetadata {
    dataSource?: LegendListDataSource<any>;
    data: readonly any[];
    dataChangeEpoch: number;
    fixedItemSize?: number;
    getFixedItemSize?: LegendListPropsInternal["getFixedItemSize"];
    getItemType: LegendListPropsInternal["getItemType"];
    itemData: any;
    itemIndex: number;
    itemType?: string;
}

export interface PendingDataComparison {
    isAppend?: boolean;
    byIndex: Array<0 | 1 | 2 | undefined>;
    nextData: readonly unknown[];
    previousData: readonly unknown[];
}

export type AverageSizes = Record<string, { num: number; avg: number }>;

export type AnchoredEndSpaceOwner = "list" | "scroll";

/**
 * Wraps the native content extent of a vertical list so an integration can publish its shrink on
 * its own commit path. Horizontal lists aren't wrapped.
 */
export interface ContentExtentComponentInternalProps {
    children: React.ReactNode;
    /** Extent React is committing, including the footer and gaps. */
    committedSize: number;
    contentAlignItems?: ViewStyle["alignItems"];
    contentRowGap?: number;
    footer?: React.ReactNode;
}

/** An inset from a keyboard integration. */
export interface ReportedInset extends Partial<Insets> {
    /** While the keyboard is open, the inset from before it opened, without the fixed part. */
    resting?: number;
    /** The static content inset. */
    fixed?: number;
}

// Internal bridge for integrations, not part of the public list ref contract.
// Keyboard integrations report occlusion separately from scroll-range insets.
export interface LegendListInternalRef extends LegendListRef {
    reportViewabilityInsetEndInternal?: (inset: number) => void;
    reportContentInsetForScrollInternal?: (
        inset: Parameters<LegendListRef["reportContentInset"]>[0],
        options?: ContentInsetForScrollOptions,
    ) => void;
}

export interface ContentInsetForScrollOptions {
    /**
     * Move an initial scroll-at-end with this inset while the list is still opening. The inset's owner
     * moves the content itself, but it may start from an offset the list has since left. Only for an
     * owner that moves the content once per inset change.
     */
    keepInitialScrollAtEnd?: boolean;
}

export interface CollectionChange extends DataSourceMutationBatch {
    /** @internal */
    relocate?: (index: number, purpose: "anchor" | "size" | "render") => number;
}

interface DataSourceChange {
    anchors?: Map<string, number>;
    // A reset supersedes every incremental edit before the next commit.
    batches: DataSourceMutationBatch[] | null;
}

export type NativeRenderWindow = { offset: number; before: number; after: number; speed: number };

export interface InternalState {
    viewabilityInsetEnd?: number;
    /** Adjustments requested before the list was ready, applied on the next frame or when it becomes ready. */
    initialMountAdjusts?: Array<() => void>;
    anchoredEndSpacePendingReady?: boolean;
    anchoredEndSpaceReadyAnchorIndex?: number;
    anchoredEndSpaceReadyAnchorKey?: string;
    averageSizes: AverageSizes;
    containerItemKeys: Map<string, number>;
    committedDataLength: number;
    containerSlots: Array<{ generation: number; item?: ContainerItemMetadata }>;
    dataChangeEpoch: number;
    dataChangeKeyExtractorChanged?: boolean;
    dataChangeNeedsScrollUpdate: boolean;
    freshDataTransitionEpoch: number;
    handledFreshDataTransitionEpoch: number;
    dataSourceChange?: DataSourceChange;
    dataSourceSpanInvalidationIndex?: number;
    deferredPublicOnScrollEvent?: NativeSyntheticEvent<NativeScrollEvent>;
    didColumnsChange?: boolean;
    didDataChange?: boolean;
    didFinishInitialScroll?: boolean;
    didFullDrawDistancePrewarm?: boolean;
    drawDistanceLimit?: number;
    didLoad?: boolean;
    didMeasureHeader?: boolean;
    didContainersLayout?: boolean;
    edgeReachedGate?: "closed" | "prepared" | "consumed-start" | "consumed-end";
    edgeReachedGateScroll?: number;
    endBuffered: number;
    endNoBuffer: number | null;
    endReachedSnapshot: ThresholdSnapshot | undefined;
    firstFullyOnScreenIndex: number | undefined;
    initialScrollAnchor?: InternalInitialScrollTarget & { lastRequestOffset?: number; lastRequestTime?: number };
    hasEstimatedInitialLayout?: boolean;
    prewarmAfterFirstPaint?: boolean;
    hasHadNonEmptyData: boolean;
    hasScrolled?: boolean;
    hasViewabilityInteraction?: boolean;
    idCache: string[];
    indexedData: IndexedData<any>;
    idsInView: string[];
    ignoreScrollFromMVCP?: { lt?: number; gt?: number };
    ignoreScrollFromMVCPIgnored?: boolean;
    indexByKey: Map<string, number>;
    layoutDataChangeEpoch?: number;
    initialScroll: InternalInitialScrollTarget | undefined;
    isDragging?: boolean;
    isEndReached: boolean | null;
    isFirst?: boolean;
    isStartReached: boolean | null;
    isUnmounted?: boolean;
    lastLayout: LayoutRectangle | undefined;
    lastFirstVisibleItemCallback?: { index: number; key: string };
    androidContentSize?: number;
    lastNativeScroll?: number;
    lastNativeScrollTime?: number;
    nativeScrollGeometry?: { content: number; length: number };
    accessibilityScrollEvent?: {
        scroll: number;
        content: number;
        length: number;
        adjust: number;
        time?: number;
        blocked: boolean;
        direction: number;
    };
    lastScrollAdjustForHistory?: number;
    itemSizeAdjustForHistory?: number;
    loadStartTime: number;
    pendingEndMeasurements?: Set<string>;
    isMomentumScrolling?: boolean;
    // Content size at release while a user gesture awaits settlement.
    userScrollContentSize?: number;
    layoutAdjustmentEpoch?: number;
    endFollowInterrupted?: boolean;
    visibleContentAnchor?: { key: string; offset: number; sizeOnly?: true };
    measuringContainersInLayout?: boolean;
    maintainingScrollAtEnd?: MaintainingScrollAtEndState;
    mvcpAnchorLock?: {
        id: string;
        position: number;
        quietPasses: number;
        expiresAt: number;
    };
    contentInsetOverride?: Partial<Insets> | null;
    nativeContentInset?: Insets;
    needsOtherAxisSize?: boolean;
    otherAxisSize?: number;
    pendingNativeMVCPAdjust?: {
        amount: number;
        furthestProgressTowardAmount: number;
        manualApplied: number;
        startScroll: number;
    };
    pendingMaintainScrollAtEnd?: boolean;
    pendingDataComparison?: PendingDataComparison;
    pendingDataSourceChange?: DataSourceChange;
    pendingStartEdgeSeek?: { observedOffset?: number };
    scrollRequest?: ScrollRequest;
    observeNativeWindow?: boolean;
    readOffsetRef?: { current: ((generation: number, height: number) => number | null) | null };
    onScrollTargetChanged?: () => void;
    nativeMeasurement?: NativeRenderWindow & { generation: number; viewport: number };
    synchronousScrollActive?: boolean;
    scrollbarDragging?: boolean;
    scrollPreparation?: {
        animated?: boolean;
        source: number;
        destination: number;
        generation: number;
        landing?: number;
        holdEnd: boolean;
        release: (refreshRows?: boolean) => void;
    };
    layout?: ListLayout;
    containerSyncAdjust?: number;
    previousData?: readonly unknown[];

    queuedInitialLayout?: boolean | undefined;
    reprocessCurrentScroll?: () => void;
    refScroller: React.RefObject<LegendListScrollerRef | null>;
    renderRangeProjectionSettleAt?: number;
    scroll: number;
    scrollAdjustHandler: ScrollAdjustHandler;
    scrollForNextCalculateItemsInView:
        | {
              top: number | null;
              bottom: number | null;
              containsVisibleRange?: (top: number, bottom: number) => boolean;
          }
        | undefined;
    scrollHistory: Array<{ scroll: number; time: number }>;
    nativeEventClockOffset?: number;
    lastFastFlingAt?: number;
    scrollBufferDirection?: -1 | 1;
    scrollingTo?: InternalScrollTarget | undefined;
    scrollTargetPinnedRange?: { end: number; start: number };
    horizontalRTLScrollType?: "normal" | "inverted" | "negative";
    scrollInputRange?: { endBuffered: number; startBuffered: number };
    scrollLastCalculate?: number;
    scrollLength: number;
    scrollPending: number;
    scrollProcessingEnabled: boolean;
    scrollTime: number;
    scheduledWork: ScheduledWork;
    // Estimates retained across remounts or resets. Live measurements belong to sizesKnown.
    sizes: Map<string, number>;
    sizesKnown: Map<string, number>;
    fixedItemSizeKeys?: Set<string>;
    startBuffered: number;
    startNoBuffer: number | null;
    startReachedSnapshot: ThresholdSnapshot | undefined;
    stickyContainerPool: Set<number>;
    stickyScrollRange?: {
        position: number;
        currentIndex: number;
        indices: Set<number>;
        sorted: boolean;
    };
    timeoutSetPaddingTop?: any;
    totalSize: number;
    triggerCalculateItemsInView?: (params?: {
        preparingIndex?: boolean;
        doMVCP?: boolean;
        dataChanged?: boolean;
        drawDistanceMode?: DrawDistanceMode;
        nativeWindow?: NativeRenderWindow;
        observeOnly?: boolean;
        nativeStartEdgeJump?: boolean;
        forceFullItemPositions?: boolean;
        refreshFixedSizes?: boolean;
        mvcpAdjustmentSource?: ScrollAdjustmentSource;
        initialLayout?: boolean;
        scrollVelocity?: number;
        estimateByType?: boolean;
    }) => void;
    userScrollAnchorReset?: {
        keys: Set<string>;
    };
    viewabilityPairs: ViewabilityConfigCallbackPairs<any> | undefined;
    props: {
        alignItemsAtEnd: boolean;
        alignItemsAtEndPaddingEnabled: boolean;
        animatedProps: StylesAsSharedValue<Record<string, any>>;
        anchoredEndSpace: AnchoredEndSpaceConfig | undefined;
        anchoredEndSpaceOwner: AnchoredEndSpaceOwner;
        /** Provided by integrations that apply end space outside React. */
        contentExtentComponentInternal?: React.ComponentType<ContentExtentComponentInternalProps>;
        contentContainerAlignItems: ViewStyle["alignItems"] | undefined;
        contentContainerMinSize?: number;
        alwaysRenderIndicesSet: Set<number>;
        contentInset: Insets | undefined;
        data: readonly any[];
        dataSource?: LegendListDataSource<any>;
        dataKey: Key | undefined;
        dataVersion: Key | undefined;
        drawDistance: number;
        contentInsetEndAdjustment: number | undefined;
        estimatedItemSize: number | undefined;
        hasExplicitEstimate?: boolean;
        getFixedItemSize: LegendListPropsInternal["getFixedItemSize"];
        getItemType: LegendListPropsInternal["getItemType"];
        hasItemLayoutAnimationInternal?: boolean;
        showImmediately?: boolean;
        hideItemsUntilMeasured: LegendListPropsInternal["experimental_hideItemsUntilMeasured"];
        hasReliableKeyExtractor: boolean;
        horizontal: boolean;
        rtl?: boolean;
        itemsAreEqual: LegendListPropsInternal["itemsAreEqual"];
        keyExtractor: LegendListPropsInternal["keyExtractor"];
        maintainScrollAtEnd: MaintainScrollAtEndNormalized | undefined;
        maintainScrollAtEndThreshold: number | undefined;
        maintainVisibleContentPosition: MaintainVisibleContentPositionNormalized;
        numColumns: number;
        onEndReached: LegendListPropsInternal["onEndReached"];
        onEndReachedThreshold: number | null | undefined;
        adaptiveRender: LegendListPropsInternal["experimental_adaptiveRender"];
        onItemSizeChanged: LegendListPropsInternal["onItemSizeChanged"];
        onLoad: LegendListPropsInternal["onLoad"];
        onReady: LegendListPropsInternal["onReady"];
        onMomentumScrollBegin: LegendListPropsInternal["onMomentumScrollBegin"];
        onMomentumScrollEnd: LegendListPropsInternal["onMomentumScrollEnd"];
        onMetricsChange: LegendListPropsInternal["onMetricsChange"];
        onUserScroll: LegendListPropsInternal["onUserScroll"];
        onScroll: LegendListPropsInternal["onScroll"];
        onScrollBeginDrag: LegendListPropsInternal["onScrollBeginDrag"];
        onScrollEndDrag: LegendListPropsInternal["onScrollEndDrag"];
        onStartReached: LegendListPropsInternal["onStartReached"];
        onStartReachedThreshold: number | null | undefined;
        onStickyHeaderChange: LegendListPropsInternal["onStickyHeaderChange"];
        onFirstVisibleItemChanged: LegendListPropsInternal["onFirstVisibleItemChanged"];
        viewabilityConfig: LegendListPropsInternal["viewabilityConfig"];
        overrideItemLayout: LegendListPropsInternal["overrideItemLayout"];
        recycleItems: boolean;
        renderItem: LegendListPropsInternal["renderItem"];
        scrollBuffer?: number;
        snapToIndices: number[] | undefined;
        positionComponentInternal: React.ComponentType<any> | undefined;
        stickyHeaderIndicesArr: number[];
        stickyHeaderIndicesSet: Set<number>;
        stylePaddingBottom: number | undefined;
        stylePaddingLeft: number | undefined;
        stylePaddingRight: number | undefined;
        stylePaddingTop: number | undefined;
        useWindowScroll: boolean;
        hasExternalScroll?: boolean;
    };
}

export interface ViewableRange<T> {
    end: number;
    endBuffered: number;
    items: T[];
    start: number;
    startBuffered: number;
}

export type GetRenderedItemResult<ItemT> = {
    index: number;
    item: ItemT;
    renderedItem: React.ReactNode;
    type?: string;
};
export type GetRenderedItem = (
    key: string,
    containerId: number,
    onReadIndex?: () => void,
) => GetRenderedItemResult<any> | null;

// biome-ignore lint/complexity/noBannedTypes: This is correct
export type TypedForwardRef = <T, P = {}>(
    render: (props: P, ref: React.Ref<T>) => React.ReactElement | null,
) => (props: P & React.RefAttributes<T>) => React.ReactElement | null;

export const typedForwardRef = React.forwardRef as TypedForwardRef;

export type TypedMemo = <T extends React.ComponentType<any>>(
    Component: T,
    propsAreEqual?: (
        prevProps: Readonly<React.ComponentProps<T>>,
        nextProps: Readonly<React.ComponentProps<T>>,
    ) => boolean,
) => T & { displayName?: string };

export const typedMemo = React.memo as TypedMemo;
