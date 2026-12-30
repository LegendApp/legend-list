import * as React from "react";
import { useCallback, useLayoutEffect } from "react";

import { Containers } from "@/components/Containers";
import { ListComponentScrollView } from "@/components/ListComponentScrollView";
import { getAutoOtherAxisStyle } from "@/components/listComponentStyles";
import { ScrollAdjust } from "@/components/ScrollAdjust";
import { SnapWrapper } from "@/components/SnapWrapper";
import { interruptUserScroll } from "@/core/cancelScroll";
import { reissueClampedNativeEndScroll } from "@/core/checkFinishedScroll";
import { doMaintainScrollAtEnd } from "@/core/doMaintainScrollAtEnd";
import type { ScrollAdjustHandler } from "@/core/ScrollAdjustHandler";
import { setFooterSize, setHeaderSize } from "@/core/updateContentMetrics";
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
import { Signal } from "@/state/Signal";
import { useArr$, useSelector$, useStateContext } from "@/state/state";
import { type GetRenderedItem, type InternalState, type LegendListPropsBase, typedMemo } from "@/types.internal";
import { getComponent } from "@/utils/getComponent";
import { extractPadding } from "@/utils/helpers";
import { isHorizontalRTLProps } from "@/utils/rtl";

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
    listProps?: InternalState["props"];
    refScrollView: React.Ref<LooseScrollView | null>;
    getRenderedItem: GetRenderedItem;
    onScroll?: (event: NativeSyntheticEvent<NativeScrollEvent>) => void;
    onLayout: (event: LayoutChangeEvent) => void;
    onLayoutFooter?: (rect: LayoutRectangle, fromLayoutEffect: boolean) => void;
    onInternalScrollBeginDrag?: (event: NativeSyntheticEvent<NativeScrollEvent>) => void;
    onInternalScrollEndDrag?: (event: NativeSyntheticEvent<NativeScrollEvent>) => void;
    onInternalScrollEnd?: () => void;
    renderScrollComponent?: (props: LooseScrollViewProps) => React.ReactElement | null;
    style: ViewStyle;
    canRender: boolean;
    flowColumns?: number;
    scrollController?: React.ReactElement | null;
    scrollAdjustHandler: ScrollAdjustHandler;
    snapToIndices: number[] | undefined;
    stickyHeaderIndices: number[] | undefined;
    useWindowScroll?: boolean;
    scrollElement?: HTMLElement | null;
}

const CustomScrollComponent = /* @__PURE__ */ React.forwardRef<
    LooseScrollView,
    LooseScrollViewProps & {
        renderScrollComponent: (props: LooseScrollViewProps) => React.ReactElement | null;
    }
>(({ renderScrollComponent, ...props }, ref) => renderScrollComponent({ ...props, ref } as LooseScrollViewProps));

// biome-ignore lint/nursery/noShadow: const function name shadowing is intentional
const Spacer = /* @__PURE__ */ typedMemo(function Spacer({
    horizontal,
    sizeKey,
}: {
    horizontal: boolean;
    sizeKey: typeof Signal.alignItemsAtEndPadding | "anchoredEndSpaceSize";
}) {
    const size = useSelector$(sizeKey) ?? 0;

    if (size <= 0) {
        return null;
    }

    return <View style={horizontal ? { flexShrink: 0, width: size } : { flexShrink: 0, height: size }}>{null}</View>;
});

