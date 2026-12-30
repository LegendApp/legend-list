import type * as React from "react";
import type { Key } from "react";

import type { LegendListListenerType, ListenerTypeValueMap } from "@/state/state";

export type SynchronousScrollControllerProps = {
    generation?: number;
    /** @internal Retry once the parent scroll ref has attached. */
    resolveScrollTagRef?: { current: (() => void) | null };
    scrollViewRef: React.RefObject<unknown>;
    onScrollbarDrag?: (dragging: boolean) => void;
    /** @internal Latest applied offset for a matching data generation and viewport. */
    readOffsetRef?: { current: ((generation: number, height: number) => number | null) | null };
    /** @internal Only list-owned iOS containers have fully observable layout changes. */
    cacheRowGeometry?: boolean;
    initialPlacement?: { offset: number; height: number; content: number; follow: boolean; pending: boolean };
    onInitialPlacement?: () => void;
    prepareCommands?: boolean;
    suppressScrollEvents?: boolean;
    windowDistance?: number;
    estimatedSize?: number;
    onWindow?: (window: {
        /** Position before the proposed step, in scroll coordinates. */
        currentOffset: number;
        offset: number;
        before: number;
        after: number;
        speed: number;
        content: number;
        viewport: number;
    }) => void;
    onPrepareScroll: (offset: number | null, currentOffset?: number, animated?: boolean) => void;
};

export type SynchronousScrollAdapter = {
    /** @internal Select first-mount rows and end-following behavior for the iOS controller. */
    getOpening?(props: object, placing: boolean, minHeight?: unknown): { seed: boolean; follow: boolean } | undefined;
    getController(): React.ComponentType<SynchronousScrollControllerProps> | undefined;
    /** @internal Pin sticky rows directly on the scroll host when supported. */
    getStickyHeader?(): React.ComponentType<any> | undefined;
    /** @internal Identify an opted-in scroll host while preserving its user-provided ID. */
    getScrollViewNativeID?(nativeID: string | undefined): string | undefined;
};

export interface Insets {
    top: number;
    left: number;
    bottom: number;
    right: number;
}

export interface LayoutRectangle {
    x: number;
    y: number;
    width: number;
    height: number;
}

export interface NativeScrollEvent {
    contentOffset: { x: number; y: number };
    contentSize: { width: number; height: number };
    layoutMeasurement: { width: number; height: number };
    contentInset: Insets;
    zoomScale: number;
    /** Native event emission time in milliseconds, when available. */
    timestamp?: number;
}

export interface NativeSyntheticEvent<T> {
    nativeEvent: T;
}

export type ViewStyle = Record<string, unknown>;
export type StyleProp<T> = T | T[] | null | undefined | false;

export type AdaptiveRender = "normal" | "light";
export type AdaptiveRenderChangeReason = "initial" | "ready" | "scroll";

export interface AdaptiveRenderConfig {
    /**
     * Mode to use before the list is ready to render.
     * @default "normal"
     */
    initialMode?: AdaptiveRender;

    /**
     * Scroll velocity in pixels per millisecond above which items should switch to light mode.
     * @default 3 native, 6 web
     */
    enterVelocity?: number;

    /**
     * Scroll velocity in pixels per millisecond below which items can return to normal mode.
     * @default 1 native, 3 web
     */
    exitVelocity?: number;

    /**
     * Time to wait without velocity above exitVelocity before returning to normal mode.
     * @default 250
     */
    exitDelay?: number;

    /**
     * Called when the list-level adaptive render changes.
     */
    onChange?: (mode: AdaptiveRender, reason: AdaptiveRenderChangeReason) => void;
}

// Base ScrollView props with exclusions
export type BaseScrollViewProps<TScrollView> = Omit<
    TScrollView,
    | "contentOffset"
    | "maintainVisibleContentPosition"
    | "stickyHeaderIndices"
    | "removeClippedSubviews"
    | "children"
    | "onScroll"
>;

export type DataSourceOperation =
    /** Removes and inserts logical items at `index`. Inserted items begin with estimated layout. */
    | { type: "splice"; index: number; deleteCount: number; insertCount: number }
    /** Moves a retained range to `to`, where `to` is evaluated after removing the range. */
    | { type: "move"; from: number; to: number; count: number }
    /** Rerenders a retained range and optionally invalidates its known scroll-axis geometry. */
    | { type: "update"; index: number; count: number; layout: "preserve" | "invalidate" }
    /** Requests full safe reconciliation when a precise incremental description is unavailable. */
    | { type: "reset" };

