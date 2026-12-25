import * as React from "react";

import { ContainerLayoutCoordinator } from "@/components/ContainerLayoutCoordinator";
import { ContainerSlot } from "@/components/ContainerSlot";
import { useFreshDataTransitionVisibility } from "@/hooks/useFreshDataTransitionVisibility";
import { Signal } from "@/state/Signal";
import { ContainerStyleContext, useArr$, useStateContext } from "@/state/state";
import type { StickyHeaderConfig } from "@/types.base";
import { type GetRenderedItem, typedMemo } from "@/types.internal";
import { hasActiveInitialScroll } from "@/utils/hasActiveInitialScroll";
import { isHorizontalRTLProps } from "@/utils/rtl";

export interface ContainersProps<ItemT> {
    contentRowGap?: number;
    flowColumns?: number;
    footer?: React.ReactNode;
    freshDataTransitionEpoch: number;
    horizontal: boolean;
    recycleItems: boolean;
    renderRows?: boolean;
    ItemSeparatorComponent?: React.ComponentType<{ leadingItem: ItemT }>;
    getRenderedItem: GetRenderedItem;
    stickyHeaderConfig?: StickyHeaderConfig;
}

interface ContainersInnerProps {
    freshDataTransitionEpoch: number;
    horizontal: boolean;
    numColumns: number;
    children: React.ReactNode;
}

// biome-ignore lint/nursery/noShadow: const function name shadowing is intentional
const ContainersInner = /* @__PURE__ */ typedMemo(function ContainersInner({
    freshDataTransitionEpoch,
    horizontal,
    numColumns,
    children,
}: ContainersInnerProps) {
    const ctx = useStateContext();
    const containerStyle = React.useContext(ContainerStyleContext);
    const { columnWrapperStyle } = containerStyle ?? ctx;
    const props = containerStyle ?? ctx.state.props;
    const isHorizontalRTLList = isHorizontalRTLProps(props);
    const [otherAxisSize, readyToRender, totalSize] = useArr$(["otherAxisSize", "readyToRender", "totalSize"]);
    const showEstimatedItems = !!props.showImmediately && !hasActiveInitialScroll(ctx.state);
    const canShowItems = !!readyToRender || showEstimatedItems;
    const isVisible = useFreshDataTransitionVisibility(canShowItems, freshDataTransitionEpoch);

    const style: React.CSSProperties = horizontal
        ? {
              direction: isHorizontalRTLList ? "ltr" : undefined,
              flexShrink: 0,
              minHeight: otherAxisSize,
              opacity: isVisible ? 1 : 0,
              position: "relative",
              width: totalSize,
          }
        : { height: totalSize, minWidth: otherAxisSize, opacity: isVisible ? 1 : 0, position: "relative" };

    if (!canShowItems) {
        style.pointerEvents = "none";
    }

    if (columnWrapperStyle) {
        // Extract gap properties from columnWrapperStyle if available
        const { columnGap, rowGap, gap } = columnWrapperStyle;

        const gapX = columnGap || gap || 0;
        const gapY = rowGap || gap || 0;
        // As in Containers.native: every row pads its trailing side with the gap, so the main-axis margin
        // cancels the last one for any number of columns; the cross-axis margin only matters with columns.
        if (horizontal) {
            if (gapY && numColumns > 1) {
                style.marginTop = style.marginBottom = -gapY / 2;
            }
            if (gapX) {
                style.marginRight = -gapX;
            }
        } else {
            if (gapY) {
                style.marginBottom = -gapY;
            }
        }
    }

    return (
        <div style={style}>
            <ContainerLayoutCoordinator>{children}</ContainerLayoutCoordinator>
        </div>
    );
});

// biome-ignore lint/nursery/noShadow: const function name shadowing is intentional
export const Containers = /* @__PURE__ */ typedMemo(function Containers<ItemT>({
    freshDataTransitionEpoch,
    horizontal,
    recycleItems,
    renderRows = true,
    ItemSeparatorComponent,
    getRenderedItem,
    stickyHeaderConfig,
}: ContainersProps<ItemT>) {
    const [numContainersPooled, numColumns] = useArr$(["numContainersPooled", Signal.numColumns]);

    const containers: React.ReactNode[] = [];
    for (let i = 0; renderRows && i < numContainersPooled; i++) {
        containers.push(
            <ContainerSlot
                getRenderedItem={getRenderedItem}
                horizontal={horizontal}
                ItemSeparatorComponent={ItemSeparatorComponent}
                id={i}
                key={i}
                recycleItems={recycleItems}
                // specifying inline separator makes Containers rerender on each data change
                // should we do memo of ItemSeparatorComponent?
                stickyHeaderConfig={stickyHeaderConfig}
            />,
        );
    }

    return (
        <ContainersInner
            freshDataTransitionEpoch={freshDataTransitionEpoch}
            horizontal={horizontal}
            numColumns={numColumns}
        >
            {containers}
        </ContainersInner>
    );
});
