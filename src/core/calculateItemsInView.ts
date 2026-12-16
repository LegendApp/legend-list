import { MAX_ANIMATED_SCROLL_VIEWPORTS } from "@/constants";
import { evaluateBootstrapInitialScroll } from "@/core/bootstrapInitialScroll";
import { getScrollRangeEnd } from "@/core/clampScrollOffset";
import type { PreparedItems } from "@/core/containerItemMetadata";
import { invalidateFixedItemSizes } from "@/core/containerItemMetadata";
import { getDataSourcePrepend } from "@/core/DataSourceMutationCoordinator";
import {
    materializeFixedLayoutStoreRange,
    materializeFixedLayoutStoreRangeAtOffsets,
    materializePrependedPredecessor,
    materializeStartSeekPrefix,
} from "@/core/fixedLayoutMaterialization";
import { getCurrentTargetOffset, getIssuedOffset } from "@/core/getCurrentTargetOffset";
import { getItemSpaceOffset, getStartOffsetAdjustment } from "@/core/getStartOffsetAdjustment";
import { getDataItem, getDataLength } from "@/core/IndexedData";
import { handleInitialScrollLayoutReady } from "@/core/initialScrollLifecycle";
import type { LayoutIndexRange, LayoutStore } from "@/core/LayoutStore";
import { getLayoutOffsetForStore } from "@/core/layoutAccessors";
import {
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
import { WorkKey } from "@/core/ScheduledWork";
import { getScrollTargetViewport, reconcileActiveScrollTarget } from "@/core/scrollTo";
import { prepareEndScroll, resolveInitialScrollOffset } from "@/core/scrollWindow";
import { shouldMaintainScrollAtEndOnDataChange } from "@/core/shouldMaintainScrollAtEndOnDataChange";
import { findCurrentStickyIndex, haveStickyHeadersChanged, notifyStickyHeaderChange } from "@/core/stickyHeaders";
import { getViewabilityStartOffset, hasViewabilityConsumers, updateViewableItems } from "@/core/viewability";
import { batchedUpdates } from "@/platform/batchedUpdates";
import { Platform } from "@/platform/Platform";
import { getContentSize } from "@/state/getContentSize";
import { Signal } from "@/state/Signal";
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

function scheduleRenderRangeProjectionSettle(ctx: StateContext) {
    const state = ctx.state;
    const key = WorkKey.renderRangeProjection;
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

function reconcileLayoutStorePinnedIndices(
    ctx: StateContext,
    currentStickyIdx: number,
    prepared: PreparedItems | undefined,
    renderedRange?: LayoutIndexRange,
    destinationStickyIdx = -1,
    pinRows?: (start: number, end?: number) => void,
) {
    const { state } = ctx;
    const { alwaysRenderIndicesSet, stickyHeaderIndicesArr } = state.props;
    const pin = state.scrollTargetPinnedRange;
    const preparation = !Platform.isWeb ? state.scrollPreparation : undefined;
    if (!alwaysRenderIndicesSet.size && !pin && !preparation && currentStickyIdx < 0 && destinationStickyIdx < 0)
        return false;

    let didChange = false;
    const prepare = (start: number, end: number, mount = true) => {
        if (mount) pinRows?.(start, end);
        if (renderedRange && start >= renderedRange.start && end <= renderedRange.end) return;
        didChange = materializeFixedLayoutStoreRange(ctx, start, end, prepared) || didChange;
        materializeLayoutStoreRange(ctx, start, end);
    };
    for (const index of alwaysRenderIndicesSet) prepare(index, index, false);
    if (pin) prepare(pin.start, pin.end);
    if (preparation && preparation.generation === state.dataChangeEpoch) {
        // Resolve the two viewports against current geometry, even if the tail resized in flight.
        const store = state.layout;
        // Native checks physical pixels. Rounding up to the next row can leave a visible sliver unmounted.
        const adjustment = (peek$(ctx, Signal.scrollAdjustPending) ?? 0) - getStartOffsetAdjustment(ctx);
        const prepareViewport = (offset: number) => {
            const top = offset + adjustment;
            const start = Math.max(0, top);
            const range = store?.findIndexRangeAtOffsets(start, Math.max(start, top + state.scrollLength));
            if (range) prepare(range.start, range.end);
        };
        prepareViewport(preparation.source);
        prepareViewport(preparation.destination);
    }
    const prepareSticky = (position: number, mount: boolean) => {
        for (let i = position; i >= 0 && i >= position - 1; i--) {
            const index = stickyHeaderIndicesArr[i];
            prepare(index, index, mount);
        }
    };
    prepareSticky(currentStickyIdx, true);
    // Destination sizes can move the landing point. Only the current pair is active.
    if (destinationStickyIdx !== currentStickyIdx) prepareSticky(destinationStickyIdx, false);
    if (didChange) syncLayoutStoreState(ctx);
    return didChange;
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
    onFirstVisibleItemChanged({ index, item: getDataItem(state, index, state.containerItemKeys.get(key)), key });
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
    let startNoBuffer: number | null = null;
    let endNoBuffer: number | null = null;
    let firstFullyOnScreenIndex: number | undefined;
    let firstVisibleIndex: number | null = null;
    const offset = getViewabilityStartOffset(state.props.viewabilityConfig);
    const firstVisibleScroll = offset >= state.scrollLength ? null : offset > 0 ? scroll + offset : undefined;
    const bounds = state.scrollForNextCalculateItemsInView;
    if (!buffer && firstVisibleScroll === undefined && bounds?.containsVisibleRange?.(scroll, scrollBottom)) {
        return state.startNoBuffer;
    }
    const anchor = scroll - 10;
    let before = -Infinity,
        firstEnd = Infinity;
    let beforeAnchor = -Infinity,
        anchorTop = Infinity;
    let lastTop = -Infinity;

    const track = (index: number, top: number, size: number) => {
        const end = top + size;
        if (typeof firstVisibleScroll === "number" && firstVisibleIndex === null && end > firstVisibleScroll)
            firstVisibleIndex = index;
        if (top > scrollBottom) return;
        if (startNoBuffer === null) {
            if (end > scroll) {
                startNoBuffer = index;
                firstEnd = end;
            } else before = Math.max(before, end);
        }
        if (startNoBuffer !== null) endNoBuffer = index;
        lastTop = top;
        // Allow 10px of clipping, but never anchor to a row below the viewport.
        if (firstFullyOnScreenIndex === undefined) {
            if (top >= anchor) {
                firstFullyOnScreenIndex = index;
                anchorTop = top;
            } else beforeAnchor = top;
        }
    };

    if (buffer) {
        const { range, contentEnd } = buffer;
        let startBuffered: number | null = null;
        let endBuffered: number | null = null;
        let nextTop: number | null = null;
        let nextBottom: number | null = null;
        if (range && layout) {
            const { start, end } = range;
            const resolveSizes =
                hasActiveInitialScroll(state) || (!state.didContainersLayout && state.props.getFixedItemSize);
            // Prime the next fixed row before a container is recycled into it.
            if (resolveSizes && state.props.getFixedItemSize && end + 1 < layout.length) {
                getKnownOrFixedItemSize(ctx, end + 1);
            }
            layout.forEachLayout(start, end, (index, top, layoutSize) => {
                if (top > buffer.bottom) return;
                const size = resolveSizes
                    ? (getKnownOrFixedItemSize(ctx, index, state.idCache[index]) ?? layoutSize)
                    : layoutSize;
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
        Object.assign(state, { endBuffered, startBuffered });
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
        if (bounds) bounds.containsVisibleRange = undefined;
        if (!state.didContainersLayout && state.props.getFixedItemSize) {
            // Resolving a fixed size can change the tree before the next offset is read.
            for (let i = startBuffered; i <= endBuffered; i++) {
                const top = getLayoutOffsetForStore(layout, i);
                if (top === undefined || top > scrollBottom) break;
                track(i, top, getKnownOrFixedItemSize(ctx, i, state.idCache[i]) ?? layout!.getSize(i));
            }
        } else {
            const after = layout?.forEachLayout(startBuffered, endBuffered, track, scrollBottom);
            if (
                bounds &&
                after !== undefined &&
                state.didContainersLayout &&
                firstVisibleScroll === undefined &&
                endNoBuffer !== null
            ) {
                // Reuse the buffer's lifetime. The first visible cell, 10px anchor and
                // bottom row each have different inclusive edges, including in a grid.
                bounds.containsVisibleRange = (top, bottom) =>
                    top >= before &&
                    top < firstEnd &&
                    top - 10 > beforeAnchor &&
                    top - 10 <= anchorTop &&
                    bottom >= lastTop &&
                    bottom < after;
            }
        }
    }

    // A cached buffer keeps its keys. Pixel visibility still changes between row boundaries.
    const first = firstFullyOnScreenIndex ?? startNoBuffer ?? 0;
    const lastIndex = endNoBuffer ?? -1;
    if (buffer || endNoBuffer !== state.endNoBuffer || state.idsInView.length !== lastIndex - first + 1) {
        const ids: string[] = [];
        for (let i = first; i <= lastIndex; i++) ids.push(state.idCache[i] ?? getId(state, i));
        state.idsInView = ids;
    }
    state.startNoBuffer = startNoBuffer;
    state.endNoBuffer = endNoBuffer;
    state.firstFullyOnScreenIndex = firstFullyOnScreenIndex;
    return firstVisibleScroll === undefined ? startNoBuffer : firstVisibleIndex;
}

export function schedulePendingDataChangeLayout(ctx: StateContext) {
    const state = ctx.state;
    state.scheduledWork.microtask(() => {
        // A normal commit handles this before the microtask. Suspense can keep its
        // layout effects disconnected while the visible list still receives scrolls.
        if (!state.isUnmounted && state.didDataChange && state.layoutDataChangeEpoch !== state.dataChangeEpoch) {
            calculateItemsInView(ctx, { dataChanged: true, doMVCP: true });
        }
    }, WorkKey.dataChangeLayout);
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
        !state.dataSourceChange?.batches
    ) {
        const indexedData = state.indexedData;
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
        } = state;
        const indexedData = state.indexedData;
        const legacyData = indexedData.array;
        const stickyHeaderIndicesArr = state.props.stickyHeaderIndicesArr || [];
        const stickyHeaderIndicesSet = state.props.stickyHeaderIndicesSet || EMPTY_INDEX_SET;
        // Keep both viewports pinned without rebuilding overscan between thumb movements.
        const macOS = !Platform.isWeb && Platform.OS === "macos";
        const preparation = macOS ? state.scrollPreparation : undefined;
        const preparingJump = preparation && Math.abs(preparation.destination - preparation.source) > scrollLength;
        const drawDistance =
            preparingJump || (macOS && state.scrollbarDragging)
                ? 0
                : getEffectiveDrawDistance(ctx, params.drawDistanceMode);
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
        // A plain scroll reuses committed geometry. Span callbacks and source edits can
        // invalidate row topology independently of the item count.
        let layout = ctx.state.layout;
        const sync =
            !didDataChange &&
            !deferGeometry &&
            (params.scrollVelocity === undefined || layout?.length !== dataLength || state.props.overrideItemLayout);
        if (!layout || sync) layout = syncLayoutStoreStructure(ctx);
        if ((sync && syncActiveRowLayoutStoreSpans(ctx)) || (isInitialLayout && state.isFirst))
            syncLayoutStoreState(ctx);

        // Native RTL rows are positioned within the item extent, before the container minimum.
        const includeContentContainerMinSize = Platform.isWeb || !isHorizontalRTL(state);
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
            scrollAdjustPending = peek$(ctx, Signal.scrollAdjustPending) ?? 0;
            // Subtract top padding to put scroll into the coordinate system of the item positions
            const itemOffset = getItemSpaceOffset(ctx, nextScrollState, scrollAdjustPending, topPad);
            scroll = getRenderScrollOffset(ctx, itemOffset, totalSize, topPad);
        };
        updateScroll(scrollState);

        const previousStickyIndex = peek$(ctx, "activeStickyIndex");
        const stickyHeadersChanged = haveStickyHeadersChanged(state);
        const sorted =
            !stickyHeaderIndicesArr.length ||
            (!stickyHeadersChanged && state.stickyScrollRange
                ? state.stickyScrollRange.sorted
                : stickyHeaderIndicesArr.every(
                      (index, i) =>
                          Number.isInteger(index) && index >= 0 && (i === 0 || index > stickyHeaderIndicesArr[i - 1]),
                  ));
        const currentSticky = () =>
            stickyHeaderIndicesArr.length
                ? findCurrentStickyIndex(
                      layout,
                      stickyHeaderIndicesArr,
                      scroll,
                      sorted,
                      state.stickyScrollRange?.position,
                  )
                : -1;
        const publishSticky = (position: number) => {
            const index = stickyHeaderIndicesArr[position] ?? -1;
            state.stickyScrollRange =
                layout && stickyHeaderIndicesArr.length
                    ? {
                          currentIndex: index,
                          indices: stickyHeaderIndicesSet,
                          position,
                          sorted,
                      }
                    : undefined;
            // Mount both headers before the jump. Announce only the issued command.
            if (index !== previousStickyIndex) {
                if (!Platform.isWeb && state.scrollingTo?.sourceViewport?.awaitingCommit) return -1;
                set$(ctx, "activeStickyIndex", index);
            }
            return index;
        };
        const publishVisibility = (firstVisible: number | null | undefined, cached: boolean) => {
            if (firstVisible === undefined) return;
            const { startBuffered, endBuffered, startNoBuffer, endNoBuffer } = state;
            maybeEmitFirstVisibleItemChanged(state, firstVisible);
            if (!cached && !queuedInitialLayout && !state.didContainersLayout) {
                const isInitialLayoutReady =
                    (!hasActiveInitialScroll(state) &&
                        checkAllSizesKnown(state, state.startNoBuffer, state.endNoBuffer)) ||
                    checkAllSizesKnown(state, state.startBuffered, state.endBuffered);
                if (isInitialLayoutReady) {
                    setDidLayout(ctx);
                    handleInitialScrollLayoutReady(ctx);
                }
            }

            // Even an empty viewport must end any pending minimum-view-time credit.
            const pairs = state.viewabilityPairs;
            if (pairs && hasViewabilityConsumers(ctx)) {
                updateViewableItems(
                    ctx,
                    pairs,
                    scrollLength,
                    startNoBuffer ?? -1,
                    endNoBuffer ?? -1,
                    startBuffered ?? -1,
                    endBuffered ?? -1,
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
        if (scrollingTo?.animated && !Platform.isWeb) {
            // Native moves before JS sees the next event. Keep one observed step ahead
            // across layout passes, capped so a skipped event cannot allocate the whole trip.
            const remaining = getIssuedOffset(scrollingTo) - scrollState;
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
            ? Math.max(-1, Math.min(1, speed / RENDER_RANGE_PROJECTION_FULL_VELOCITY)) *
              Math.max(0, Math.min(scrollBufferTop, scrollBufferBottom))
            : 0;

        if (
            !Platform.isWeb &&
            state.synchronousScrollActive &&
            projectedBufferAdjustment !== 0 &&
            !state.scrollPreparation
        ) {
            // Budget for a slow render and mount, without projecting a fling across the whole list.
            const ahead = Math.min(Math.abs(speed) * 80, state.scrollLength * 1.5);
            if (speed > 0) scrollBufferBottom = Math.max(scrollBufferBottom, ahead - projectedBufferAdjustment);
            else scrollBufferTop = Math.max(scrollBufferTop, ahead + projectedBufferAdjustment);
        }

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

        // A cached window can still cross a sticky boundary or need an anchor correction.
        const bounds = state.scrollForNextCalculateItemsInView;
        if (
            bounds &&
            !hasEstimatedInitialLayout &&
            !suppressInitialScrollSideEffects &&
            !didDataChange &&
            !forceFullItemPositions &&
            !stickyHeadersChanged &&
            (bounds.top !== null || bounds.bottom !== null) &&
            (bounds.top === null || scrollTopBuffered > bounds.top) &&
            (bounds.bottom === null || scrollBottomBuffered < bounds.bottom) &&
            (!Platform.isWeb || !isInMVCPActiveMode(state)) &&
            (stickyHeaderIndicesArr[currentSticky()] ?? -1) === previousStickyIndex
        ) {
            publishVisibility(readVisibleRange(ctx, layout, scroll, scrollBottom), true);
            if (didMeasureEstimatedLayout) notifyStickyHeaderChange(state, previousStickyIndex);
            return;
        }

        // A deferred item-size correction must land in any pass that repositions items, or they move without it.
        const shouldApplyDeferredMVCP =
            !hasEstimatedInitialLayout && !params.doMVCP && state.scheduledWork.has(WorkKey.mvcpRecalculate);
        if (shouldApplyDeferredMVCP) {
            state.scheduledWork.cancel(WorkKey.mvcpRecalculate);
        }
        const doMVCP = !hasEstimatedInitialLayout && (params.doMVCP || shouldApplyDeferredMVCP);
        const mvcpAdjustmentSource = shouldApplyDeferredMVCP ? "item-size" : params.mvcpAdjustmentSource;
        const sourceBatches = state.dataSourceChange?.batches;
        const prepend =
            doMVCP &&
            didDataChange &&
            sourceBatches &&
            !state.didColumnsChange &&
            state.props.numColumns === 1 &&
            (state.props.getItemType ||
                (!Platform.isWeb && state.props.alignItemsAtEnd && state.props.maintainScrollAtEnd))
                ? getDataSourcePrepend(sourceBatches)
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
        layout = ctx.state.layout;
        if (
            didReconcile &&
            state.didFinishInitialScroll &&
            shouldMaintainScrollAtEndOnDataChange(state) &&
            (peek$(ctx, "isFollowingEnd") || peek$(ctx, "isWithinMaintainScrollAtEndThreshold"))
        ) {
            prepareEndScroll(ctx);
        }

        // Share rows only within this pass. A seek can inspect a much larger prefix outside this window.
        const source = indexedData.source && state.props.getFixedItemSize ? indexedData : undefined;
        const prepared: PreparedItems | undefined = source ? new Map() : undefined;
        const revision = source?.getRevision();
        const prepareWindow = (start: number, end: number) => {
            const { didChange, range } = materializeFixedLayoutStoreRangeAtOffsets(ctx, start, end, prepared);
            if (didChange) syncLayoutStoreState(ctx);
            return range && materializeLayoutStoreRange(ctx, range.start, range.end);
        };

        const secondFrame =
            secondFrameStart !== undefined && !didReconcile
                ? prepareWindow(secondFrameStart, secondFrameStart + 2 * scrollLength)
                : undefined;
        let layoutStoreMaterializedRange = prepareWindow(scrollTopBuffered, scrollBottomBuffered);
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
                layoutStoreMaterializedRange = prepareWindow(scrollTopBuffered, scrollBottomBuffered);
                totalSize = getContentSize(ctx, includeContentContainerMinSize);
            }
        };
        settleViewport();

        let protectedContainerKeys = !Platform.isWeb ? scrollingTo?.sourceViewport?.keys : undefined;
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
        const scrollAdjustPendingBeforeMVCP = peek$(ctx, Signal.scrollAdjustPending) ?? 0;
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
                              state.dataSourceChange?.anchors?.has(state.idCache[anchorIndex]) &&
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
                              prepareWindow(start, end);
                              projectViewport();

                              // The translated viewport can cross a sticky boundary as fixed sizes settle.
                              const didChangePinnedSizes = reconcileLayoutStorePinnedIndices(
                                  ctx,
                                  currentSticky(),
                                  prepared,
                              );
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
                (peek$(ctx, Signal.scrollAdjustPending) ?? 0) !== scrollAdjustPendingBeforeMVCP);
        if (didMVCPAdjustScroll) {
            updateScroll(state.scroll);
            updateScrollRange();
        }
        // Native may already have applied and clamped a measurement adjustment before
        // its scroll event arrives. Keep that viewport covered alongside the modeled one.
        const observedNativeScroll =
            !Platform.isWeb &&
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
            layoutStoreMaterializedRange = prepareWindow(scrollTopBuffered, scrollBottomBuffered);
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
        let currentStickyIdx = currentSticky();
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
                    prepared,
                    layoutStoreMaterializedRange,
                    destinationStickyIdx,
                    pinRows,
                )
            )
                break;
            layoutStoreMaterializedRange = prepareWindow(scrollTopBuffered, scrollBottomBuffered);
            settleViewport();
            pinned = alwaysRenderIndicesSet;
            currentStickyIdx = currentSticky();
        }
        if (!layoutStoreMaterializedRange && state.scrollTargetPinnedRange) {
            pinRows(state.scrollTargetPinnedRange.start, state.scrollTargetPinnedRange.end);
        }
        if (secondFrame) pinRows(secondFrame.start, secondFrame.end);
        const origin = !Platform.isWeb ? scrollingTo?.sourceViewport?.origin : undefined;
        if (origin) {
            const top = getItemSpaceOffset(ctx, origin.offset, scrollAdjustPending, topPad);
            const range = layout?.findIndexRangeAtOffsets(top, top + scrollLength);
            if (range) pinRows(range.start, range.end);
            origin.stickyIndex =
                stickyHeaderIndicesArr[findCurrentStickyIndex(layout, stickyHeaderIndicesArr, top, sorted)] ?? -1;
            if (origin.stickyIndex >= 0) pinRows(origin.stickyIndex);
        }
        const activeStickyIndex = publishSticky(currentStickyIdx);
        // A source reset or structural edit from a listener schedules its own layout.
        if (state.pendingDataSourceChange) return;
        const firstVisibleIndex = readVisibleRange(ctx, layout, scroll, scrollBottom, {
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
            // A position or sticky-header listener can edit the source during this pass.
            prepared: source === state.indexedData && revision === source.getRevision() ? prepared : undefined,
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

        publishVisibility(firstVisibleIndex, false);
        notifySticky(activeStickyIndex);
    });
    return result;
}
