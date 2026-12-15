import { ENABLE_DEBUG_VIEW, MAX_ANIMATED_SCROLL_VIEWPORTS } from "@/constants";
import { IsNative } from "@/constants-platform";
import { evaluateBootstrapInitialScroll } from "@/core/bootstrapInitialScroll";
import { getScrollRangeEnd } from "@/core/clampScrollOffset";
import { invalidateFixedItemSizes } from "@/core/containerItemMetadata";
import { getDataSourcePrepend } from "@/core/DataSourceMutationCoordinator";
import {
    materializeFixedLayoutStoreRange,
    materializeFixedLayoutStoreRangeAtOffsets,
    materializePrependedPredecessor,
    materializeStartSeekPrefix,
} from "@/core/fixedLayoutMaterialization";
import { getCurrentTargetOffset } from "@/core/getCurrentTargetOffset";
import { getItemSpaceOffset, getStartOffsetAdjustment } from "@/core/getStartOffsetAdjustment";
import { getDataItem, getDataLength, getIndexedData } from "@/core/IndexedData";
import { handleInitialScrollLayoutReady } from "@/core/initialScrollLifecycle";
import type { LayoutIndexRange, LayoutStore } from "@/core/LayoutStore";
import { getLayoutOffsetForStore } from "@/core/layoutAccessors";
import {
    getActiveLayoutStore,
    materializeLayoutStoreRange,
    rebuildLayoutStoreExact,
    syncActiveRowLayoutStoreSpans,
    syncLayoutStoreState,
    syncLayoutStoreStructure,
} from "@/core/layoutStoreLifecycle";
import { prepareMVCP } from "@/core/mvcp";
import { getObservedScrollOffset } from "@/core/observedScroll";
import { prepareDataLayout } from "@/core/prepareDataLayout";
import { reconcileContainers } from "@/core/reconcileContainers";
import {
    getBufferedRenderEnd,
    getRenderBufferMultiplier,
    getRenderScrollOffset,
    getRenderViewportEnd,
} from "@/core/renderScrollRange";
import { getScrollTargetViewport, reconcileActiveScrollTarget } from "@/core/scrollTo";
import { prepareEndScroll, resolveInitialScrollOffset } from "@/core/scrollWindow";
import { shouldMaintainScrollAtEndOnDataChange } from "@/core/shouldMaintainScrollAtEndOnDataChange";
import { findCurrentStickyIndex, haveStickyHeadersChanged, notifyStickyHeaderChange } from "@/core/stickyHeaders";
import { getViewabilityStartOffset, hasViewabilityConsumers, updateViewableItems } from "@/core/viewability";
import { batchedUpdates } from "@/platform/batchedUpdates";
import { Platform } from "@/platform/Platform";
import { getContentSize } from "@/state/getContentSize";
import { peek$, type StateContext, set$ } from "@/state/state";
import type { InternalState, ScrollAdjustmentSource } from "@/types.internal";
import { checkAllSizesKnown } from "@/utils/checkAllSizesKnown";
import type { DrawDistanceMode } from "@/utils/getEffectiveDrawDistance";
import { getEffectiveDrawDistance } from "@/utils/getEffectiveDrawDistance";
import { getId } from "@/utils/getId";
import { getKnownOrFixedItemSize } from "@/utils/getItemSize";
import { getScrollVelocity } from "@/utils/getScrollVelocity";
import { hasActiveInitialScroll } from "@/utils/hasActiveInitialScroll";
import { isInMVCPActiveMode } from "@/utils/isInMVCPActiveMode";
import { isHorizontalRTL } from "@/utils/rtl";
import { setDidLayout } from "@/utils/setDidLayout";

const RENDER_RANGE_PROJECTION_FULL_VELOCITY = 4;
const RENDER_RANGE_PROJECTION_SETTLE_DELAY = 100;
const EMPTY_INDEX_SET = new Set<number>();

function getProjectedBufferAdjustment(scrollVelocity: number, trailingBuffer: number) {
    if (trailingBuffer <= 0) {
        return 0;
    }

    const velocityProgress = Math.min(1, Math.abs(scrollVelocity) / RENDER_RANGE_PROJECTION_FULL_VELOCITY);
    return Math.sign(scrollVelocity) * trailingBuffer * velocityProgress;
}

function scheduleRenderRangeProjectionSettle(ctx: StateContext) {
    const state = ctx.state;
    const key = "renderRangeProjection";
    state.renderRangeProjectionSettleAt = performance.now() + RENDER_RANGE_PROJECTION_SETTLE_DELAY;
    if (state.scheduledWork.has(key)) {
        return;
    }

    const settle = () => {
        const remaining = Math.ceil(state.renderRangeProjectionSettleAt! - performance.now());
        if (remaining > 0) {
            state.scheduledWork.timeout(settle, remaining, key);
        } else {
            state.scrollHistory.length = 0;
            state.triggerCalculateItemsInView?.();
        }
    };
    state.scheduledWork.timeout(settle, RENDER_RANGE_PROJECTION_SETTLE_DELAY, key);
}

interface VisibleRangeState {
    endBuffered?: number | null;
    endNoBuffer: number | null;
    firstFullyOnScreenIndex: number | undefined;
    firstVisibleIndex: number | null;
    startNoBuffer: number | null;
}