export interface DataSourceMutationBatch {
    /** Source length after every operation in this batch has been applied. */
    length: number;
    /** Ordered operations whose indexes refer to the result of each preceding operation. */
    operations: DataSourceOperation[];
    /** Source length before this atomic batch. */
    previousLength: number;
    /** Revision observed before this atomic batch. */
    previousRevision: number;
    /** Current monotonic source revision after this atomic batch. */
    revision: number;
}

export interface LegendListDataSource<ItemT> {
    /** Returns the item at a logical index, or `undefined` when that item is not currently loaded. */
    getItem(index: number): ItemT | undefined;

    /** Optional reverse lookup for keys the list has not prepared yet. */
    getIndex?(key: string): number | undefined;

    /** Returns the stable unique key for a logical index without requiring the item to be loaded. */
    getKey(index: number): string;

    /** Returns the current logical item count, including unloaded items. */
    getLength(): number;

    /** Returns the monotonically increasing revision represented by the current readable source state. */
    getRevision(): number;

    /**
     * Subscribes to atomic, ordered mutation batches emitted after the source reaches its new readable state.
     * Returns a cleanup callback that releases the listener.
     */
    subscribe(listener: (batch: DataSourceMutationBatch) => void): () => void;
}

export interface LegendListDataSourceRenderItemProps<
    ItemT,
    TItemType extends string | number | undefined = string | number | undefined,
> {
    dataSource: LegendListDataSource<ItemT>;
    extraData: any;
    index: number;
    item: ItemT | undefined;
    type: TItemType;
}

export interface LegendListArrayDataModeProps<ItemT, TItemType extends string | undefined> {
    /**
     * Array of items to render in the list.
     * @required when using data mode
     */
    data: ReadonlyArray<ItemT>;

    /**
     * Callback to render each item in the list.
     * To use hooks in an item component, return that component from this callback.
     * @required when using data mode
     */
    renderItem: (props: LegendListRenderItemProps<ItemT, TItemType>) => React.ReactNode;

    children?: never;
    dataSource?: never;
}

export interface LegendListDataSourceModeProps<ItemT, TItemType extends string | undefined> {
    children?: never;
    data?: never;

    /**
     * Indexed source that owns logical item access, stable identity, and precise mutation notifications.
     */
    dataSource: LegendListDataSource<ItemT>;

    /**
     * Renders a loaded item or an unloaded logical item represented by `item: undefined`.
     */
    renderItem: (props: LegendListDataSourceRenderItemProps<ItemT, TItemType>) => React.ReactNode;
}

export type LegendListDataMode<ItemT, TItemType extends string | undefined = string | undefined> =
    | LegendListArrayDataModeProps<ItemT, TItemType>
    | LegendListDataSourceModeProps<ItemT, TItemType>;

// Core props for children mode
interface ChildrenModeProps {
    /**
     * React children elements to render as list items.
     * Each child will be treated as an individual list item.
     * @required when using children mode
     */
    children: React.ReactNode;

    data?: never;
    dataSource?: never;
    renderItem?: never;
}

// Shared Legend List specific props
interface LegendListSpecificProps<ItemT, TItemType extends string | undefined> {
    /**
     * If true, aligns items at the end of the list.
     * @default false
     */
    alignItemsAtEnd?: boolean;

    /**
     * Keeps selected items mounted even when they scroll out of view.
     * @default undefined
     */
    alwaysRender?: AlwaysRenderConfig;

    /**
     * Style applied to each column's wrapper view.
     */
    columnWrapperStyle?: ColumnWrapperStyle;

    /**
     * Identity token for the dataset represented by `data`.
     * Change this when replacing the current dataset with a different logical dataset.
     */
    dataKey?: Key;

    /**
     * Version token that forces the list to treat data as updated even when the array reference is stable.
     * Increment or change this when mutating the data array in place.
     */
    dataVersion?: Key;

    /**
     * Distance in pixels to pre-render items ahead of the visible area.
     * @default 250
     */
    drawDistance?: number;

    /**
     * Opt into native scroll preparation with the adapter from
     * `@legendapp/list-synchronous-scroll`. Unsupported platforms and list layouts use ordinary scrolling.
     */
    synchronous?: SynchronousScrollAdapter;

    /**
     * Clip ordinary native item containers, including their separators, to their layout bounds.
     * Set true for the whole list or return true for items whose content stays within their bounds.
     * Sticky headers and custom position wrappers keep control of their own overflow.
     * @default false
     */
    clipItemOverflow?: boolean | ((item: ItemT, index: number) => boolean);

    /**
     * Initial estimate of item size in pixels. The first visible items can raise
     * a supplied estimate. Later measurements can lower it gradually at idle.
     * Use getItemType for lists with different row sizes.
     * @default undefined
     */
    estimatedItemSize?: number;

