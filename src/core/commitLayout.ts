import { checkResetContainers } from "@/core/checkResetContainers";
import { getContentInsetTop } from "@/core/clampScrollOffset";
import { pruneRemovedItemSizes } from "@/core/containerItemMetadata";
import { doInitialAllocateContainers } from "@/core/doInitialAllocateContainers";
import { doMaintainScrollAtEnd } from "@/core/doMaintainScrollAtEnd";
import { finishMaintainScrollAtEnd } from "@/core/finishMaintainScrollAtEnd";
import { advanceCurrentInitialScrollSession } from "@/core/initialScroll";
import { scrollTo } from "@/core/scrollTo";
import { maybeUpdateAnchoredEndSpace } from "@/core/updateAnchoredEndSpace";
import { updateContentInsetEndAdjustment } from "@/core/updateContentInsetEndAdjustment";
import { updateContentMetricsState } from "@/core/updateContentMetricsState";
import { Platform } from "@/platform/Platform";
import { Signal } from "@/state/Signal";
import { peek$, type StateContext, set$ } from "@/state/state";
import type { InternalState } from "@/types.internal";
import { checkThresholds } from "@/utils/checkThresholds";
import { requestAdjust } from "@/utils/requestAdjust";
import { setPaddingTop } from "@/utils/setPaddingTop";
import { updateSnapToOffsets } from "@/utils/updateSnapToOffsets";

export function finishDataChange(state: InternalState) {
    state.dataChangeKeyExtractorChanged = false;
    state.pendingDataComparison = undefined;
    state.dataSourceChange = undefined;
}

export function publishViewport(ctx: StateContext, lastItemKeys: string[]) {
    const { state } = ctx;
    const { numColumns, stylePaddingTop = 0, maintainVisibleContentPosition } = state.props;
    set$(ctx, "lastItemKeys", lastItemKeys);
    set$(ctx, Signal.numColumns, numColumns);
    const previous = peek$(ctx, Signal.stylePaddingTop);
    setPaddingTop(ctx, { stylePaddingTop });
    updateContentMetricsState(ctx);
    if (
        !state.isFirst &&
        Platform.OS === "ios" &&
        maintainVisibleContentPosition.size &&
        previous !== undefined &&
        previous !== stylePaddingTop
    ) {
        // Negative overscroll already accounts for part of the padding change.
        requestAdjust(ctx, stylePaddingTop - previous + Math.min(0, state.scroll + getContentInsetTop(ctx)));
    }
}

// The viewport is measured by now. Resolve all geometry changes against the same old anchor.
export function commitLayout(
    ctx: StateContext,
    previous: InternalState["props"],
    lastItemKeys: string[],
    refreshFixedSizes: boolean,
    refreshGeometry: boolean,
    defaultStart: boolean,
) {
    const { state } = ctx;
    const nextProps = state.props;
    const {
        contentInset,
        horizontal,
        anchoredEndSpace,
        snapToIndices,
        maintainScrollAtEndThreshold,
        maintainScrollAtEnd: follow,
    } = nextProps;
    const first = state.isFirst;
    const dataChanged = !!state.didDataChange;
    const columnsChanged = !!state.didColumnsChange;
    const inset = previous.contentInset;
    const topChanged = inset?.top !== contentInset?.top;
    const endChanged = previous.contentInsetEndAdjustment !== nextProps.contentInsetEndAdjustment;
    const paddingChanged =
        previous.stylePaddingTop !== nextProps.stylePaddingTop ||
        previous.stylePaddingBottom !== nextProps.stylePaddingBottom;
    const viewportChanged =
        first ||
        dataChanged ||
        columnsChanged ||
        paddingChanged ||
        topChanged ||
        inset?.bottom !== contentInset?.bottom ||
        previous.alignItemsAtEndPaddingEnabled !== nextProps.alignItemsAtEndPaddingEnabled ||
        previous.data !== nextProps.data;
    if (viewportChanged) publishViewport(ctx, lastItemKeys);

    if (endChanged && !first) updateContentInsetEndAdjustment(ctx, previous.contentInsetEndAdjustment);
    // UIKit leaves the resting offset unchanged when the top inset changes.
    if (
        !first &&
        topChanged &&
        Platform.OS === "ios" &&
        !horizontal &&
        !state.contentInsetOverride &&
        !state.isDragging &&
        !state.isMomentumScrolling
    ) {
        const offset = -getContentInsetTop(ctx);
        if (
            !state.didFinishInitialScroll &&
            defaultStart &&
            state.initialScroll?.kind === "offset" &&
            (!state.scrollingTo || state.scrollingTo.isInitialScroll)
        ) {
            state.initialScroll.contentOffset = offset;
            advanceCurrentInitialScrollSession(ctx, { forceScroll: true });
        } else if (
            state.didFinishInitialScroll &&
            !state.scrollingTo &&
            Math.abs(state.scroll + Math.max(0, inset?.top ?? 0)) < 1
        ) {
            scrollTo(ctx, { animated: false, offset });
        }
    }
    if (first || previous.maintainScrollAtEndThreshold !== maintainScrollAtEndThreshold) checkThresholds(ctx);
    if (first || !!previous.maintainScrollAtEnd !== !!follow) {
        if (!follow) finishMaintainScrollAtEnd(ctx);
        else if (peek$(ctx, "isFollowingEnd")) doMaintainScrollAtEnd(ctx);
    }

    if (!first && refreshFixedSizes) state.containerSyncAdjust = undefined;
    const allocated = (first || dataChanged || columnsChanged) && doInitialAllocateContainers(ctx);
    if (!first && !allocated) {
        if (dataChanged || columnsChanged) {
            checkResetContainers(ctx, nextProps.data, { didColumnsChange: columnsChanged, refreshFixedSizes });
        } else if (
            refreshFixedSizes ||
            refreshGeometry ||
            previous.alwaysRenderIndicesSet !== nextProps.alwaysRenderIndicesSet ||
            previous.anchoredEndSpace?.anchorIndex !== anchoredEndSpace?.anchorIndex ||
            previous.stickyHeaderIndicesSet !== nextProps.stickyHeaderIndicesSet
        ) {
            state.scrollForNextCalculateItemsInView = undefined;
            const geometry = refreshFixedSizes || refreshGeometry;
            state.triggerCalculateItemsInView?.({
                doMVCP: geometry,
                forceFullItemPositions: geometry,
                mvcpAdjustmentSource: refreshFixedSizes ? "item-size" : undefined,
                refreshFixedSizes,
            });
        }
        if (refreshFixedSizes && follow?.onItemLayout && !state.pendingMaintainScrollAtEnd) doMaintainScrollAtEnd(ctx);
    }
    if (snapToIndices && previous.snapToIndices !== snapToIndices) updateSnapToOffsets(ctx);
    if (
        (anchoredEndSpace || previous.anchoredEndSpace) &&
        (viewportChanged ||
            endChanged ||
            previous.anchoredEndSpace !== anchoredEndSpace ||
            previous.anchoredEndSpaceOwner !== nextProps.anchoredEndSpaceOwner ||
            previous.contentInset !== contentInset ||
            previous.rtl !== nextProps.rtl ||
            previous.stylePaddingLeft !== nextProps.stylePaddingLeft ||
            previous.stylePaddingRight !== nextProps.stylePaddingRight ||
            refreshFixedSizes ||
            refreshGeometry)
    )
        maybeUpdateAnchoredEndSpace(ctx);
    if (dataChanged) {
        pruneRemovedItemSizes(state);
        finishDataChange(state);
    }
    state.didColumnsChange = state.didDataChange = state.isFirst = false;
}
