// biome-ignore lint/style/useImportType: Required by prebuild to keep TSX React runtime imports explicit.
import * as React from "react";
import { useCallback, useLayoutEffect } from "react";

import { Containers } from "@/components/Containers";
import { DevNumbers } from "@/components/DevNumbers";
import { ListComponentScrollView } from "@/components/ListComponentScrollView";
import { getAutoOtherAxisStyle } from "@/components/listComponentStyles";
import { ScrollAdjust } from "@/components/ScrollAdjust";
import { SnapWrapper } from "@/components/SnapWrapper";
import { ENABLE_DEVMODE } from "@/constants";
import { IsNewArchitecture } from "@/constants-platform";
import { interruptUserScroll } from "@/core/cancelScroll";
import { doMaintainScrollAtEnd, reissueClampedNativeEndScroll } from "@/core/doMaintainScrollAtEnd";
import type { ScrollAdjustHandler } from "@/core/ScrollAdjustHandler";
import { setFooterSize, setHeaderSize } from "@/core/updateContentMetrics";
import { useStableRenderComponent } from "@/hooks/useStableRenderComponent";
import { LayoutView } from "@/platform/LayoutView";
import { Platform } from "@/platform/Platform";
import { isScreenReaderEnabled } from "@/platform/screenReader";
import type {
    LayoutChangeEvent,
    LayoutRectangle,
    LooseScrollView,
    LooseScrollViewProps,
    NativeScrollEvent,
    NativeSyntheticEvent,
    ViewStyle,
} from "@/platform/scrollview-types";
import { View } from "@/platform/ViewComponents";
import { useArr$, useListContext } from "@/state/state";
import { type GetRenderedItem, type LegendListPropsBase, typedMemo } from "@/types.internal";
import { IS_DEV } from "@/utils/devEnvironment";
import { getComponent } from "@/utils/getComponent";
import { extractPadding } from "@/utils/helpers";
import { isHorizontalRTL } from "@/utils/rtl";

interface ListComponentProps<ItemT>
    extends Omit<
        LegendListPropsBase<ItemT, LooseScrollViewProps> & { scrollEventThrottle: number | undefined },
        | "contentContainerStyle"
        | "data"
        | "estimatedItemSize"
        | "drawDistance"
        | "maintainScrollAtEnd"
        | "maintainScrollAtEndThreshold"
        | "maintainVisibleContentPosition"
        | "refScrollView"
        | "renderScrollComponent"
        | "style"
    > {
    autoscrollToTopThreshold: number | undefined;
    contentContainerStyle: ViewStyle;
    horizontal: boolean;
    initialContentOffset: number | undefined;
    freshDataTransitionEpoch: number;
    refScrollView: React.Ref<LooseScrollView | null>;
    getRenderedItem: GetRenderedItem;
    onScroll: (event: NativeSyntheticEvent<NativeScrollEvent>) => void;
    onLayout: (event: LayoutChangeEvent) => void;
    onLayoutFooter?: (rect: LayoutRectangle, fromLayoutEffect: boolean) => void;
    onInternalScrollBeginDrag?: (event: NativeSyntheticEvent<NativeScrollEvent>) => void;
    onInternalScrollEndDrag?: (event: NativeSyntheticEvent<NativeScrollEvent>) => void;
    onInternalScrollEnd?: () => void;
    renderScrollComponent?: (props: LooseScrollViewProps) => React.ReactElement | null;
    style: ViewStyle;
    canRender: boolean;
    scrollAdjustHandler: ScrollAdjustHandler;
    snapToIndices: number[] | undefined;
    stickyHeaderIndices: number[] | undefined;
    useWindowScroll?: boolean;
    scrollElement?: HTMLElement | null;
}

// biome-ignore lint/nursery/noShadow: const function name shadowing is intentional
const AlignItemsAtEndSpacer = typedMemo(function AlignItemsAtEndSpacer({ horizontal }: { horizontal: boolean }) {
    const [alignItemsAtEndPadding = 0] = useArr$(["alignItemsAtEndPadding"]);

    if (alignItemsAtEndPadding <= 0) {
        return null;
    }

    return (
        <View
            style={
                horizontal
                    ? { flexShrink: 0, width: alignItemsAtEndPadding }
                    : { flexShrink: 0, height: alignItemsAtEndPadding }
            }
        >
            {null}
        </View>
    );
});