    /**
     * Estimated size of the ScrollView in pixels, a hint for the first render to improve performance
     * @default undefined
     */
    estimatedListSize?: { height: number; width: number };

    /**
     * Extra data to trigger re-rendering when changed.
     */
    extraData?: any;

    /**
     * In case items always have a fixed size, you can provide a function to return it.
     * Change extraData when the fixed sizes returned by this callback change.
     */
    getFixedItemSize?: (item: ItemT, index: number, type: TItemType) => number | undefined;

    /**
     * Returns a stable item type used for pooling and size estimation.
     */
    getItemType?: (item: ItemT, index: number) => TItemType;

    /**
     * Component to render between items, receiving the leading item as prop.
     */
    ItemSeparatorComponent?: React.ComponentType<{ leadingItem: ItemT }>;

    /**
     * When true, the list initializes scrolled to the last item.
     * Overrides `initialScrollIndex` and `initialScrollOffset` when data is available.
     * @default false
     */
    initialScrollAtEnd?: boolean;

    /**
     * Index to scroll to initially.
     * @default 0
     */
    initialScrollIndex?:
        | number
        | {
              index: number;
              viewOffset?: number | undefined;
              viewPosition?: number | undefined;
              /** Alignment used only when the item exceeds the viewport. Omit to preserve viewPosition. */
              viewPositionFallback?: "start" | "end";
          };

    /**
     * Initial scroll position in pixels.
     * @default 0
     */
    initialScrollOffset?: number;

    /**
     * Custom equality function to detect semantically unchanged items.
     */
    itemsAreEqual?: (itemPrevious: ItemT, item: ItemT, index: number, data: readonly ItemT[]) => boolean;

    /**
     * Function to extract a unique key for each item.
     */
    keyExtractor?: (item: ItemT, index: number) => string;

    /**
     * Component or element to render when the list is empty.
     */
    ListEmptyComponent?: React.ComponentType<any> | React.ReactElement | null | undefined;

    /**
     * Component or element to render below the list.
     */
    ListFooterComponent?: React.ComponentType<any> | React.ReactElement | null | undefined;

    /**
     * Style for the footer component.
     */
    ListFooterComponentStyle?: StyleProp<ViewStyle> | undefined;

    /**
     * Component or element to render above the list.
     */
    ListHeaderComponent?: React.ComponentType<any> | React.ReactElement | null | undefined;

    /**
     * Style for the header component.
     */
    ListHeaderComponentStyle?: StyleProp<ViewStyle> | undefined;

    /**
     * Estimated height of the ListHeaderComponent. Provide this when the expected header height
     * is known before layout so that only the items actually visible below the header are rendered
     * on the initial frame, rather than a full screen's worth of items that are hidden behind it.
     * The measured header size still replaces this value after layout.
     */
    estimatedHeaderSize?: number;

    /**
     * If true, auto-scrolls to end when new items are added.
     * Use an options object to opt into specific triggers and control whether that scroll is animated.
     * Setting false pauses maintenance while retaining end-follow intent. Re-enabling resumes
     * that intent even if content grew beyond the threshold; user or list navigation releases it.
     * While paused, isFollowingEnd reports the retained intent.
     * With a native screen reader enabled, unowned accessibility scrolls toward the start
     * release following. Assistive-tech scrolls during library animations are not detected.
     * @default false
     */
    maintainScrollAtEnd?: boolean | MaintainScrollAtEndOptions;

    /**
     * Distance threshold in percentage of screen size to trigger maintainScrollAtEnd.
     * @default 0.1
     */
    maintainScrollAtEndThreshold?: number;

    /**
     * Maintains visibility of content.
     * - size (default: true) stabilizes during size/layout changes while scrolling.
     * - data (default: false) stabilizes when the data array changes.
     * - shouldRestorePosition can opt out specific items from data-change anchoring.
     * - anchor picks the visible item that stays in place: the first with "start" or the last with "end".
     * - autoscrollToTopThreshold animates to the start after anchoring near the start.
     * - undefined (default) enables scroll stabilization but skips data-change anchoring.
     * - true enables both JS behaviors; false disables both.
     * Native maintainVisibleContentPosition is enabled when either size or data stabilization is enabled.
     */
    maintainVisibleContentPosition?: boolean | MaintainVisibleContentPositionConfig<ItemT>;

    /**
     * Keeps an item visually anchored to the start by adding trailing space when the content below it underflows.
     */
    anchoredEndSpace?: AnchoredEndSpaceConfig;

    /**
     * Adjusts the effective end content inset for web lists without replacing the base contentInset.
     * The adjustment is also rendered as real content padding so the browser scroll range includes it.
     */
    contentInsetEndAdjustment?: number;