function getIdsInVisibleRange(state: InternalState, range: VisibleRangeState) {
    const idsInView: string[] = [];
    const firstVisibleAnchorIndex = range.firstFullyOnScreenIndex ?? range.startNoBuffer;
    if (firstVisibleAnchorIndex !== null && firstVisibleAnchorIndex !== undefined && range.endNoBuffer !== null) {
        for (let i = firstVisibleAnchorIndex; i <= range.endNoBuffer; i++) {
            const id = state.idCache[i] ?? getId(state, i);
            idsInView.push(id);
        }
    }

    return idsInView;
}

function getVisibleLoopItemSize(ctx: StateContext, index: number, size: number, initial: boolean) {
    const { state } = ctx;
    if (initial || (!state.didContainersLayout && state.props.getFixedItemSize)) {
        return getKnownOrFixedItemSize(ctx, index, state.idCache[index]) ?? size;
    }
    return size;
}

function reconcileLayoutStorePinnedIndices(
    ctx: StateContext,
    currentStickyIdx: number,
    renderedRange?: LayoutIndexRange,
    destinationStickyIdx = -1,
    pinRows?: (start: number, end?: number) => void,
) {
    const { state } = ctx;
    const { alwaysRenderIndicesSet, stickyHeaderIndicesArr } = state.props;
    const pin = state.scrollTargetPinnedRange;
    if (!alwaysRenderIndicesSet.size && !pin && currentStickyIdx < 0 && destinationStickyIdx < 0) return false;

    let didChange = false;
    const prepare = (start: number, end = start) => {
        if (renderedRange && start >= renderedRange.start && end <= renderedRange.end) return;
        didChange = materializeFixedLayoutStoreRange(ctx, start, end) || didChange;
        materializeLayoutStoreRange(ctx, start, end);
    };
    for (const index of alwaysRenderIndicesSet) prepare(index);
    if (pin) {
        pinRows?.(pin.start, pin.end);
        prepare(pin.start, pin.end);
    }
    const prepareSticky = (position: number, mount: boolean) => {
        for (let i = position; i >= 0 && i >= position - 1; i--) {
            const index = stickyHeaderIndicesArr[i];
            if (mount) pinRows?.(index);
            prepare(index);
        }
    };
    prepareSticky(currentStickyIdx, true);
    // Destination sizes can move the landing point. Only the current pair is active.
    if (destinationStickyIdx !== currentStickyIdx) prepareSticky(destinationStickyIdx, false);
    if (didChange) syncLayoutStoreState(ctx);
    return didChange;
}

function materializeLayoutStoreOffsetRange(ctx: StateContext, startOffset: number, endOffset: number) {
    const materialized = materializeFixedLayoutStoreRangeAtOffsets(ctx, startOffset, endOffset);
    if (materialized.didChange) {
        syncLayoutStoreState(ctx);
    }
    let range: { end: number; start: number } | undefined;

    if (materialized.range) {
        range = materializeLayoutStoreRange(ctx, materialized.range.start, materialized.range.end);
    }

    return range;
}

function maybeEmitFirstVisibleItemChanged(state: InternalState, index: number | null) {
    const onFirstVisibleItemChanged = state.props.onFirstVisibleItemChanged;
    if (!onFirstVisibleItemChanged || index === null || index < 0 || index >= getDataLength(state)) {
        return;
    }

    const key = state.idCache[index] ?? getId(state, index);
    const previous = state.lastFirstVisibleItemCallback;
    if (previous?.index === index && previous.key === key) {
        return;
    }

    state.lastFirstVisibleItemCallback = { index, key };
    onFirstVisibleItemChanged({ index, item: getDataItem(state, index), key });
}