// biome-ignore lint/nursery/noShadow: const function name shadowing is intentional
export const ListComponent = typedMemo(function ListComponent<ItemT>({
    autoscrollToTopThreshold,
    canRender,
    freshDataTransitionEpoch,
    style,
    contentContainerStyle,
    horizontal,
    initialContentOffset,
    recycleItems,
    ItemSeparatorComponent,
    alignItemsAtEnd: _alignItemsAtEnd,
    onScroll,
    onScrollToTop,
    onLayout,
    ListHeaderComponent,
    ListHeaderComponentStyle,
    ListFooterComponent,
    ListFooterComponentStyle,
    ListEmptyComponent,
    getRenderedItem,
    refScrollView,
    renderScrollComponent,
    onLayoutFooter,
    onInternalScrollBeginDrag,
    onInternalScrollEndDrag,
    onInternalScrollEnd,
    scrollAdjustHandler,
    snapToIndices,
    stickyHeaderConfig,
    stickyHeaderIndices,
    useWindowScroll = false,
    scrollElement,
    ...rest
}: ListComponentProps<ItemT>) {
    const { live: ctx, render: renderCtx } = useListContext();
    const maintainVisibleContentPosition = renderCtx.state.props.maintainVisibleContentPosition;
    const [anchoredEndSpaceSize = 0, otherAxisSize = 0, initialEndOffset] = useArr$([
        "anchoredEndSpaceSize",
        "otherAxisSize",
        "initialEndOffset",
    ]);
    const shouldRenderAlignItemsAtEndSpacer = renderCtx.state.props.alignItemsAtEndPaddingEnabled;
    const shouldMaterializeAnchoredEndSpace =
        !!renderCtx.state.props.anchoredEndSpace &&
        renderCtx.state.props.anchoredEndSpaceOwner === "list" &&
        anchoredEndSpaceSize > 0;
    let anchoredEndSpaceStyle: ViewStyle | undefined;
    if (shouldMaterializeAnchoredEndSpace) {
        const paddingEnd = horizontal ? (isHorizontalRTL(renderCtx.state) ? "Left" : "Right") : "Bottom";
        anchoredEndSpaceStyle = {
            [`padding${paddingEnd}`]: extractPadding({}, contentContainerStyle, paddingEnd) + anchoredEndSpaceSize,
        };
    }
    const isReservingInitialEnd = initialEndOffset === null && renderCtx.state.props.data.length > 0;
    const contentOffset = initialEndOffset ?? initialContentOffset;
    const pendingContentInsetEnd = renderCtx.state.props.pendingContentInsetEndInternal;
    const pendingInsetStyle: ViewStyle | undefined =
        pendingContentInsetEnd === undefined
            ? undefined
            : {
                  paddingBottom:
                      extractPadding({}, contentContainerStyle, "Bottom") +
                      Math.max(pendingContentInsetEnd, anchoredEndSpaceSize),
              };
    const autoOtherAxisStyle = getAutoOtherAxisStyle({
        horizontal,
        needsOtherAxisSize: renderCtx.state.needsOtherAxisSize,
        otherAxisSize,
    });

    const CustomScrollComponent = useStableRenderComponent<LooseScrollViewProps, LooseScrollViewProps, LooseScrollView>(
        renderScrollComponent,
        (props: LooseScrollViewProps, ref) => ({ ...props, ref }) as LooseScrollViewProps,
    );

    // Use renderScrollComponent if provided, otherwise a regular ScrollView
    const ScrollComponent = renderScrollComponent ? CustomScrollComponent : ListComponentScrollView;

    const SnapOrScroll: React.ComponentType<any> = snapToIndices
        ? SnapWrapper
        : (ScrollComponent as React.ComponentType<any>);

    const updateFooterSize = useCallback(
        (size: number, afterSizeUpdate?: () => void) => {
            const didFooterSizeChange = setFooterSize(ctx, size);
            afterSizeUpdate?.();

            if (didFooterSizeChange && ctx.state.props.maintainScrollAtEnd?.onFooterLayout) {
                doMaintainScrollAtEnd(ctx);
            }
        },
        [ctx],
    );

    useLayoutEffect(() => {
        // Handle header/footer getting toggled on and off, remove header/footer size when they are not present
        if (!ListHeaderComponent) {
            setHeaderSize(ctx, 0);
        }
        if (!ListFooterComponent) {
            updateFooterSize(0);
        }
    }, [ListHeaderComponent, ListFooterComponent, ctx, updateFooterSize]);

    const onScrollToTopInternal = useCallback(
        (event: NativeSyntheticEvent<NativeScrollEvent>) => {
            interruptUserScroll(ctx);
            const accessibility = ctx.state.accessibilityScrollEvent;
            // UIKit completion can trail the final subpixel frames beyond the burst idle gap.
            const alreadyReported =
                isScreenReaderEnabled() &&
                accessibility?.time !== undefined &&
                !accessibility.blocked &&
                accessibility.direction === -1 &&
                accessibility.scroll <= 1;
            if (accessibility) accessibility.time = undefined;
            if (!alreadyReported) ctx.state.props.onUserScroll?.();
            onScrollToTop?.(event);
        },
        [ctx, onScrollToTop],
    );

    const { onContentSizeChange } = rest;
    const onContentSizeChangeInternal = useCallback(
        (width: number, height: number) => {
            reissueClampedNativeEndScroll(ctx);
            onContentSizeChange?.(width, height);
        },
        [ctx, onContentSizeChange],
    );

    const onLayoutHeader = useCallback(
        (rect: LayoutRectangle) => {
            const size = rect[horizontal ? "width" : "height"];
            setHeaderSize(ctx, size);
        },
        [ctx, horizontal],
    );

    const onLayoutFooterInternal = useCallback(
        (rect: LayoutRectangle, fromLayoutEffect: boolean) => {
            const size = rect[horizontal ? "width" : "height"];
            updateFooterSize(size, () => {
                onLayoutFooter?.(rect, fromLayoutEffect);
            });
        },
        [horizontal, onLayoutFooter, updateFooterSize],
    );

    const footer = ListFooterComponent && (
        <LayoutView onLayoutChange={onLayoutFooterInternal} style={ListFooterComponentStyle}>
            {getComponent(ListFooterComponent)}
        </LayoutView>
    );
    const renderRows = canRender && !ListEmptyComponent;
    const extentFooter =
        IsNewArchitecture && Platform.OS !== "web" && !horizontal && ctx.state.props.contentExtentComponentInternal
            ? footer
            : undefined;
    const rowGap = extentFooter && (contentContainerStyle.rowGap ?? contentContainerStyle.gap);

    return (
        <SnapOrScroll
            {...rest}
            {...(Platform.OS === "web"
                ? ScrollComponent === ListComponentScrollView
                    ? { onInternalScrollEnd, scrollElement, useWindowScroll }
                    : {}
                : {
                      onContentSizeChange: onContentSizeChangeInternal,
                      onScrollBeginDrag: onInternalScrollBeginDrag,
                      onScrollEndDrag: onInternalScrollEndDrag,
                      onScrollToTop: onScrollToTopInternal,
                  })}
            contentContainerStyle={[
                horizontal ? { height: "100%" } : {},
                contentContainerStyle,
                anchoredEndSpaceStyle,
                pendingInsetStyle,
                // The offset is still at the start, so a header would flash before the end shows.
                isReservingInitialEnd ? { opacity: 0 } : undefined,
                Platform.OS === "web" ? { boxSizing: "border-box" } : undefined,
            ]}
            contentOffset={
                contentOffset !== undefined
                    ? horizontal
                        ? { x: contentOffset, y: 0 }
                        : { x: 0, y: contentOffset }
                    : undefined
            }
            horizontal={horizontal}
            maintainVisibleContentPosition={
                maintainVisibleContentPosition.size || maintainVisibleContentPosition.data
                    ? Platform.OS !== "web" && autoscrollToTopThreshold !== undefined
                        ? { autoscrollToTopThreshold, minIndexForVisible: 0 }
                        : { minIndexForVisible: 0 }
                    : undefined
            }
            onLayout={onLayout}
            onScroll={onScroll}
            ref={refScrollView as any}
            ScrollComponent={snapToIndices ? ScrollComponent : (undefined as any)}
            style={autoOtherAxisStyle ? [autoOtherAxisStyle, style] : style}
        >
            {Platform.OS !== "web" && <ScrollAdjust />}
            {ListHeaderComponent && (
                <LayoutView onLayoutChange={onLayoutHeader} style={ListHeaderComponentStyle}>
                    {getComponent(ListHeaderComponent)}
                </LayoutView>
            )}
            {ListEmptyComponent && getComponent(ListEmptyComponent)}
            {shouldRenderAlignItemsAtEndSpacer && <AlignItemsAtEndSpacer horizontal={horizontal} />}

            {(Platform.OS === "web" ? !ListEmptyComponent : renderRows || extentFooter) && (
                <Containers
                    contentRowGap={typeof rowGap === "number" ? Math.max(0, rowGap) : undefined}
                    footer={extentFooter}
                    freshDataTransitionEpoch={freshDataTransitionEpoch}
                    getRenderedItem={getRenderedItem}
                    horizontal={horizontal!}
                    ItemSeparatorComponent={ItemSeparatorComponent}
                    recycleItems={recycleItems!}
                    renderRows={renderRows}
                    stickyHeaderConfig={stickyHeaderConfig}
                />
            )}
            {!extentFooter && footer}
            {Platform.OS === "web" && <ScrollAdjust />}
            {IS_DEV && ENABLE_DEVMODE && <DevNumbers />}
        </SnapOrScroll>
    );
});