    /**
     * Number of columns to render items in.
     * @default 1
     */
    numColumns?: number;

    /**
     * Force RTL mode for this list instance.
     * When undefined, uses React Native's global I18nManager.isRTL.
     * On web, a horizontal list without it follows the direction of its scroller. With `scrollElement`
     * or `useWindowScroll` it always does.
     * @default undefined
     */
    rtl?: boolean;

    /**
     * Called when scrolling reaches the end within onEndReachedThreshold.
     */
    onEndReached?: ((info: { distanceFromEnd: number }) => void) | null | undefined;

    /**
     * How close to the end (in fractional units of visible length) to trigger onEndReached.
     * @default 0.5
     */
    onEndReachedThreshold?: number | null | undefined;

    /**
     * Called when an item's size changes.
     */
    onItemSizeChanged?: (info: {
        size: number;
        previous: number;
        index: number;
        itemKey: string;
        itemData: ItemT;
    }) => void;

    /**
     * Called after the initial render work completes.
     */
    onLoad?: (info: { elapsedTimeInMs: number }) => void;

    /**
     * Called after layout and initial scrolling complete, including after a
     * dataKey reset. Unlike onLoad, this runs for each initial placement cycle.
     * Ordinary data updates do not trigger it unless they restart initial placement.
     */
    onReady?: () => void;

    /**
     * Called when list layout metrics change.
     */
    onMetricsChange?: (metrics: LegendListMetrics) => void;

    /**
     * Called when the first visible item changes. This is emitted from the core range calculation and is cheaper than
     * viewability tracking when you only need to follow the item at the top of the viewport.
     */
    onFirstVisibleItemChanged?: (info: { index: number; item: ItemT; key: string }) => void;

    /**
     * Configures the adaptive render signal. Items can use this to render a lighter version while scrolling quickly.
     */
    experimental_adaptiveRender?: AdaptiveRenderConfig;

    /**
     * Keeps a newly recycled item laid out but invisible until its size has been measured, so it is never painted at
     * the estimated position it was recycled to.
     *
     * This trades a possible flash at the wrong position for an extra render and native commit per recycled row, so it
     * is worth enabling only for lists with dynamically sized items whose estimates are visibly wrong. Items with a
     * size from `getFixedItemSize`, or with an already measured size, are exact and render immediately either way.
     *
     * Sticky headers are intentionally excluded. They are painted from a scroll-driven interpolation rather than the
     * committed position, so hiding them would blink a header out mid-scroll without preventing a flash.
     *
     * @default false
     */
    experimental_hideItemsUntilMeasured?: boolean;

    /**
     * Function to call when the user pulls to refresh.
     */
    onRefresh?: () => void;

    /**
     * Called once per accepted user gesture, in either direction: native drag (including
     * momentum), web wheel/touch movement, non-repeated scroll keydown, or scrollbar drag.
     * Wheel input at a boundary is ignored unless navigation is active. Without wheel
     * momentum metadata, gesture boundaries are inferred from timing, direction and force.
     * iOS status-bar scrolling emits on native onScrollToTop unless accessibility motion
     * already reported it during the animation.
     * With a native screen reader enabled, otherwise unowned scroll motion with stable
     * content/viewport size is inferred as accessibility input (including focus navigation),
     * once per burst; motion toward the start releases end following. Library animations
     * and controller/native-ref command windows mask assistive-tech scrolling.
     * Native commands bypassing the list and its refs (e.g. Reanimated scrollTo worklets)
     * cannot be distinguished from accessibility input while a screen reader is on; call
     * cancelScroll() on the JS thread before that navigation to release end following.
     * Layout/clamp/MVCP events and commands through the list or its refs do not emit it.
     * @experimental Native pointer/wheel-only input without a screen reader is not detected.
     * Web scrollbar detection requires pointer events in a measurable, non-overlay gutter.
     */
    onUserScroll?: () => void;

    /** Called when the list scrolls. */
    onScroll?: (event: NativeSyntheticEvent<NativeScrollEvent>) => void;

    /**
     * Called when scrolling reaches the start within onStartReachedThreshold.
     */
    onStartReached?: ((info: { distanceFromStart: number }) => void) | null | undefined;

    /**
     * How close to the start (in fractional units of visible length) to trigger onStartReached.
     * @default 0.5
     */
    onStartReachedThreshold?: number | null | undefined;

    /**
     * Called when the sticky header changes.
     */
    onStickyHeaderChange?: (info: { index: number; item: any }) => void;

    /**
     * Called when the viewability of items changes.
     */
    onViewableItemsChanged?: OnViewableItemsChanged<ItemT> | undefined;