// biome-ignore lint/nursery/noShadow: const function name shadowing is intentional
export const ListComponent = /* @__PURE__ */ typedMemo(function ListComponent<ItemT>({
    autoscrollToTopThreshold,
    canRender,
    flowColumns,
    freshDataTransitionEpoch,
    listProps,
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
    scrollController,
    snapToIndices,
    stickyHeaderConfig,
    stickyHeaderIndices,
    useWindowScroll = false,
    scrollElement,
    ...rest
}: ListComponentProps<ItemT>) {
    const ctx = useStateContext();
    const inputs = listProps ?? ctx.state.props;
    const { maintainVisibleContentPosition } = inputs;
    const [anchoredEndSpaceSize = 0, otherAxisSize = 0] = useArr$(["anchoredEndSpaceSize", "otherAxisSize"]);
    const shouldRenderAlignItemsAtEndSpacer = inputs.alignItemsAtEndPaddingEnabled;
    const ownsAnchoredEndSpace = !!inputs.anchoredEndSpace && inputs.anchoredEndSpaceOwner === "list";
    // Padding on a content container that overflows its scroller is not scrollable on web, so it needs an element
    const shouldRenderAnchoredEndSpaceSpacer = ownsAnchoredEndSpace && Platform.isWeb;
    const shouldMaterializeAnchoredEndSpace =
        ownsAnchoredEndSpace && !shouldRenderAnchoredEndSpaceSpacer && anchoredEndSpaceSize > 0;
    let anchoredEndSpaceStyle: ViewStyle | undefined;
    if (shouldMaterializeAnchoredEndSpace) {
        const paddingEnd = horizontal ? (isHorizontalRTLProps(inputs) ? "Left" : "Right") : "Bottom";
        anchoredEndSpaceStyle = {
            [`padding${paddingEnd}`]: extractPadding({}, contentContainerStyle, paddingEnd) + anchoredEndSpaceSize,
        };
    }
    const autoOtherAxisStyle = getAutoOtherAxisStyle({
        horizontal,
        needsOtherAxisSize: ctx.state.needsOtherAxisSize,
        otherAxisSize,
        style,
    });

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

    const nativeCallbacks = useNativeScrollCallbacks(ctx, onScrollToTop, rest.onContentSizeChange);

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
    const extentFooter = !Platform.isWeb && !horizontal && inputs.contentExtentComponentInternal ? footer : undefined;
    const rowGap = extentFooter && (contentContainerStyle.rowGap ?? contentContainerStyle.gap);

    return (
        <SnapOrScroll
            {...rest}
            {...(renderScrollComponent && { renderScrollComponent })}
            {...(Platform.isWeb
                ? ScrollComponent === ListComponentScrollView
                    ? { listProps: inputs, onInternalScrollEnd, scrollElement, useWindowScroll }
                    : {}
                : {
                      ...nativeCallbacks,
                      onScrollBeginDrag: onInternalScrollBeginDrag,
                      onScrollEndDrag: onInternalScrollEndDrag,
                  })}
            contentContainerStyle={[
                horizontal ? { height: "100%" } : {},
                contentContainerStyle,
                anchoredEndSpaceStyle,
                Platform.isWeb ? { boxSizing: "border-box" } : undefined,
            ]}
            contentOffset={
                initialContentOffset !== undefined
                    ? horizontal
                        ? { x: initialContentOffset, y: 0 }
                        : { x: 0, y: initialContentOffset }
                    : undefined
            }
            horizontal={horizontal}
            maintainVisibleContentPosition={
                maintainVisibleContentPosition.size || maintainVisibleContentPosition.data
                    ? !Platform.isWeb && autoscrollToTopThreshold !== undefined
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
            {!Platform.isWeb && <ScrollAdjust />}
            {ListHeaderComponent && (
                <LayoutView onLayoutChange={onLayoutHeader} style={ListHeaderComponentStyle}>
                    {getComponent(ListHeaderComponent)}
                </LayoutView>
            )}
            {ListEmptyComponent && getComponent(ListEmptyComponent)}
            {shouldRenderAlignItemsAtEndSpacer && (
                <Spacer horizontal={horizontal} sizeKey={Signal.alignItemsAtEndPadding} />
            )}

            {(Platform.isWeb ? !ListEmptyComponent : renderRows || extentFooter) && (
                <Containers
                    contentRowGap={typeof rowGap === "number" ? Math.max(0, rowGap) : undefined}
                    flowColumns={flowColumns}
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
            {shouldRenderAnchoredEndSpaceSpacer && <Spacer horizontal={horizontal} sizeKey="anchoredEndSpaceSize" />}
            {/* Native gesture detectors require the scroll view to be the only host child. */}
            {Platform.isWeb ? <ScrollAdjust /> : scrollController}
        </SnapOrScroll>
    );
});

// The platform is fixed for the lifetime of a mounted list.
const useNativeScrollCallbacks = Platform.isWeb
    ? () => undefined
    : function useScrollCallbacks(
          ctx: ReturnType<typeof useStateContext>,
          onScrollToTop: LooseScrollViewProps["onScrollToTop"],
          onContentSizeChange: LooseScrollViewProps["onContentSizeChange"],
      ) {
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

          const onContentSizeChangeInternal = useCallback(
              (width: number, height: number) => {
                  reissueClampedNativeEndScroll(ctx, ctx.state.props.horizontal ? width : height);
                  onContentSizeChange?.(width, height);
              },
              [ctx, onContentSizeChange],
          );

          return { onContentSizeChange: onContentSizeChangeInternal, onScrollToTop: onScrollToTopInternal };
      };