// Both paths sample visibility once. Only the full pass replaces the buffer
// and its scroll limits. The cached pass can stop at the visible bottom.
function readVisibleRange(
    ctx: StateContext,
    layout: LayoutStore | undefined,
    scroll: number,
    scrollBottom: number,
    buffer?: { range?: LayoutIndexRange; top: number; bottom: number; contentEnd: number },
) {
    const { state } = ctx;
    const visible: VisibleRangeState = {
        endNoBuffer: null,
        firstFullyOnScreenIndex: undefined,
        firstVisibleIndex: null,
        startNoBuffer: null,
    };
    const offset = getViewabilityStartOffset(state.props.viewabilityConfig);
    const firstVisibleScroll = offset >= state.scrollLength ? null : offset > 0 ? scroll + offset : undefined;
    const track = (index: number, top: number, size: number) => {
        if (
            typeof firstVisibleScroll === "number" &&
            visible.firstVisibleIndex === null &&
            top + size > firstVisibleScroll
        ) {
            visible.firstVisibleIndex = index;
        }
        if (top > scrollBottom) return;
        if (visible.startNoBuffer === null && top + size > scroll) visible.startNoBuffer = index;
        if (visible.startNoBuffer !== null) visible.endNoBuffer = index;
        // Allow 10px of clipping, but never anchor to a row below the viewport.
        if (visible.firstFullyOnScreenIndex === undefined && top >= scroll - 10)
            visible.firstFullyOnScreenIndex = index;
    };

    if (buffer) {
        const { range, contentEnd } = buffer;
        let startBuffered: number | null = null;
        let endBuffered: number | null = null;
        let nextTop: number | null = null;
        let nextBottom: number | null = null;
        if (range && layout) {
            const { start, end } = range;
            const initial = hasActiveInitialScroll(state);
            // Prime the next fixed row before a container is recycled into it.
            if (end + 1 < layout.length && state.props.getFixedItemSize && (initial || !state.didContainersLayout)) {
                getKnownOrFixedItemSize(ctx, end + 1);
            }
            layout.forEachLayout(start, end, (index, top, layoutSize) => {
                if (top > buffer.bottom) return;
                const size = getVisibleLoopItemSize(ctx, index, layoutSize, initial);
                track(index, top, size);
                if (startBuffered === null && top + size > buffer.top) {
                    startBuffered = index;
                    if (buffer.top >= 0) nextTop = top;
                }
                if (startBuffered !== null) {
                    endBuffered = index;
                    if (buffer.bottom <= contentEnd) nextBottom = top + size;
                }
            });
        }
        Object.assign(state, {
            endBuffered,
            startBuffered,
            startBufferedId: startBuffered === null ? null : state.idCache[startBuffered],
        });
        // A shared scroll owner can leave this list entirely outside its viewport.
        if (startBuffered === null && state.props.hasExternalScroll) {
            if (buffer.bottom < 0) nextBottom = 0;
            else if (buffer.top > contentEnd) nextTop = contentEnd;
        }
        state.scrollForNextCalculateItemsInView =
            nextTop === null && nextBottom === null ? undefined : { bottom: nextBottom, top: nextTop };
    } else {
        const { endBuffered, startBuffered } = state;
        if (startBuffered === null || endBuffered === null || startBuffered < 0 || endBuffered < startBuffered) return;
        if (!state.didContainersLayout && state.props.getFixedItemSize) {
            // Resolving a fixed size can change the tree before the next offset is read.
            for (let i = startBuffered; i <= endBuffered; i++) {
                const top = getLayoutOffsetForStore(layout, i);
                if (top === undefined || top > scrollBottom) break;
                track(i, top, getVisibleLoopItemSize(ctx, i, layout!.getSize(i), false));
            }
        } else {
            layout?.forEachLayout(startBuffered, endBuffered, track, scrollBottom);
        }
    }

    state.startNoBuffer = visible.startNoBuffer;
    state.endNoBuffer = visible.endNoBuffer;
    state.firstFullyOnScreenIndex = visible.firstFullyOnScreenIndex;
    state.idsInView = getIdsInVisibleRange(state, visible);
    if (firstVisibleScroll === undefined) visible.firstVisibleIndex = visible.startNoBuffer;
    return visible;
}

export function schedulePendingDataChangeLayout(ctx: StateContext) {
    const state = ctx.state;
    state.scheduledWork.microtask(() => {
        // A normal commit handles this before the microtask. Suspense can keep its
        // layout effects disconnected while the visible list still receives scrolls.
        if (!state.isUnmounted && state.didDataChange && state.layoutDataChangeEpoch !== state.dataChangeEpoch) {
            calculateItemsInView(ctx, { dataChanged: true, doMVCP: true });
        }
    }, "dataChangeLayout");
}