    /**
     * Customize layout for multi-column lists, such as allowing items to span multiple columns.
     */
    overrideItemLayout?: (
        layout: { span?: number },
        item: ItemT,
        index: number,
        maxColumns: number,
        extraData?: any,
    ) => void;

    /**
     * Offset in pixels for the refresh indicator.
     * @default 0
     */
    progressViewOffset?: number;

    /**
     * If true, recycles item views for better performance.
     * @default false
     */
    recycleItems?: boolean;

    /**
     * Opt-in: mounts items on the first commit on Fabric and web using `estimatedListSize`
     * or the window size instead of waiting for layout. Best used with known item sizes.
     * Wrong size estimates or an initial scroll target can shift the first frame once the
     * measured viewport corrects the range.
     * @default false
     */
    showImmediately?: boolean;

    /**
     * Ref to the underlying ScrollView component.
     */
    refScrollView?: React.Ref<any>;

    /**
     * If true, shows a refresh indicator.
     * @default false
     */
    refreshing?: boolean;

    /**
     * Render custom ScrollView component.
     * Note: When using `stickyHeaderIndices`, you must provide an Animated ScrollView component.
     * @default (props) => <ScrollView {...props} />
     */
    renderScrollComponent?: (props: any) => React.ReactElement | null;

    /**
     * Array of item indices to use as snap points. Pass a new array when the indices or their order change.
     */
    snapToIndices?: number[];

    /**
     * Configuration for determining item viewability.
     */
    viewabilityConfig?: ViewabilityConfig;

    /**
     * Pairs of viewability configs and their callbacks for tracking visibility.
     */
    viewabilityConfigCallbackPairs?: ViewabilityConfigCallbackPairs<ItemT> | undefined;

    /**
     * Array of child indices determining which children get docked to the top of the screen when scrolling.
     * For example, passing stickyHeaderIndices={[0]} will cause the first child to be fixed to the top of the scroll view.
     * Not supported in conjunction with horizontal={true}.
     * @default undefined
     */
    stickyHeaderIndices?: number[];

    /**
     * Configuration for sticky headers.
     * @default undefined
     */
    stickyHeaderConfig?: StickyHeaderConfig;

    /**
     * Web only: when true, listens to window/body scrolling instead of rendering a scrollable list container.
     * @default false
     */
    useWindowScroll?: boolean;
}

type ItemEventCallbackKeys =
    | "onFirstVisibleItemChanged"
    | "onItemSizeChanged"
    | "onViewableItemsChanged"
    | "viewabilityConfigCallbackPairs";

type ItemEventCallbacks<ItemT> = Pick<LegendListSpecificProps<ItemT, string | undefined>, ItemEventCallbackKeys>;

export type LegendListPropsBase<
    ItemT,
    TScrollViewProps = Record<string, any>,
    TItemType extends string | undefined = string | undefined,
> = BaseScrollViewProps<TScrollViewProps> &
    LegendListSpecificProps<ItemT, TItemType> &
    (LegendListArrayDataModeProps<ItemT, TItemType> | ChildrenModeProps);

// Source event payloads include unloaded items; layout callbacks require loaded items.
export type LegendListDataSourcePropsBase<
    ItemT,
    TScrollViewProps = Record<string, any>,
    TItemType extends string | undefined = string | undefined,
> = BaseScrollViewProps<TScrollViewProps> &
    Omit<LegendListSpecificProps<ItemT, TItemType>, ItemEventCallbackKeys> &
    LegendListDataSourceModeProps<ItemT, TItemType> &
    ItemEventCallbacks<ItemT | undefined>;

export interface MaintainVisibleContentPositionConfig<ItemT = any> {
    /**
     * Which visible item stays in place when sizes or data change. "start" keeps the first visible item in place
     * and "end" keeps the last. Defaults to "end" for lists with both alignItemsAtEnd and maintainScrollAtEnd,
     * and "start" otherwise.
     */
    anchor?: "start" | "end";
    /**
     * After anchoring, animates to the start if the pre-adjustment offset was at or within this threshold.
     * Use with `data: true` to animate after prepending rows.
     */
    autoscrollToTopThreshold?: number;
    data?: boolean;
    size?: boolean;
    shouldRestorePosition?: (item: ItemT, index: number, data: readonly ItemT[]) => boolean;
}

export interface AnchoredEndSpaceReadyInfo {
    anchorIndex: number | undefined;
    anchorKey: string | undefined;
    size: number;
}

export interface ScrollToEndOptions {
    animated?: boolean;
    viewOffset?: number;
}

