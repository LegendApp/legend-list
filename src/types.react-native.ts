import type * as React from "react";
import type {
    Insets,
    NativeScrollEvent,
    NativeSyntheticEvent,
    ScrollView,
    ScrollViewProps,
    StyleProp,
    View,
    ViewStyle,
} from "react-native";

import type {
    AnchoredEndSpaceConfig,
    LegendListDataSourcePropsBase,
    LegendListPropsBase,
    LegendListRef as LegendListRefBase,
    LegendListState as LegendListStateBase,
} from "@/types.base";

export type {
    AdaptiveRender,
    AdaptiveRenderChangeReason,
    AdaptiveRenderConfig,
    AlwaysRenderConfig,
    AnchoredEndSpaceConfig,
    ColumnWrapperStyle,
    Insets,
    LayoutRectangle,
    LegendListArrayDataModeProps,
    LegendListAverageItemSize,
    LegendListDataMode,
    LegendListDataSource,
    LegendListDataSourceModeProps,
    LegendListDataSourceRenderItemProps,
    LegendListMetrics,
    LegendListRecyclingState,
    LegendListRenderItemProps,
    MaintainScrollAtEndOnOptions,
    MaintainScrollAtEndOptions,
    MaintainVisibleContentPositionConfig,
    NativeScrollEvent,
    NativeSyntheticEvent,
    OnViewableItemsChanged,
    OnViewableItemsChangedInfo,
    ScrollIndexWithOffset,
    ScrollIndexWithOffsetAndContentOffset,
    ScrollIndexWithOffsetPosition,
    StickyHeaderConfig,
    StyleProp,
    SynchronousScrollAdapter,
    SynchronousScrollControllerProps,
    ViewAmountToken,
    ViewabilityAmountCallback,
    ViewabilityCallback,
    ViewabilityConfig,
    ViewabilityConfigCallbackPair,
    ViewabilityConfigCallbackPairs,
    ViewStyle,
    ViewToken,
} from "@/types.base";

type LegendListPropsOverrides<Props> = Omit<
    Props,
    | "anchoredEndSpace"
    | "contentInsetEndAdjustment"
    | "onScroll"
    | "refScrollView"
    | "renderScrollComponent"
    | "ListHeaderComponentStyle"
    | "ListFooterComponentStyle"
> & {
    anchoredEndSpace?: AnchoredEndSpaceConfig;
    onScroll?: (event: NativeSyntheticEvent<NativeScrollEvent>) => void;
    refScrollView?: React.Ref<React.ComponentRef<typeof ScrollView>>;
    renderScrollComponent?: (props: ScrollViewProps) => React.ReactElement<ScrollViewProps>;
    ListHeaderComponentStyle?: StyleProp<ViewStyle> | undefined;
    ListFooterComponentStyle?: StyleProp<ViewStyle> | undefined;
};

export type LegendListProps<
    ItemT = any,
    TItemType extends string | undefined = string | undefined,
> = LegendListPropsOverrides<LegendListPropsBase<ItemT, ScrollViewProps, TItemType>>;

export type LegendListDataSourceProps<
    ItemT = any,
    TItemType extends string | undefined = string | undefined,
> = LegendListPropsOverrides<LegendListDataSourcePropsBase<ItemT, ScrollViewProps, TItemType>>;

export type LegendListRef = Omit<
    LegendListRefBase,
    "getAnimatableRef" | "getNativeScrollRef" | "getScrollResponder" | "reportContentInset"
> & {
    /** Call cancelScroll() before scrolling it directly so end following and list scrolling stop first. */
    getAnimatableRef(): React.ComponentRef<typeof ScrollView>;
    /** Call cancelScroll() before scrolling it directly so end following and list scrolling stop first. */
    getNativeScrollRef(): React.ComponentRef<typeof ScrollView>;
    getScrollResponder(): ReturnType<React.ComponentRef<typeof ScrollView>["getScrollResponder"]>;
    reportContentInset(inset?: Partial<Insets> | null): void;
};

export type LegendListState = Omit<LegendListStateBase, "elementAtIndex"> & {
    elementAtIndex: (index: number) => React.ComponentRef<typeof View> | null | undefined;
};

export type LegendListComponent = <ItemT = any>(
    props: LegendListProps<ItemT> & React.RefAttributes<LegendListRef>,
) => React.ReactElement | null;

export type LegendListDataSourceComponent = <ItemT = any>(
    props: LegendListDataSourceProps<ItemT> & React.RefAttributes<LegendListRef>,
) => React.ReactElement | null;
