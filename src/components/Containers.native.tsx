import * as React from "react";
import { Animated, Platform, type ViewStyle } from "react-native";

import { ContainerLayoutCoordinator } from "@/components/ContainerLayoutCoordinator";
import { ContainerSlot } from "@/components/ContainerSlot";
import type { ContainersProps } from "@/components/Containers";
import { GridCellStyle, getGridOrder } from "@/components/GridCellStyle.native";
import { checkFinishedScrollFallback } from "@/core/checkFinishedScroll";
import { measureRowsSkippedWhileHidden } from "@/core/scheduleContainerLayout";
import { useAnimatedTotalSize } from "@/hooks/useAnimatedTotalSize";
import { useFreshDataTransitionVisibility } from "@/hooks/useFreshDataTransitionVisibility";
import { Signal } from "@/state/Signal";
import * as slotSignal from "@/state/slotSignals";
import { ContainerStyleContext, peek$, useArr$, useSelector$, useStateContext } from "@/state/state";
import { typedMemo } from "@/types.internal";
import { hasActiveInitialScroll } from "@/utils/hasActiveInitialScroll";

// Match PositionView: on Fabric the committed minimum holds a shrinking content
// extent until row positions commit, while the Animated size grows it at once so
// end space set outside React (anchored end space) never outruns the content.
interface ContainersLayerProps {
    children: React.ReactNode;
    contentRowGap?: number;
    footer?: React.ReactNode;
    freshDataTransitionEpoch: number;
    gridStart?: number;
    horizontal: boolean;
    renderRows: boolean;
}

// biome-ignore lint/nursery/noShadow: const function name shadowing is intentional
const ContainersLayer = /* @__PURE__ */ typedMemo(function ContainersLayer({
    children,
    contentRowGap,
    footer,
    freshDataTransitionEpoch,
    gridStart,
    horizontal,
    renderRows,
}: ContainersLayerProps) {
    const ctx = useStateContext();
    const containerStyle = React.useContext(ContainerStyleContext);
    const { columnWrapperStyle } = containerStyle ?? ctx;
    const props = containerStyle ?? ctx.state.props;
    const animatedSize = useAnimatedTotalSize(!!props.anchoredEndSpace);
    const minSize = useSelector$("totalSize");
    // Without end space set outside React, the committed size already lands with the row positions.
    // An attached Animated size would add a Fabric setNativeProps commit per change.
    const size = animatedSize ?? minSize;
    const [readyToRender, numColumns, otherAxisSize = 0, footerSize = 0, , gridTop] = useArr$([
        "readyToRender",
        Signal.numColumns,
        "otherAxisSize",
        "footerSize",
        Signal.stickySettle,
        ...(gridStart === undefined ? [] : [slotSignal.position(gridStart)]),
    ]);
    const jump = ctx.state.scrollingTo?.sourceViewport?.jump;
    React.useLayoutEffect(() => {
        if (!jump?.dispatch) return;
        if (!ctx.syncStickyOffset) return jump.dispatch();
        // Read back the event-only value after all projected headers attach. There
        // is no animation to stop, and this leaves the native scroll binding intact.
        (ctx.animatedScrollY as unknown as Animated.Value).stopAnimation(() => {
            if (ctx.state.scrollingTo?.sourceViewport?.jump === jump) jump.dispatch?.();
        });
        if (ctx.state.scrollingTo?.sourceViewport?.jump?.dispatch) checkFinishedScrollFallback(ctx);
    }, [ctx, jump]);
    const showEstimatedItems = !!props.showImmediately && !hasActiveInitialScroll(ctx.state);
    const canShowItems = !!readyToRender || showEstimatedItems;
    const isVisible = useFreshDataTransitionVisibility(canShowItems, freshDataTransitionEpoch);

    const style: Animated.WithAnimatedValue<ViewStyle> = horizontal
        ? {
              height: otherAxisSize || "100%",
              minHeight: otherAxisSize,
              minWidth: minSize,
              transform: [{ translateY: isVisible ? 0 : -100000 }],
              width: size,
          }
        : {
              height: size,
              minHeight: minSize,
              minWidth: otherAxisSize,
              transform: [{ translateX: isVisible ? 0 : -100000 }],
          };

    // Let Yoga move the following rows in the same commit as a child resize, before onLayout.
    const wrap = gridTop !== undefined && gridTop >= 0;
    const cellStyle = React.useMemo<ViewStyle | undefined>(() => {
        if (!wrap) return;
        // A full row of rounded percentage widths can wrap early. Leave room in
        // the basis and let each cell grow to its column width, even on the last row.
        return {
            flexGrow: 1,
            left: 0,
            maxWidth: `${100 / numColumns}%`,
            position: "relative",
            top: 0,
            width: `${100 / (numColumns + 0.5)}%`,
        };
    }, [wrap, numColumns]);
    if (wrap) {
        style.alignContent = "flex-start";
        style.alignItems = "flex-start";
        style.flexDirection = "row";
        style.flexWrap = "wrap";
        style.paddingTop = gridTop;
    }
    const gapY = columnWrapperStyle?.rowGap || columnWrapperStyle?.gap || 0;
    if (columnWrapperStyle) {
        const gapX = columnWrapperStyle.columnGap || columnWrapperStyle.gap || 0;
        if (horizontal) {
            if (gapY && numColumns > 1) {
                style.marginVertical = -gapY / 2;
            }
            if (gapX) {
                style.marginRight = -gapX;
            }
        } else {
            if (gapX && numColumns > 1) {
                style.marginHorizontal = -gapX;
            }
            if (gapY) {
                style.marginBottom = -gapY;
            }
        }
    }

    // The layer's size is the total, so it lays out again on show whenever a row skipped while hidden moved the end.
    const onLayout = React.useCallback(() => measureRowsSkippedWhileHidden(ctx), [ctx]);

    const layer = renderRows && (
        <Animated.View
            nativeID={
                containerStyle?.synchronous && (Platform.OS === "ios" || Platform.OS === "macos")
                    ? "legend-list-sync-row-layer"
                    : undefined
            }
            onLayout={onLayout}
            pointerEvents={isVisible ? undefined : "none"}
            style={style}
        >
            <GridCellStyle.Provider value={cellStyle}>
                <ContainerLayoutCoordinator>{children}</ContainerLayoutCoordinator>
            </GridCellStyle.Provider>
        </Animated.View>
    );
    const ContentExtent = !horizontal ? props.contentExtentComponentInternal : undefined;

    if (ContentExtent) {
        const rowsExtent = renderRows ? Math.max(0, (minSize ?? 0) - gapY) : 0;
        const footerExtent = footer ? footerSize + (renderRows ? (contentRowGap ?? 0) : 0) : 0;
        return (
            <ContentExtent
                committedSize={rowsExtent + footerExtent}
                contentAlignItems={props.contentContainerAlignItems}
                contentRowGap={contentRowGap}
                footer={footer}
            >
                {layer}
            </ContentExtent>
        );
    }

    return layer;
});