export interface AnchoredEndSpaceConfig {
    /** Index of the item whose row should remain anchored when trailing space is added. */
    anchorIndex: number;
    /** Desired distance from the viewport's start edge to the anchored row. */
    anchorOffset?: number;
    /** Optional cap for the anchor item's contribution to its row size. */
    anchorMaxSize?: number;
    /** Called whenever the resolved trailing space changes. */
    onSizeChanged?: (size: number) => void;
    /** Called once the anchor and every row after it have authoritative sizes. */
    onReady?: (info: AnchoredEndSpaceReadyInfo) => void;
}

export interface StickyHeaderConfig {
    /**
     * Specifies how far from the top edge sticky headers should start sticking.
     * Useful for scenarios with a fixed navbar or header, where sticky elements pin below it..
     * @default 0
     */
    offset?: number;

    /**
     * Component to render as a backdrop behind the sticky header.
     * @default undefined
     */
    backdropComponent?: React.ComponentType<any> | React.ReactElement | null | undefined;
}

export interface AlwaysRenderConfig {
    top?: number;
    bottom?: number;
    indices?: number[];
    keys?: string[];
}

export interface MaintainScrollAtEndOnOptions {
    /** Follow only additions that preserve every existing item key in order. */
    dataAppend?: boolean;
    dataChange?: boolean;
    footerLayout?: boolean;
    itemLayout?: boolean;
    layout?: boolean;
}

export interface MaintainScrollAtEndOptions {
    /**
     * Whether maintainScrollAtEnd should animate when it scrolls to the end.
     */
    animated?: boolean;
    /**
     * Which events should keep the list pinned to the end.
     * - If omitted, object values default to all triggers.
     * - If provided, only the keys set to `true` are enabled.
     */
    on?: MaintainScrollAtEndOnOptions;
}

export interface ColumnWrapperStyle {
    rowGap?: number;
    gap?: number;
    columnGap?: number;
}

export interface LegendListMetrics {
    headerSize: number;
    footerSize: number;
}

export interface LegendListAverageItemSize {
    average: number;
    count: number;
}

export interface LegendListRenderItemProps<
    ItemT,
    TItemType extends string | number | undefined = string | number | undefined,
> {
    data: readonly ItemT[];
    extraData: any;
    index: number;
    item: ItemT;
    type: TItemType;
}

export type LegendListState = {
    activeStickyIndex: number;
    contentLength: number;
    data: readonly any[];
    dataKey?: Key;
    elementAtIndex: (index: number) => any;
    end: number;
    endBuffered: number;
    /** Distance to the physical scroll edge, including the trailing inset. */
    distanceFromEnd: number;
    isFollowingEnd: boolean;
    isAtEnd: boolean;
    isAtStart: boolean;
    isNearEnd: boolean;
    isNearStart: boolean;
    isEndReached: boolean;
    isStartReached: boolean;
    isWithinMaintainScrollAtEndThreshold: boolean;
    getAverageItemSizes: () => Record<string, LegendListAverageItemSize>;
    indexByKey: (key: string) => number | undefined;
    listen: {
        // Keep legacy implementations assignable while inferring values for every listener key.
        <T extends Exclude<LegendListListenerType, "isFollowingEnd">>(
            listenerType: T,
            callback: (value: Pick<ListenerTypeValueMap, LegendListListenerType>[T]) => void,
        ): () => void;
        <T extends LegendListListenerType>(
            listenerType: T,
            callback: (value: Pick<ListenerTypeValueMap, LegendListListenerType>[T]) => void,
        ): () => void;
    };
    listenToPosition: (key: string, callback: (value: number) => void) => () => void;
    positionAtIndex: (index: number) => number;
    positionByKey: (key: string) => number | undefined;
    scroll: number;
    scrollLength: number;
    scrollVelocity: number;
    /** The known size, or undefined until the item has been prepared or measured. */
    sizeAtIndex: (index: number) => number | undefined;
    sizes: Map<string, number>;
    start: number;
    startBuffered: number;
};