export function calculateItemsInView(
    ctx: StateContext,
    params: {
        doMVCP?: boolean;
        preparingIndex?: boolean;
        dataChanged?: boolean;
        didMeasureEstimatedLayout?: boolean;
        drawDistanceMode?: DrawDistanceMode;
        nativeStartEdgeJump?: boolean;
        forceFullItemPositions?: boolean;
        refreshFixedSizes?: boolean;
        mvcpAdjustmentSource?: ScrollAdjustmentSource;
        initialLayout?: boolean;
        scrollVelocity?: number;
        preparedRange?: PreparedRange;
        preparedScroll?: number;
        reusePositions?: boolean;
    } = {},
) {
    const state = ctx.state;
    const preparingTarget = params.preparingIndex ? state.scrollingTo : undefined;
    // Measure against the existing layout until the data-change pass reconciles moved keys.
    if (
        state.didDataChange &&
        !state.isFirst &&
        !params.dataChanged &&
        state.layoutDataChangeEpoch !== state.dataChangeEpoch &&
        !state.dataSourceMutationApplied
    ) {
        const indexedData = getIndexedData(state);
        const count = indexedData.getLength();
        for (const key of state.containerItemKeys.keys()) {
            const index = state.indexByKey.get(key);
            if (index === undefined || index >= count || indexedData.getKey(index) !== key) {
                schedulePendingDataChangeLayout(ctx);
                return;
            }
        }
        // Appends leave existing indices in place, so they can reconcile in this pass.
        params = { ...params, dataChanged: true, doMVCP: true };
    }
    batchedUpdates(() => {
        const {
            indexByKey,
            props: { alwaysRenderIndicesSet },
            scrollLength,
            viewabilityConfigCallbackPairs: configuredViewabilityConfigCallbackPairs,
        } = state;
        const viewabilityConfigCallbackPairs = hasViewabilityConsumers(ctx, configuredViewabilityConfigCallbackPairs)
            ? configuredViewabilityConfigCallbackPairs
            : undefined;
        const indexedData = getIndexedData(state);
        const legacyData = indexedData.getLegacyData();
        const stickyHeaderIndicesArr = state.props.stickyHeaderIndicesArr || [];
        const stickyHeaderIndicesSet = state.props.stickyHeaderIndicesSet || EMPTY_INDEX_SET;
        const drawDistance = getEffectiveDrawDistance(ctx, params.drawDistanceMode);
        const { didMeasureEstimatedLayout, forceFullItemPositions, initialLayout } = params;
        // Initial allocation already owns the seeded layout and its fixed prefix.
        const didDataChange = !!params.dataChanged && !state.isFirst;
        const needsDataLayout =
            didDataChange && (!state.didDataChange || state.layoutDataChangeEpoch !== state.dataChangeEpoch);
        const { hasEstimatedInitialLayout } = state;
        const isInitialLayout = !!initialLayout;
        const bootstrapInitialScrollState = state.initialScroll?.bootstrap;
        const suppressInitialScrollSideEffects = !!bootstrapInitialScrollState;
        const prevNumContainers = peek$(ctx, "numContainers");
        if (scrollLength === 0 || !prevNumContainers) {
            if (needsDataLayout) prepareDataLayout(ctx);
            if (params.refreshFixedSizes) invalidateFixedItemSizes(state);
            if (needsDataLayout) syncLayoutStoreState(ctx);
            return;
        }
        const dataLength = indexedData.getLength();
        const deferGeometry = !didDataChange && forceFullItemPositions && params.doMVCP;
        if ((!didDataChange && !deferGeometry) || !getActiveLayoutStore(ctx)) syncLayoutStoreStructure(ctx);
        if (isInitialLayout && state.isFirst) {
            syncLayoutStoreState(ctx);
        }
        if (!didDataChange && !deferGeometry && syncActiveRowLayoutStoreSpans(ctx)) {
            syncLayoutStoreState(ctx);
        }

        // Native RTL rows are positioned within the item extent, before the container minimum.
        const includeContentContainerMinSize = Platform.OS === "web" || !isHorizontalRTL(state);
        let totalSize = getContentSize(ctx, includeContentContainerMinSize);
        const topPad = getStartOffsetAdjustment(ctx);
        const speed = params.scrollVelocity ?? getScrollVelocity(state);

        ////// Calculate scroll state
        const { initialScroll, queuedInitialLayout } = state;
        const scrollState = suppressInitialScrollSideEffects
            ? // Measurements can move the end before the evaluator records it; render the
              // window there so this pass does not mount rows the landing never shows.
              initialScroll?.kind === "end" && !didDataChange
                ? getScrollRangeEnd(ctx)
                : (bootstrapInitialScrollState?.scroll ?? state.scroll)
            : !queuedInitialLayout && hasActiveInitialScroll(state) && initialScroll
              ? // Before the initial layout settles, keep viewport math anchored to the
                // current initial-scroll target instead of transient native adjustments.
                resolveInitialScrollOffset(ctx, initialScroll)
              : state.scroll;

        let scrollAdjustPending = 0;
        let scroll = 0;
        let scrollTopBuffered = 0;
        let scrollBottom = 0;
        let scrollBottomBuffered = 0;
        let nativeScrollState = scrollState;
        const updateScroll = (nextScrollState: number) => {
            nativeScrollState = nextScrollState;
            scrollAdjustPending = peek$(ctx, "scrollAdjustPending") ?? 0;
            // Subtract top padding to put scroll into the coordinate system of the item positions
            const itemOffset = getItemSpaceOffset(ctx, nextScrollState, scrollAdjustPending, topPad);
            scroll = getRenderScrollOffset(ctx, itemOffset, totalSize, topPad);
        };
        updateScroll(scrollState);

        if (ENABLE_DEBUG_VIEW) {
            set$(ctx, "debugRawScroll", scrollState);
            set$(ctx, "debugComputedScroll", scroll);
        }

        let layout = getActiveLayoutStore(ctx);
        const previousStickyIndex = peek$(ctx, "activeStickyIndex");
        const stickyHeadersChanged = haveStickyHeadersChanged(state);
        const sorted =
            state.stickyScrollRange?.indices === stickyHeaderIndicesSet
                ? state.stickyScrollRange.sorted
                : stickyHeaderIndicesArr.every(
                      (index, i) =>
                          Number.isInteger(index) && index >= 0 && (i === 0 || index > stickyHeaderIndicesArr[i - 1]),
                  );
        const currentSticky = (range?: { nextIndex?: number }) =>
            findCurrentStickyIndex(layout, stickyHeaderIndicesArr, scroll, sorted, range);
        const publishSticky = (position: number, range: { nextIndex?: number }) => {
            const index = stickyHeaderIndicesArr[position] ?? -1;
            state.stickyScrollRange =
                layout && stickyHeaderIndicesArr.length
                    ? {
                          currentIndex: index,
                          indices: stickyHeaderIndicesSet,
                          layoutLength: layout.length,
                          sorted,
                          ...range,
                      }
                    : undefined;
            // Mount both headers before the jump. Announce only the issued command.
            if (index !== previousStickyIndex) {
                if (IsNative && state.scrollingTo?.sourceViewport?.awaitingCommit) return -1;
                set$(ctx, "activeStickyIndex", index);
            }
            return index;
        };
        const publishVisibility = (visible: VisibleRangeState | undefined, cached: boolean) => {
            if (!visible) return;
            const { startBuffered, endBuffered } = state;
            maybeEmitFirstVisibleItemChanged(state, visible.firstVisibleIndex);
            if (!cached && !queuedInitialLayout && !state.didContainersLayout) {
                const isInitialLayoutReady = hasActiveInitialScroll(state)
                    ? checkAllSizesKnown(state, state.startBuffered, state.endBuffered)
                    : checkAllSizesKnown(state, state.startNoBuffer, state.endNoBuffer) ||
                      checkAllSizesKnown(state, state.startBuffered, state.endBuffered);
                if (isInitialLayoutReady) {
                    setDidLayout(ctx);
                    handleInitialScrollLayoutReady(ctx);
                }
            }

            // Even an empty viewport must end any pending minimum-view-time credit.
            if (viewabilityConfigCallbackPairs) {
                updateViewableItems(
                    ctx,
                    viewabilityConfigCallbackPairs,
                    scrollLength,
                    visible.startNoBuffer ?? -1,
                    visible.endNoBuffer ?? -1,
                    startBuffered ?? -1,
                    endBuffered ?? -1,
                    layout,
                );
            }
        };
        const notifySticky = (index: number) => {
            if (index !== previousStickyIndex || didMeasureEstimatedLayout) notifyStickyHeaderChange(state, index);
        };

        // Settling projection clears velocity, not the direction of the render buffer.
        if (speed !== 0) {
            state.scrollBufferDirection = speed > 0 ? 1 : -1;
        }
        const bufferMultiplier = getRenderBufferMultiplier(state, scroll, drawDistance);
        let scrollBufferTop = drawDistance * (2 - bufferMultiplier);
        let scrollBufferBottom = drawDistance * bufferMultiplier;
        const { scrollingTo } = state;
        let secondFrameStart: number | undefined;
        if (scrollingTo?.animated && Platform.OS !== "web") {
            // Native moves before JS sees the next event. Keep one observed step ahead
            // across layout passes, capped so a skipped event cannot allocate the whole trip.
            const remaining = (scrollingTo.targetOffset ?? scrollingTo.offset) - scrollState;
            const distance = Math.abs(remaining);
            const step = state.lastScrollDelta;
            const limit = scrollLength * MAX_ANIMATED_SCROLL_VIEWPORTS;
            const ahead = scrollingTo.androidMotion
                ? Math.max(drawDistance * 1.5, Math.min(scrollingTo.androidMotion.lead, distance))
                : drawDistance * 1.5 + Math.min(step, distance, limit);
            if (remaining > 0) scrollBufferBottom = ahead;
            if (remaining < 0) scrollBufferTop = ahead;
            if (Platform.OS === "ios" && distance > ahead) {
                // Fabric can still display this commit two events later. iOS covers
                // about 3% of the trip in the first two 60 Hz frames. Then use
                // the observed motion for the next two steps (step + a, step + 2a).
                const previous = scrollingTo.previousScrollDelta;
                const acceleration = previous ? step - previous : scrollLength;
                const travel = step ? Math.min(2 * step + 3 * acceleration, distance, 2 * limit) : distance / 32;
                if (travel > ahead && travel <= 2 * limit) {
                    // The second viewport can move outside the cached range even when the main buffer still fits.
                    state.scrollForNextCalculateItemsInView = undefined;
                    // Cover the predicted viewport and one just short of it as motion eases.
                    if (remaining > 0) {
                        scrollBufferTop = drawDistance / 2;
                        secondFrameStart = scroll + travel - scrollLength;
                    } else {
                        scrollBufferBottom = drawDistance / 2;
                        secondFrameStart = scroll - travel;
                    }
                }
            }
        }

        const shouldProjectRenderRange =
            !didDataChange &&
            !stickyHeadersChanged &&
            !forceFullItemPositions &&
            !suppressInitialScrollSideEffects &&
            !hasActiveInitialScroll(state) &&
            !state.scrollingTo &&
            !state.pendingNativeMVCPAdjust &&
            !!peek$(ctx, "readyToRender");
        const projectedBufferAdjustment = shouldProjectRenderRange
            ? getProjectedBufferAdjustment(speed, Math.min(scrollBufferTop, scrollBufferBottom))
            : 0;

        const updateScrollRange = () => {
            const scrollStart = state.props.hasExternalScroll ? scroll : Math.max(0, scroll);
            scrollBottom = getRenderViewportEnd(state, scroll, scrollStart, nativeScrollState);
            scrollTopBuffered = scrollStart - scrollBufferTop + projectedBufferAdjustment;
            scrollBottomBuffered = getBufferedRenderEnd(
                state,
                scrollBottom,
                scrollStart,
                scrollBufferTop,
                scrollBufferBottom,
                projectedBufferAdjustment,
            );
        };
        updateScrollRange();
        if (params.nativeStartEdgeJump && materializeStartSeekPrefix(ctx, scrollBottomBuffered)) {
            state.scrollForNextCalculateItemsInView = undefined;
            syncLayoutStoreState(ctx);
            totalSize = getContentSize(ctx, includeContentContainerMinSize);
            updateScroll(nativeScrollState);
            updateScrollRange();
        }

        if (projectedBufferAdjustment !== 0) {
            scheduleRenderRangeProjectionSettle(ctx);
        }

        // Check precomputed scroll range to see if we can skip this check
        const { scrollForNextCalculateItemsInView } = state;
        if (
            !hasEstimatedInitialLayout &&
            !suppressInitialScrollSideEffects &&
            !didDataChange &&
            !forceFullItemPositions &&
            scrollForNextCalculateItemsInView
        ) {
            const { top, bottom } = scrollForNextCalculateItemsInView;
            if (top === null && bottom === null) {
                state.scrollForNextCalculateItemsInView = undefined;
            } else if (
                (top === null || scrollTopBuffered > top) &&
                (bottom === null || scrollBottomBuffered < bottom)
            ) {
                // On web, MVCP anchor lock still needs a pass even inside the cached range window.
                const range = {};
                const position = currentSticky(range);
                if (
                    (stickyHeaderIndicesArr[position] ?? -1) === previousStickyIndex &&
                    (Platform.OS !== "web" || !isInMVCPActiveMode(state))
                ) {
                    publishVisibility(readVisibleRange(ctx, layout, scroll, scrollBottom), true);
                    notifySticky(publishSticky(position, range));
                    return;
                }
            }
        }

        // A deferred item-size correction must land in any pass that repositions items, or they move without it.
        const shouldApplyDeferredMVCP =
            !hasEstimatedInitialLayout && !params.doMVCP && state.scheduledWork.has("mvcpRecalculate");
        if (shouldApplyDeferredMVCP) {
            state.scheduledWork.cancel("mvcpRecalculate");
        }
        const doMVCP = !hasEstimatedInitialLayout && (params.doMVCP || shouldApplyDeferredMVCP);
        const mvcpAdjustmentSource = shouldApplyDeferredMVCP ? "item-size" : params.mvcpAdjustmentSource;
        const didApplyDataSourceMutation = !!state.dataSourceMutationApplied && !state.dataSourceNeedsReset;
        const prepend =
            doMVCP &&
            didDataChange &&
            didApplyDataSourceMutation &&
            !state.didColumnsChange &&
            state.props.numColumns === 1 &&
            (state.props.getItemType ||
                (Platform.OS !== "web" && state.props.alignItemsAtEnd && state.props.maintainScrollAtEnd))
                ? getDataSourcePrepend(state.pendingDataSourceBatches)
                : undefined;

        ////// Sync layout store and do MVCP
        // Handle maintainVisibleContentPosition adjustment early, before data-change
        // reconciliation mutates offsets.
        const checkMVCP =
            doMVCP && !suppressInitialScrollSideEffects
                ? prepareMVCP(ctx, didDataChange, mvcpAdjustmentSource, prepend?.isRetainedPrepend ? prepend.count : 0)
                : undefined;
        // Fixed sizes resolved in this pass move later rows the same way measurements do. Hold one of
        // the rows rendered before the scroll input, clipped or in the draw buffer, that is on screen now.
        const fixedSizeAnchorIds: string[] = [];
        const renderedRange = state.scrollInputRange ?? state;
        if (
            layout &&
            !checkMVCP &&
            !suppressInitialScrollSideEffects &&
            !hasEstimatedInitialLayout &&
            !didDataChange &&
            !params.refreshFixedSizes &&
            !state.pendingNativeMVCPAdjust &&
            state.props.getFixedItemSize &&
            state.props.maintainVisibleContentPosition.size &&
            renderedRange.startBuffered !== null &&
            renderedRange.endBuffered !== null
        ) {
            layout.forEachLayout(renderedRange.startBuffered, renderedRange.endBuffered, (index, top, size) => {
                if (top < scrollBottom && top + size > scroll) {
                    fixedSizeAnchorIds.push(state.idCache[index] ?? getId(state, index));
                }
            });
        }
        const checkFixedSizeMVCP =
            fixedSizeAnchorIds.length > 0 ? prepareMVCP(ctx, false, "item-size", 0, fixedSizeAnchorIds) : undefined;
        const measuredCountBeforeMVCP = checkFixedSizeMVCP ? layout?.getMeasuredCount() : undefined;

        const didReconcile = needsDataLayout && prepareDataLayout(ctx);
        if (params.refreshFixedSizes) {
            invalidateFixedItemSizes(state);
            rebuildLayoutStoreExact(ctx);
        } else if (deferGeometry) syncLayoutStoreStructure(ctx);
        if (deferGeometry) syncActiveRowLayoutStoreSpans(ctx);
        if (params.refreshFixedSizes) {
            // The array API refreshes explicit fixed sizes after extraData changes.
            // A source continues to resolve sizes only as its indices are requested.
            if (legacyData) materializeFixedLayoutStoreRange(ctx, 0, dataLength - 1);
        }
        layout = getActiveLayoutStore(ctx);
        if (
            didReconcile &&
            state.didFinishInitialScroll &&
            shouldMaintainScrollAtEndOnDataChange(state) &&
            (peek$(ctx, "isFollowingEnd") || peek$(ctx, "isWithinMaintainScrollAtEndThreshold"))
        ) {
            prepareEndScroll(ctx);
        }

        const secondFrame =
            secondFrameStart !== undefined && !didReconcile
                ? materializeLayoutStoreOffsetRange(ctx, secondFrameStart, secondFrameStart + 2 * scrollLength)
                : undefined;
        let layoutStoreMaterializedRange = materializeLayoutStoreOffsetRange(
            ctx,
            scrollTopBuffered,
            scrollBottomBuffered,
        );
        syncLayoutStoreState(ctx);

        // Each newly exposed row can shrink the reachable end again.
        const settleViewport = () => {
            totalSize = getContentSize(ctx, includeContentContainerMinSize);
            // Resolve a collapsed tail backwards once instead of revisiting it at every clamp.
            if (state.props.getFixedItemSize && getRenderScrollOffset(ctx, scroll, totalSize, topPad) < scroll) {
                prepareEndScroll(ctx);
                totalSize = getContentSize(ctx, includeContentContainerMinSize);
            }
            for (;;) {
                const previous = scroll;
                if (preparingTarget && preparingTarget === state.scrollingTo) {
                    state.scroll =
                        state.scrollPending =
                        preparingTarget.targetOffset =
                            getCurrentTargetOffset(ctx, preparingTarget);
                    updateScroll(state.scroll);
                } else {
                    updateScroll(nativeScrollState);
                }
                if (scroll === previous) break;
                updateScrollRange();
                layoutStoreMaterializedRange = materializeLayoutStoreOffsetRange(
                    ctx,
                    scrollTopBuffered,
                    scrollBottomBuffered,
                );
                totalSize = getContentSize(ctx, includeContentContainerMinSize);
            }
        };
        settleViewport();

        let protectedContainerKeys = IsNative ? scrollingTo?.sourceViewport?.keys : undefined;
        if (
            didDataChange &&
            doMVCP &&
            state.props.maintainVisibleContentPosition.data &&
            state.didContainersLayout &&
            state.idsInView.length > 0
        ) {
            const shouldRestorePosition = state.props.maintainVisibleContentPosition.shouldRestorePosition;
            protectedContainerKeys = new Set(protectedContainerKeys);
            for (const id of state.idsInView) {
                const index = indexByKey.get(id);
                if (index === undefined) continue;
                if (shouldRestorePosition) {
                    const item = indexedData.getItem(index);
                    if (item === undefined || !shouldRestorePosition(item, index, legacyData ?? [])) continue;
                }
                protectedContainerKeys.add(id);
            }
        }
        const scrollBeforeMVCP = state.scroll;
        const scrollAdjustPendingBeforeMVCP = peek$(ctx, "scrollAdjustPending") ?? 0;
        const didRetargetScroll = didDataChange && reconcileActiveScrollTarget(ctx);
        const applyMVCP =
            checkMVCP ??
            (checkFixedSizeMVCP && layout?.getMeasuredCount() !== measuredCountBeforeMVCP
                ? checkFixedSizeMVCP
                : undefined);
        if (applyMVCP && !didRetargetScroll) {
            const prependedCount = state.props.getItemType ? (prepend?.count ?? 0) : 0;
            applyMVCP(
                !state.scrollingTo && (state.props.getFixedItemSize || prependedCount > 0)
                    ? (readAdjustment, anchorIndex) => {
                          if (
                              prependedCount > 0 &&
                              anchorIndex === prependedCount &&
                              state.dataSourceAnchorPositions?.has(state.idCache[anchorIndex]) &&
                              materializePrependedPredecessor(ctx, anchorIndex - 1)
                          ) {
                              syncLayoutStoreState(ctx);
                          }
                          const scrollBeforeProjection = nativeScrollState;
                          const projectViewport = () => {
                              totalSize = getContentSize(ctx, includeContentContainerMinSize);
                              updateScroll(scrollBeforeMVCP + readAdjustment());
                              updateScrollRange();
                          };
                          projectViewport();
                          let needsMaterialization: boolean;
                          do {
                              const start = scrollTopBuffered;
                              const end = scrollBottomBuffered;
                              materializeLayoutStoreOffsetRange(ctx, start, end);
                              projectViewport();

                              // The translated viewport can cross a sticky boundary as fixed sizes settle.
                              const didChangePinnedSizes = reconcileLayoutStorePinnedIndices(ctx, currentSticky());
                              if (didChangePinnedSizes) projectViewport();
                              needsMaterialization =
                                  didChangePinnedSizes || start !== scrollTopBuffered || end !== scrollBottomBuffered;
                          } while (needsMaterialization);
                          updateScroll(scrollBeforeProjection);
                          updateScrollRange();
                      }
                    : undefined,
            );
        }
        const didMVCPAdjustScroll =
            !!applyMVCP &&
            (state.scroll !== scrollBeforeMVCP ||
                (peek$(ctx, "scrollAdjustPending") ?? 0) !== scrollAdjustPendingBeforeMVCP);
        if (didMVCPAdjustScroll) {
            updateScroll(state.scroll);
            updateScrollRange();
        }
        // Native may already have applied and clamped a measurement adjustment before
        // its scroll event arrives. Keep that viewport covered alongside the modeled one.
        const observedNativeScroll =
            Platform.OS !== "web" &&
            mvcpAdjustmentSource === "item-size" &&
            !state.scrollingTo &&
            state.refScroller.current?.getCurrentScrollOffset
                ? getObservedScrollOffset(ctx)
                : undefined;
        const observedItemOffset =
            observedNativeScroll === undefined
                ? scroll
                : getItemSpaceOffset(ctx, observedNativeScroll, scrollAdjustPending, topPad);
        if (
            didMVCPAdjustScroll ||
            (observedNativeScroll !== undefined &&
                (observedItemOffset < scrollTopBuffered || observedItemOffset + scrollLength > scrollBottomBuffered))
        ) {
            scrollTopBuffered = Math.min(scrollTopBuffered, observedItemOffset);
            scrollBottomBuffered = Math.max(scrollBottomBuffered, observedItemOffset + scrollLength);
            layoutStoreMaterializedRange = materializeLayoutStoreOffsetRange(
                ctx,
                scrollTopBuffered,
                scrollBottomBuffered,
            );
            settleViewport();
        }
        // Preparing a distant pin can move the viewport across another header. Finish
        // all size changes before selecting containers or publishing a visible range.
        // Share the prop set until a jump or header adds rows. A normal scroll
        // never needs a set of the buffered indices.
        let pinned = alwaysRenderIndicesSet;
        const pinRows = (start: number, end = start) => {
            const last = Math.min(dataLength - 1, end);
            if (pinned === alwaysRenderIndicesSet) pinned = new Set(pinned);
            for (let i = Math.max(0, start); i <= last; i++) pinned.add(i);
        };
        let stickyRange = {};
        let currentStickyIdx = currentSticky(stickyRange);
        while (layoutStoreMaterializedRange) {
            const target = state.scrollingTo;
            let destinationStickyIdx = -1;
            if (
                target &&
                !target.isInitialScroll &&
                (target.index !== undefined || didDataChange || state.props.dataSource)
            ) {
                const { start, end, itemOffset } = getScrollTargetViewport(
                    ctx,
                    target,
                    getCurrentTargetOffset(ctx, target),
                );
                state.scrollTargetPinnedRange = layout?.findIndexRangeAtOffsets(start, end);
                if (target.animated && state.props.getFixedItemSize && stickyHeaderIndicesArr.length) {
                    destinationStickyIdx = findCurrentStickyIndex(layout, stickyHeaderIndicesArr, itemOffset, sorted);
                }
            }
            if (
                !reconcileLayoutStorePinnedIndices(
                    ctx,
                    currentStickyIdx,
                    layoutStoreMaterializedRange,
                    destinationStickyIdx,
                    pinRows,
                )
            )
                break;
            layoutStoreMaterializedRange = materializeLayoutStoreOffsetRange(
                ctx,
                scrollTopBuffered,
                scrollBottomBuffered,
            );
            settleViewport();
            pinned = alwaysRenderIndicesSet;
            stickyRange = {};
            currentStickyIdx = currentSticky(stickyRange);
        }
        if (!layoutStoreMaterializedRange && state.scrollTargetPinnedRange) {
            pinRows(state.scrollTargetPinnedRange.start, state.scrollTargetPinnedRange.end);
        }
        if (secondFrame) pinRows(secondFrame.start, secondFrame.end);
        const origin = IsNative ? scrollingTo?.sourceViewport?.origin : undefined;
        if (origin) {
            const top = getItemSpaceOffset(ctx, origin.offset, scrollAdjustPending, topPad);
            const range = layout?.findIndexRangeAtOffsets(top, top + scrollLength);
            if (range) pinRows(range.start, range.end);
            origin.stickyIndex =
                stickyHeaderIndicesArr[findCurrentStickyIndex(layout, stickyHeaderIndicesArr, top, sorted)] ?? -1;
            if (origin.stickyIndex >= 0) pinRows(origin.stickyIndex);
        }
        const activeStickyIndex = publishSticky(currentStickyIdx, stickyRange);
        const visibleRange = readVisibleRange(ctx, layout, scroll, scrollBottom, {
            bottom: scrollBottomBuffered,
            contentEnd: totalSize - topPad,
            range: layoutStoreMaterializedRange,
            top: scrollTopBuffered,
        });
        reconcileContainers(ctx, {
            currentStickyIdx,
            dataLength,
            didDataChange,
            drawDistance,
            forceFullItemPositions,
            pinned,
            prevNumContainers,
            protectedContainerKeys,
            // Initial end alignment has no velocity. After a pause use the last direction.
            reverse: hasActiveInitialScroll(state)
                ? initialScroll?.viewPosition === 1
                : speed < 0 || (speed === 0 && state.scrollBufferDirection === -1),
            scroll,
            scrollAdjustPending,
            stickyHeadersChanged,
        });

        if (preparedScroll !== undefined) {
            result = {
                drawDistance,
                idsInView: state.idsInView,
                scroll,
                scrollBottom,
                scrollBottomBuffered,
                scrollTopBuffered,
                totalSize,
            };
            return;
        }

        if (suppressInitialScrollSideEffects) {
            evaluateBootstrapInitialScroll(ctx);
            return;
        }

        publishVisibility(visibleRange, false);
        notifySticky(activeStickyIndex);
    });
    return result;
}