// biome-ignore lint/nursery/noShadow: const function name shadowing is intentional
export const Containers = /* @__PURE__ */ typedMemo(function Containers<ItemT>({
    contentRowGap,
    flowColumns,
    footer,
    freshDataTransitionEpoch,
    horizontal,
    recycleItems,
    renderRows = true,
    ItemSeparatorComponent,
    stickyHeaderConfig,
    getRenderedItem,
}: ContainersProps<ItemT>) {
    const ctx = useStateContext();
    const slots = useArr$(
        flowColumns
            ? [
                  "numContainersPooled",
                  ...Array.from({ length: peek$(ctx, "numContainersPooled") }, (_, id) => slotSignal.index(id)),
              ]
            : ["numContainersPooled"],
    );
    const numContainersPooled = slots[0];
    const order = flowColumns ? getGridOrder(slots.slice(1), flowColumns) : undefined;

    const containers: React.ReactNode[] = [];
    for (let i = 0; renderRows && i < numContainersPooled; i++) {
        const id = order?.[i] ?? i;
        containers.push(
            <ContainerSlot
                getRenderedItem={getRenderedItem}
                horizontal={horizontal}
                ItemSeparatorComponent={ItemSeparatorComponent}
                id={id}
                key={id}
                recycleItems={recycleItems}
                // specifying inline separator makes Containers rerender on each data change
                // should we do memo of ItemSeparatorComponent?
                stickyHeaderConfig={stickyHeaderConfig}
            />,
        );
    }

    return (
        <ContainersLayer
            contentRowGap={contentRowGap}
            footer={footer}
            freshDataTransitionEpoch={freshDataTransitionEpoch}
            gridStart={order?.[0]}
            horizontal={horizontal}
            renderRows={renderRows}
        >
            {containers}
        </ContainersLayer>
    );
});