export type LegendListRef = {
    /** Releases waitForInteraction viewability tracking and recalculates the visible items. */
    recordInteraction?(): void;

    /** Cancels queued and active scrolling, settles its promise, and stops at the observed offset. */
    cancelScroll(): void;
    /** Scrolls by stable item identity through prepends; resolves without scrolling if the key is missing or removed. */
    scrollToKey(params: { key: string; animated?: boolean; viewOffset?: number; viewPosition?: number }): Promise<void>;
    /**
     * Captures an item's key and viewport offset, holding it through layout changes by default.
     * Omit key to use the first visible item; set hold to false to read without side effects.
     * Returns undefined before initial placement, during dataset replacement, or if no item is found.
     * While following at the end, returns the anchor without interrupting end following.
     */
    anchorVisibleContent(options?: { key?: string; hold?: boolean }): { key: string; offset: number } | undefined;
    /**
     * Clears internal virtualization caches.
     * @param options - Cache clearing options.
     * @param options.mode - `sizes` clears measurement caches. `full` also clears key/position caches.
     */
    clearCaches(options?: { mode?: "sizes" | "full" }): void;

    /**
     * Displays the scroll indicators momentarily.
     */
    flashScrollIndicators(): void;

    /**
     * Returns the native ScrollView component reference.
     */
    getNativeScrollRef(): any;

    /**
     * Returns the underlying animatable scroll component reference.
     */
    getAnimatableRef(): any;

    /**
     * Returns the scroll responder instance for handling scroll events.
     */
    getScrollableNode(): any;

    /**
     * Returns the ScrollResponderMixin for advanced scroll handling.
     */
    getScrollResponder(): any;

    /**
     * Returns the internal state of the scroll virtualization.
     */
    getState(): LegendListState;

    /**
     * Reports an externally measured content inset. Pass null/undefined to clear.
     * Values are merged on top of props/animated/native insets.
     */
    reportContentInset(inset?: Partial<Insets> | null): void;

    /**
     * Scrolls a specific index into view.
     * @param params - Parameters for scrolling.
     * @param params.animated - If true, animates the scroll. Default: true.
     * @param params.index - The index to scroll to.
     * @param params.itemOffset - Region start measured from the item's start along the scroll axis. Default: 0 when itemLength is provided.
     * @param params.itemLength - Region length along the scroll axis. Default: 0 when itemOffset is provided. Omit both to reveal the whole item.
     * @param params.viewportMargin - Space to keep clear at the start and end of the viewport along the scroll axis.
     * The region should be within the item. A visible region does not scroll; otherwise its nearest edge aligns inside the margins. A region larger than the available space aligns its start.
     */
    scrollIndexIntoView(params: {
        animated?: boolean | undefined;
        index: number;
        itemOffset?: number;
        itemLength?: number;
        viewportMargin?: { start?: number; end?: number };
    }): Promise<void>;

    /**
     * Scrolls a specific item into view.
     * @param params - Parameters for scrolling.
     * @param params.animated - If true, animates the scroll. Default: true.
     * @param params.item - The item to scroll to.
     * @param params.itemOffset - Region start measured from the item's start along the scroll axis. Default: 0 when itemLength is provided.
     * @param params.itemLength - Region length along the scroll axis. Default: 0 when itemOffset is provided. Omit both to reveal the whole item.
     * @param params.viewportMargin - Space to keep clear at the start and end of the viewport along the scroll axis.
     * The region should be within the item. A visible region does not scroll; otherwise its nearest edge aligns inside the margins. A region larger than the available space aligns its start.
     */
    scrollItemIntoView(params: {
        animated?: boolean | undefined;
        item: any;
        itemOffset?: number;
        itemLength?: number;
        viewportMargin?: { start?: number; end?: number };
    }): Promise<void>;

    /**
     * Scrolls to the end of the list.
     * @param options - Options for scrolling.
     * @param options.animated - If true, animates the scroll. Default: true.
     * @param options.viewOffset - Offset from the target position.
     */
    scrollToEnd(options?: ScrollToEndOptions): Promise<void>;

    /**
     * Scrolls to a specific index in the list.
     * @param params - Parameters for scrolling.
     * @param params.animated - If true, animates the scroll. Default: true.
     * @param params.index - The index to scroll to.
     * @param params.viewOffset - Offset from the target position.
     * @param params.viewPosition - Position of the item in the viewport (0 to 1).
     */
    scrollToIndex(params: {
        animated?: boolean | undefined;
        index: number;
        viewOffset?: number | undefined;
        viewPosition?: number | undefined;
        /** Alignment used only when the item exceeds the viewport. Omit to preserve viewPosition. */
        viewPositionFallback?: "start" | "end";
    }): Promise<void>;

    /**
     * Scrolls to a specific item in the list.
     * @param params - Parameters for scrolling.
     * @param params.animated - If true, animates the scroll. Default: true.
     * @param params.item - The item to scroll to.
     * @param params.viewOffset - Offset from the target position.
     * @param params.viewPosition - Position of the item in the viewport (0 to 1).
     */
    scrollToItem(params: {
        animated?: boolean | undefined;
        item: any;
        viewOffset?: number | undefined;
        viewPosition?: number | undefined;
        /** Alignment used only when the item exceeds the viewport. Omit to preserve viewPosition. */
        viewPositionFallback?: "start" | "end";
    }): Promise<void>;

    /**
     * Scrolls to a specific offset in pixels.
     * @param params - Parameters for scrolling.
     * @param params.offset - The pixel offset to scroll to.
     * @param params.animated - If true, animates the scroll. Default: true.
     */
    scrollToOffset(params: { offset: number; animated?: boolean | undefined }): Promise<void>;

    /**
     * Sets a measured item size and recalculates list positions as needed.
     * @param itemKey - The key of the item whose size changed.
     * @param size - The measured item size.
     */
    setItemSize(itemKey: string, size: Pick<LayoutRectangle, "height" | "width">): void;

    /**
     * Sets whether scroll processing is enabled.
     * @param enabled - If true, scroll processing is enabled.
     */
    setScrollProcessingEnabled(enabled: boolean): void;

    /**
     * Sets or adds to the offset of the visible content anchor.
     * @param value - The offset to set or add.
     * @param animated - If true, uses Animated to animate the change.
     */
    setVisibleContentAnchorOffset(value: number | ((val: number) => number)): void;
};

