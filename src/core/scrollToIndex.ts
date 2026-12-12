import { calculateOffsetForIndex } from "@/core/calculateOffsetForIndex";
import { materializeFixedLayoutStorePrefix } from "@/core/fixedLayoutMaterialization";
import { getDataLength } from "@/core/IndexedData";
import { syncLayoutStoreState } from "@/core/layoutStoreLifecycle";
import { scrollTo } from "@/core/scrollTo";
import type { StateContext } from "@/state/state";
import type { LegendListRef } from "@/types.base";
import { clampScrollIndex } from "@/utils/clampScrollIndex";
import { getItemSizeAtIndex } from "@/utils/getItemSize";

export type ScrollToIndexParams = Parameters<LegendListRef["scrollToIndex"]>[0];

export function scrollToIndex(
    ctx: StateContext,
    {
        index,
        key,
        viewOffset = 0,
        animated = true,
        forceScroll,
        isInitialScroll,
        isScrollToEnd,
        clampToContentContainerMinSize,
        viewPosition,
        viewPositionFallback,
    }: ScrollToIndexParams & {
        forceScroll?: boolean;
        isInitialScroll?: boolean;
        isScrollToEnd?: boolean;
        clampToContentContainerMinSize?: boolean;
        key?: string;
    },
) {
    const state = ctx.state;
    const dataLength = getDataLength(state);
    index = clampScrollIndex(index, dataLength);
    const itemSize = getItemSizeAtIndex(ctx, index);
    // End navigation needs the latest extent before locating its viewport.
    if (isScrollToEnd ? !!state.props.getFixedItemSize : materializeFixedLayoutStorePrefix(ctx, index)) {
        syncLayoutStoreState(ctx);
    }

    const firstIndexOffset = calculateOffsetForIndex(ctx, index);

    const isLast = index === dataLength - 1;
    if (isLast && viewPosition === undefined) {
        viewPosition = 1;
    }

    state.scrollForNextCalculateItemsInView = undefined;

    scrollTo(ctx, {
        animated,
        clampToContentContainerMinSize,
        forceScroll,
        index,
        isInitialScroll,
        isScrollToEnd,
        itemSize,
        key,
        offset: firstIndexOffset,
        viewOffset,
        viewPosition: viewPosition ?? 0,
        viewPositionFallback,
    });
}