export interface ViewToken<ItemT = any> {
    containerId: number;
    index: number;
    isViewable: boolean;
    item: ItemT;
    key: string;
}

export interface ViewAmountToken<ItemT = any> extends ViewToken<ItemT> {
    percentOfScroller: number;
    percentVisible: number;
    /**
     * Viewport size used for this measurement, with any integration-reported
     * occlusion (for example a keyboard) already subtracted.
     */
    scrollSize: number;
    size: number;
    sizeVisible: number;
}

export interface ViewabilityConfigCallbackPair<ItemT = any> {
    onViewableItemsChanged?: OnViewableItemsChanged<ItemT>;
    viewabilityConfig: ViewabilityConfig;
}

export type ViewabilityConfigCallbackPairs<ItemT> = ViewabilityConfigCallbackPair<ItemT>[];

export interface OnViewableItemsChangedInfo<ItemT> {
    changed: Array<ViewToken<ItemT>>;
    end: number;
    endBuffered: number;
    start: number;
    startBuffered: number;
    viewableItems: Array<ViewToken<ItemT>>;
}

export type OnViewableItemsChanged<ItemT> = ((info: OnViewableItemsChangedInfo<ItemT>) => void) | null;

export interface ViewabilityConfig {
    /**
     * A unique ID to identify this viewability config. Required when using multiple configs.
     */
    id?: string;

    /**
     * Minimum amount of time (in milliseconds) that an item must be physically viewable before the
     * viewability callback will be fired. A high number means that scrolling through content without
     * stopping will not mark the content as viewable. Reported items leaving view are marked as no
     * longer viewable immediately. Re-entering items must stay visible for the full duration again.
     * Infinity prevents new items from becoming viewable without scheduling a timer.
     */
    minimumViewTime?: number | undefined;

    /**
     * Distance in pixels from the viewport's start edge to exclude from viewability calculations.
     * This changes viewability callbacks only; it does not affect rendering, scrolling, padding,
     * or content insets. Negative and non-finite values are treated as 0.
     * @default 0
     */
    startOffset?: number | undefined;

    /**
     * Percent of viewport that must be covered for a partially occluded item to count as
     * "viewable", 0-100. Fully visible items are always considered viewable. A value of 0 means
     * that a single pixel in the viewport makes the item viewable, and a value of 100 means that
     * an item must be either entirely visible or cover the entire viewport to count as viewable.
     */
    viewAreaCoveragePercentThreshold?: number | undefined;

    /**
     * Similar to `viewAreaCoveragePercentThreshold`, but considers the percent of the item that is visible,
     * rather than the fraction of the viewable area it covers.
     */
    itemVisiblePercentThreshold?: number | undefined;

    /**
     * Nothing is considered viewable until the user scrolls or `recordInteraction` is called after
     * render.
     */
    waitForInteraction?: boolean | undefined;
}

export type ViewabilityCallback<ItemT = any> = (viewToken: ViewToken<ItemT>) => void;
export type ViewabilityAmountCallback<ItemT = any> = (viewToken: ViewAmountToken<ItemT>) => void;

export interface LegendListRecyclingState<T> {
    index: number;
    item: T;
    prevIndex: number | undefined;
    prevItem: T | undefined;
}

export interface ScrollIndexWithOffset {
    index: number;
    viewOffset?: number;
    viewPosition?: number;
    /** Alignment used only when the item exceeds the viewport. Omit to preserve viewPosition. */
    viewPositionFallback?: "start" | "end";
}

export interface ScrollIndexWithOffsetPosition extends ScrollIndexWithOffset {
    viewPosition?: number;
}

export interface ScrollIndexWithOffsetAndContentOffset extends ScrollIndexWithOffsetPosition {
    contentOffset?: number;
}
