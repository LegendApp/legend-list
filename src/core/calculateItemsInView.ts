import { ENABLE_DEBUG_VIEW, MAX_ANIMATED_SCROLL_VIEWPORTS, POSITION_OUT_OF_VIEW } from "@/constants";
import { IsNative, IsNewArchitecture } from "@/constants-platform";
import { evaluateBootstrapInitialScroll } from "@/core/bootstrapInitialScroll";
import { getScrollRangeEnd } from "@/core/clampScrollOffset";
import { createContainerItemMetadata, resolveContainerItemMetadata } from "@/core/containerItemMetadata";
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
import { getLayoutOffsetForStore, getLayoutSizeForStore } from "@/core/layoutAccessors";
import {
    getActiveLayoutStore,
    getSparseIdCacheSnapshot,
    materializeLayoutStoreRange,
    rebuildLayoutStoreExact,
    reconcileLayoutStoreDataChange,
    syncActiveRowLayoutStoreSpans,
    syncLayoutStoreState,
    syncLayoutStoreStructure,
} from "@/core/layoutStoreLifecycle";
import { prepareMVCP } from "@/core/mvcp";
import { getObservedScrollOffset } from "@/core/observedScroll";
import {
    getBufferedRenderEnd,
    getRenderBufferMultiplier,
    getRenderScrollOffset,
    getRenderViewportEnd,
} from "@/core/renderScrollRange";
import { resetLayoutCachesForDataChange } from "@/core/resetLayoutCachesForDataChange";
import { scheduleContainerLayout, triggerMountedContainerLayouts } from "@/core/scheduleContainerLayout";
import { getScrollTargetViewport, reconcileActiveScrollTarget } from "@/core/scrollTo";
import { prepareEndScroll, resolveInitialScrollOffset } from "@/core/scrollWindow";
import { shouldMaintainScrollAtEndOnDataChange } from "@/core/shouldMaintainScrollAtEndOnDataChange";
import {
    findCurrentStickyIndex,
    getStickyHeaderPosition,
    haveStickyHeadersChanged,
    notifyStickyHeaderChange,
} from "@/core/stickyHeaders";
import { syncMountedContainer } from "@/core/syncMountedContainer";
import { getViewabilityStartOffset, hasViewabilityConsumers, updateViewableItems } from "@/core/viewability";
import { batchedUpdates } from "@/platform/batchedUpdates";
import { Platform } from "@/platform/Platform";
import { getContentSize } from "@/state/getContentSize";
import { type DeferredListeners, peek$, type StateContext, set$ } from "@/state/state";
import type { InternalState, ScrollAdjustmentSource } from "@/types.internal";
import { checkAllSizesKnown } from "@/utils/checkAllSizesKnown";
import { getExpandedContainerPoolSize } from "@/utils/containerPool";
import { findAvailableContainers } from "@/utils/findAvailableContainers";
import type { DrawDistanceMode } from "@/utils/getEffectiveDrawDistance";
import { getEffectiveDrawDistance } from "@/utils/getEffectiveDrawDistance";
import { getId } from "@/utils/getId";
import { getItemSize, getKnownOrFixedItemSize } from "@/utils/getItemSize";
import { getScrollVelocity } from "@/utils/getScrollVelocity";
import { hasActiveInitialScroll } from "@/utils/hasActiveInitialScroll";
import { isNullOrUndefined } from "@/utils/helpers";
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

function isStickyIndexActive(ctx: StateContext, targetIndex: number): boolean {
    const state = ctx.state;
    let isActive = false;
    for (const containerIndex of state.stickyContainerPool) {
        const key = peek$(ctx, `containerItemKey${containerIndex}`);
        const itemIndex = key ? state.indexByKey.get(key) : undefined;
        if (itemIndex === targetIndex) {
            isActive = true;
            break;
        }
    }

    return isActive;
}

function handleStickyActivation(
    ctx: StateContext,
    stickyArray: number[],
    currentStickyIdx: number,
    needNewContainers: number[],
    needNewContainersSet: Set<number>,
    startBuffered: number,
    endBuffered: number,
): void {
    const state = ctx.state;

    // Activate current and previous sticky items, but only if they're not already covered by regular buffered range
    for (let offset = 0; offset <= 1; offset++) {
        const idx = currentStickyIdx - offset;
        if (idx < 0) continue;

        const stickyIndex = stickyArray[idx];
        if (isStickyIndexActive(ctx, stickyIndex)) continue;
        const stickyId = state.idCache[stickyIndex] ?? getId(state, stickyIndex);

        // Only add if it's not already in the regular buffered range and not already in containers
        if (
            stickyId &&
            !state.containerItemKeys.has(stickyId) &&
            (stickyIndex < startBuffered || stickyIndex > endBuffered) &&
            !needNewContainersSet.has(stickyIndex)
        ) {
            needNewContainersSet.add(stickyIndex);
            needNewContainers.push(stickyIndex);
        }
    }
}

function handleStickyRecycling(
    ctx: StateContext,
    layout: LayoutStore | undefined,
    stickyArray: number[],
    scroll: number,
    drawDistance: number,
    currentStickyIdx: number,
    pendingRemoval: number[],
    isPinnedRenderIndex: (itemIndex: number) => boolean,
): void {
    const state = ctx.state;
    const sourceKeys = IsNative ? state.scrollingTo?.sourceViewport?.keys : undefined;
    for (const containerIndex of state.stickyContainerPool) {
        const itemKey = peek$(ctx, `containerItemKey${containerIndex}`);
        if (!itemKey || sourceKeys?.has(itemKey)) continue;
        const itemIndex = state.indexByKey.get(itemKey);
        if (itemIndex === undefined || isPinnedRenderIndex(itemIndex)) continue;

        const arrayIdx = getStickyHeaderPosition(state, itemIndex);
        if (arrayIdx === -1) {
            state.stickyContainerPool.delete(containerIndex);
            // Pinned rows join the pool without becoming sticky; releasing them must not re-render them.
            if (peek$(ctx, `containerSticky${containerIndex}`)) {
                set$(ctx, `containerSticky${containerIndex}`, false);
            }
            continue;
        }

        // Keep current and adjacent sticky items, recycle distant ones
        const isRecentSticky = arrayIdx >= currentStickyIdx - 1 && arrayIdx <= currentStickyIdx + 1;
        if (isRecentSticky) continue;

        const nextIndex = stickyArray[arrayIdx + 1];
        let shouldRecycle = false;

        if (nextIndex) {
            const nextPos = getLayoutOffsetForStore(layout, nextIndex);
            shouldRecycle = nextPos !== undefined && scroll > nextPos + drawDistance * 2;
        } else {
            const currentId = state.idCache[itemIndex] ?? getId(state, itemIndex);
            if (currentId) {
                const currentPos = getLayoutOffsetForStore(layout, itemIndex);
                const currentSize =
                    getLayoutSizeForStore(layout, itemIndex) ??
                    getItemSize(ctx, currentId, itemIndex, getDataItem(state, itemIndex));
                shouldRecycle = currentPos !== undefined && scroll > currentPos + currentSize + drawDistance * 3;
            }
        }

        if (shouldRecycle) {
            pendingRemoval.push(containerIndex);
        }
    }
}

interface VisibleRangeState {
    endBuffered?: number | null;
    endNoBuffer: number | null;
    firstFullyOnScreenIndex: number | undefined;
    firstVisibleIndex: number | null;
    startNoBuffer: number | null;
}

function trackVisibleRange(
    range: VisibleRangeState,
    i: number,
    top: number,
    size: number,
    scroll: number,
    scrollBottom: number,
    firstVisibleScroll: number | null | undefined,
) {
    if (range.startNoBuffer === null && top + size > scroll && top <= scrollBottom) {
        range.startNoBuffer = i;
    }
    if (typeof firstVisibleScroll === "number" && range.firstVisibleIndex === null && top + size > firstVisibleScroll) {
        range.firstVisibleIndex = i;
    }
    // Subtract 10px for a little buffer so it can be slightly off screen, but still
    // require the row to begin within the visible window so we don't anchor to the
    // next item below an oversized partially visible row.
    if (range.firstFullyOnScreenIndex === undefined && top >= scroll - 10 && top <= scrollBottom) {
        range.firstFullyOnScreenIndex = i;
    }
    if (range.startNoBuffer !== null && top <= scrollBottom) range.endNoBuffer = i;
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
) {
    const { state } = ctx;
    const { alwaysRenderIndicesArr, stickyHeaderIndicesArr } = state.props;
    const pin = state.scrollTargetPinnedRange;
    if (!alwaysRenderIndicesArr.length && !pin && currentStickyIdx < 0) return false;

    let didChange = false;
    const prepare = (start: number, end = start) => {
        if (renderedRange && start >= renderedRange.start && end <= renderedRange.end) return;
        didChange = materializeFixedLayoutStoreRange(ctx, start, end) || didChange;
        materializeLayoutStoreRange(ctx, start, end);
    };
    for (const index of alwaysRenderIndicesArr) prepare(index);
    if (pin) prepare(pin.start, pin.end);
    const prepareSticky = (position: number) => {
        if (position >= 0) prepare(stickyHeaderIndicesArr[position]);
        if (position > 0) prepare(stickyHeaderIndicesArr[position - 1]);
    };
    prepareSticky(currentStickyIdx);
    if (destinationStickyIdx !== currentStickyIdx) prepareSticky(destinationStickyIdx);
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

function clearUnsafeSizeCaches(state: InternalState) {
    state.sizes.clear();
    state.sizesKnown.clear();
    for (const key in state.averageSizes) {
        delete state.averageSizes[key];
    }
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

function finishRange(
    ctx: StateContext,
    range: VisibleRangeState,
    scrollLength: number,
    viewability: InternalState["viewabilityConfigCallbackPairs"],
    phase?: "estimated" | "bootstrap" | "ready",
    finishSticky?: () => void,
) {
    if (phase === "estimated") return;
    if (phase === "bootstrap") {
        evaluateBootstrapInitialScroll(ctx);
        return;
    }

    const { state } = ctx;
    const { startNoBuffer, endNoBuffer, startBuffered: bufferedStart, endBuffered: bufferedEnd } = range;
    maybeEmitFirstVisibleItemChanged(state, startNoBuffer);

    if (phase === "ready" && !state.didContainersLayout) {
        const isInitialLayoutReady = hasActiveInitialScroll(state)
            ? checkAllSizesKnown(state, state.startBuffered, state.endBuffered)
            : checkAllSizesKnown(state, state.startNoBuffer, state.endNoBuffer) ||
              checkAllSizesKnown(state, state.startBuffered, state.endBuffered);
        if (isInitialLayoutReady) {
            setDidLayout(ctx);
            handleInitialScrollLayoutReady(ctx);
        }
    }

    // A calculated empty range must clear reported rows and pending dwell.
    if (viewability) {
        updateViewableItems(
            state,
            ctx,
            viewability,
            scrollLength,
            startNoBuffer ?? 0,
            endNoBuffer ?? -1,
            bufferedStart ?? startNoBuffer ?? 0,
            bufferedEnd ?? endNoBuffer ?? -1,
        );
    }

    finishSticky?.();
}

function updateVisibleRangeForCachedRange(
    ctx: StateContext,
    layout: LayoutStore | undefined,
    viewabilityConfigCallbackPairs: InternalState["viewabilityConfigCallbackPairs"],
    scrollLength: number,
    viewability: InternalState["viewabilityConfigCallbackPairs"],
    scroll: number,
    scrollBottom: number,
) {
    const state = ctx.state;
    const { endBuffered, startBuffered } = state;

    if (startBuffered === null || endBuffered === null || startBuffered < 0 || endBuffered < startBuffered) {
        return;
    }

    const visibleRange: VisibleRangeState = {
        endNoBuffer: null,
        firstFullyOnScreenIndex: undefined,
        firstVisibleIndex: null,
        startNoBuffer: null,
    };
    const startOffset = getViewabilityStartOffset(state.props.viewabilityConfig);
    const firstVisibleScroll = startOffset >= scrollLength ? null : startOffset > 0 ? scroll + startOffset : undefined;

    const track = (index: number, top: number, size: number) => {
        trackVisibleRange(visibleRange, index, top, size, scroll, scrollBottom, firstVisibleScroll);
    };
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

    Object.assign(state, visibleRange, {
        idsInView: getIdsInVisibleRange(state, visibleRange),
    });

    maybeEmitFirstVisibleItemChanged(
        state,
        firstVisibleScroll === undefined ? visibleRange.startNoBuffer : visibleRange.firstVisibleIndex,
    );

    // An empty item viewport (for example, within a footer) still ends visibility
    // and must revoke any minimum-view-time credit before a row can reenter.
    if (viewabilityConfigCallbackPairs) {
        updateViewableItems(
            ctx,
            viewabilityConfigCallbackPairs,
            scrollLength,
            visibleRange.startNoBuffer ?? -1,
            visibleRange.endNoBuffer ?? -1,
            startBuffered,
            endBuffered,
            layout,
        );
    }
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
            containerItemKeys,
            idCache,
            indexByKey,
            props: { alwaysRenderIndicesArr, alwaysRenderIndicesSet, keyExtractor },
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
        const didDataChange =
            !!params.dataChanged &&
            !state.isFirst &&
            (!state.didDataChange || state.layoutDataChangeEpoch !== state.dataChangeEpoch);
        const { hasEstimatedInitialLayout } = state;
        const isInitialLayout = !!initialLayout;
        const bootstrapInitialScrollState = state.initialScroll?.bootstrap;
        const suppressInitialScrollSideEffects = !!bootstrapInitialScrollState;
        const prevNumContainers = peek$(ctx, "numContainers");
        if (scrollLength === 0 || !prevNumContainers) {
            if (didDataChange && !state.dataSourceMutationApplied) {
                syncLayoutStoreStructure(ctx);
                reconcileLayoutStoreDataChange(ctx);
                syncLayoutStoreState(ctx);
                state.layoutDataChangeEpoch = state.dataChangeEpoch;
            }
            return;
        }
        const dataLength = indexedData.getLength();
        if (!didDataChange || !getActiveLayoutStore(ctx)) syncLayoutStoreStructure(ctx);
        if (isInitialLayout && state.isFirst) {
            syncLayoutStoreState(ctx);
        }
        if (!didDataChange && syncActiveRowLayoutStoreSpans(ctx)) {
            syncLayoutStoreState(ctx);
        }

        // Native RTL rows are positioned within the item extent, before the container minimum.
        const includeContentContainerMinSize = Platform.OS === "web" || !isHorizontalRTL(state);
        let totalSize = getContentSize(ctx, includeContentContainerMinSize);
        let changedContainerIds: Set<number> | undefined;
        const topPad = getStartOffsetAdjustment(ctx);
        const numColumns = peek$(ctx, "numColumns");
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
                scrollTopBuffered,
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
                    updateVisibleRangeForCachedRange(
                        ctx,
                        layout,
                        viewabilityConfigCallbackPairs,
                        scrollLength,
                        scroll,
                        scrollBottom,
                    );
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

        if (didDataChange) {
            syncLayoutStoreStructure(ctx);
            syncActiveRowLayoutStoreSpans(ctx);
        }
        if (params.refreshFixedSizes) {
            rebuildLayoutStoreExact(ctx);
            // The array API refreshes explicit fixed sizes after extraData changes.
            // A source continues to resolve sizes only as its indices are requested.
            if (legacyData) materializeFixedLayoutStoreRange(ctx, 0, dataLength - 1);
        }
        layout = getActiveLayoutStore(ctx);
        const hasActiveLayoutStore = !!layout;
        const canReconcileLayoutStoreDataChange =
            didDataChange &&
            hasActiveLayoutStore &&
            !state.dataSourceNeedsReset &&
            !didApplyDataSourceMutation &&
            // Index-keyed arrays retain measurements at the same index.
            (state.props.hasReliableKeyExtractor || !state.props.dataSource);
        const previousIdCache = canReconcileLayoutStoreDataChange ? getSparseIdCacheSnapshot(state) : undefined;
        if (didDataChange && !didApplyDataSourceMutation) {
            if (state.dataSourceNeedsReset) {
                // A source reset invalidates geometry, including the keyed cache used
                // to suppress unchanged native measurements. Clear both owners together.
                clearUnsafeSizeCaches(state);
                triggerMountedContainerLayouts(ctx);
            }
            resetLayoutCachesForDataChange(state, {
                includeLayoutStoreMeasurements: !canReconcileLayoutStoreDataChange,
            });
        }

        const shouldMaterializeLayoutStoreRange =
            hasActiveLayoutStore && (!didDataChange || didApplyDataSourceMutation);
        const secondFrame =
            secondFrameStart !== undefined && shouldMaterializeLayoutStoreRange
                ? materializeLayoutStoreOffsetRange(ctx, secondFrameStart, secondFrameStart + 2 * scrollLength)
                : undefined;
        let layoutStoreMaterializedRange = shouldMaterializeLayoutStoreRange
            ? materializeLayoutStoreOffsetRange(ctx, scrollTopBuffered, scrollBottomBuffered)
            : undefined;
        let didReconcileLayoutStoreDataChange = false;

        if (!layoutStoreMaterializedRange && canReconcileLayoutStoreDataChange) {
            didReconcileLayoutStoreDataChange = reconcileLayoutStoreDataChange(ctx, {
                didKeyExtractorChange: state.dataChangeKeyExtractorChanged,
                previousIdCache,
            });
            if (didReconcileLayoutStoreDataChange) {
                layout = getActiveLayoutStore(ctx);
                if (
                    state.didFinishInitialScroll &&
                    shouldMaintainScrollAtEndOnDataChange(state) &&
                    (peek$(ctx, "isFollowingEnd") || peek$(ctx, "isWithinMaintainScrollAtEndThreshold"))
                ) {
                    prepareEndScroll(ctx);
                }
                layoutStoreMaterializedRange = materializeLayoutStoreOffsetRange(
                    ctx,
                    scrollTopBuffered,
                    scrollBottomBuffered,
                );
            }
        }

        if (!layoutStoreMaterializedRange && didDataChange && hasActiveLayoutStore && !didApplyDataSourceMutation) {
            const didFailReliableReconcile = canReconcileLayoutStoreDataChange && !didReconcileLayoutStoreDataChange;
            if (didFailReliableReconcile) {
                clearUnsafeSizeCaches(state);
                triggerMountedContainerLayouts(ctx);
            }
            resetLayoutCachesForDataChange(state);
            rebuildLayoutStoreExact(ctx);
            layout = getActiveLayoutStore(ctx);
            layoutStoreMaterializedRange = materializeLayoutStoreOffsetRange(
                ctx,
                scrollTopBuffered,
                scrollBottomBuffered,
            );
        }

        syncLayoutStoreState(ctx);
        // Advance the position snapshot for later pending renders and the eventual commit.
        if (didDataChange) {
            state.layoutDataChangeEpoch = state.dataChangeEpoch;
        }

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
                )
            )
                break;
            layoutStoreMaterializedRange = materializeLayoutStoreOffsetRange(
                ctx,
                scrollTopBuffered,
                scrollBottomBuffered,
            );
            settleViewport();
            stickyRange = {};
            currentStickyIdx = currentSticky(stickyRange);
        }
        const activeStickyIndex = publishSticky(currentStickyIdx, stickyRange);
        const firstVisibleItemStartOffset = getViewabilityStartOffset(state.props.viewabilityConfig);
        const firstVisibleScroll =
            firstVisibleItemStartOffset >= scrollLength
                ? null
                : firstVisibleItemStartOffset > 0
                  ? scroll + firstVisibleItemStartOffset
                  : undefined;

        ////// Prepare for loop
        let startBuffered: number | null = null;
        let startBufferedId: string | null = null;
        let endBuffered: number | null = null;

        const contentEnd = totalSize - topPad;
        let nextTop: number | undefined | null;
        let nextBottom: number | undefined | null;

        const visibleRange: VisibleRangeState = {
            endNoBuffer: null,
            firstFullyOnScreenIndex: undefined,
            firstVisibleIndex: null,
            startNoBuffer: null,
        };

        if (layoutStoreMaterializedRange) {
            const { start, end } = layoutStoreMaterializedRange;
            const initial = hasActiveInitialScroll(state);
            // Prime the next fixed row before a container is recycled into it.
            if (end + 1 < dataLength && state.props.getFixedItemSize && (initial || !state.didContainersLayout)) {
                getKnownOrFixedItemSize(ctx, end + 1);
            }
            layout!.forEachLayout(start, end, (i, top, layoutSize) => {
                if (top > scrollBottomBuffered) return;
                const size = getVisibleLoopItemSize(ctx, i, layoutSize, initial);
                trackVisibleRange(visibleRange, i, top, size, scroll, scrollBottom, firstVisibleScroll);
                if (startBuffered === null && top + size > scrollTopBuffered) {
                    startBuffered = i;
                    startBufferedId = idCache[i];
                    nextTop = scrollTopBuffered < 0 ? null : top;
                }
                if (startBuffered !== null) {
                    endBuffered = i;
                    nextBottom = scrollBottomBuffered > contentEnd ? null : top + size;
                }
            });
        }

        visibleRange.endBuffered = endBuffered;
        visibleRange.startBuffered = startBuffered;
        Object.assign(state, visibleRange, {
            idsInView: getIdsInVisibleRange(state, visibleRange),
            startBufferedId,
        });

        // Precompute the scroll that will be needed for the range to change
        // so it can be skipped if not needed
        if (nextTop !== undefined && nextBottom !== undefined) {
            state.scrollForNextCalculateItemsInView =
                isNullOrUndefined(nextTop) && isNullOrUndefined(nextBottom)
                    ? undefined
                    : {
                          bottom: nextBottom,
                          top: nextTop,
                      };
        } else if (state.props.hasExternalScroll) {
            // A shared owner can keep scrolling while this list is entirely out of range.
            // Re-enter calculation only when the buffer reaches the list again.
            if (scrollBottomBuffered < 0) {
                state.scrollForNextCalculateItemsInView = { bottom: 0, top: null };
            } else if (scrollTopBuffered > contentEnd) {
                state.scrollForNextCalculateItemsInView = { bottom: null, top: contentEnd };
            }
        }

        let numContainers = prevNumContainers;
        // Reset containers that aren't used anymore because the data has changed
        const pendingRemoval: number[] = [];
        if (didDataChange) {
            for (let i = 0; i < numContainers; i++) {
                const itemKey = peek$(ctx, `containerItemKey${i}`);
                if (!keyExtractor || (itemKey && indexByKey.get(itemKey) === undefined)) {
                    pendingRemoval.push(i);
                }
            }
        }

        const pin = state.scrollTargetPinnedRange;
        const origin = IsNative ? scrollingTo?.sourceViewport?.origin : undefined;
        const isPinnedRenderIndex = (index: number) =>
            alwaysRenderIndicesSet.has(index) ||
            (!!pin && index >= pin.start && index <= pin.end) ||
            (IsNative && index === origin?.stickyIndex);

        // Container signals notify after the sync loop so each subscriber runs once per pass.
        const deferred: DeferredListeners = new Map();
        const syncSticky = (slot: number, index: number) => {
            const sticky = stickyHeaderIndicesSet.has(index);
            const signal = `containerSticky${slot}` as const;
            if (sticky || peek$(ctx, signal)) set$(ctx, signal, sticky, deferred);
            // The pool also protects non-sticky rows pinned by the list or caller.
            if (sticky || isPinnedRenderIndex(index)) state.stickyContainerPool.add(slot);
            else state.stickyContainerPool.delete(slot);
        };
        // An already mounted row can become a header without a new allocation.
        if ((stickyHeadersChanged || (didDataChange && stickyHeaderIndicesSet.size > 0)) && containerItemKeys.size) {
            for (const [key, slot] of containerItemKeys) {
                const index = indexByKey.get(key);
                if (index !== undefined) syncSticky(slot, index);
            }
            if (IsNative) set$(ctx, "stickySettle", (peek$(ctx, "stickySettle") ?? 0) + 1, deferred);
        }
        // Place newly added items into containers
        if ((startBuffered !== null && endBuffered !== null) || alwaysRenderIndicesArr.length || pin) {
            const allocationStart = startBuffered ?? 0;
            const allocationEnd = endBuffered ?? -1;
            const needNewContainers: number[] = [];
            let needNewContainersSet: Set<number> | undefined;
            const addPinnedIndex = (index: number) => {
                if (index >= 0 && index < dataLength) {
                    const id = idCache[index] ?? getId(state, index);
                    const containerIndex = containerItemKeys.get(id);
                    if (containerIndex !== undefined) {
                        state.stickyContainerPool.add(containerIndex);
                    } else if (!isNullOrUndefined(id)) {
                        needNewContainersSet ??= new Set(needNewContainers);
                        if (needNewContainersSet.has(index)) return;
                        needNewContainersSet.add(index);
                        needNewContainers.push(index);
                    }
                }
            };

            for (let i = allocationStart; i <= allocationEnd; i++) {
                const id = idCache[i] ?? getId(state, i);
                if (!containerItemKeys.has(id)) {
                    needNewContainers.push(i);
                }
            }

            for (const index of alwaysRenderIndicesArr) {
                addPinnedIndex(index);
            }
            if (pin) {
                for (let index = pin.start; index <= pin.end; index++) {
                    addPinnedIndex(index);
                }
            }

            if (secondFrame) {
                for (let i = secondFrame.start; i <= secondFrame.end; i++) {
                    if (i < allocationStart || i > allocationEnd) addPinnedIndex(i);
                }
            }
            if (origin) {
                const top = getItemSpaceOffset(ctx, origin.offset, scrollAdjustPending, topPad);
                const range = layout?.findIndexRangeAtOffsets(top, top + scrollLength);
                if (range) for (let i = range.start; i <= range.end; i++) addPinnedIndex(i);
                origin.stickyIndex =
                    stickyHeaderIndicesArr[findCurrentStickyIndex(layout, stickyHeaderIndicesArr, top, sorted)] ?? -1;
                addPinnedIndex(origin.stickyIndex);
            }

            // Handle sticky item activation
            if (stickyHeaderIndicesArr.length > 0) {
                handleStickyActivation(
                    ctx,
                    stickyHeaderIndicesArr,
                    currentStickyIdx,
                    needNewContainers,
                    needNewContainersSet ?? new Set(needNewContainers),
                    allocationStart,
                    allocationEnd,
                );
            }

            if (needNewContainers.length > 0) {
                const availableContainerAllocations = findAvailableContainers(
                    ctx,
                    needNewContainers,
                    allocationStart,
                    allocationEnd,
                    pendingRemoval,
                    protectedContainerKeys,
                    // Initial end alignment has no scroll velocity yet. Keep its
                    // target-side rows first until the initial scroll settles.
                    // After a pause velocity can be zero on the first movement;
                    // use its displacement without treating initial insets as motion.
                    hasActiveInitialScroll(state)
                        ? initialScroll?.viewPosition === 1
                        : speed < 0 || (speed === 0 && state.scrollBufferDirection === -1),
                );
                for (const allocation of availableContainerAllocations) {
                    const i = allocation.itemIndex;
                    const containerIndex = allocation.containerIndex;
                    const id = idCache[i] ?? getId(state, i);

                    // Remove old key from cache
                    const oldKey = peek$(ctx, `containerItemKey${containerIndex}`);
                    if (oldKey && oldKey !== id) {
                        containerItemKeys!.delete(oldKey);
                    }
                    // Publish coherent assignment metadata before reactive signals can render the container.
                    // The allocated type also seeds fixed-size resolution without calling getItemType again.
                    state.containerItemMetadata.set(
                        containerIndex,
                        createContainerItemMetadata(state, i, indexedData.getItem(i), allocation.itemType),
                    );

                    if (oldKey !== id) {
                        changedContainerIds ??= new Set();
                        changedContainerIds.add(containerIndex);
                        // Generations distinguish a delayed native measurement from a newer
                        // assignment even if this physical slot later returns to the same key.
                        state.containerItemGenerations[containerIndex] =
                            (state.containerItemGenerations[containerIndex] ?? 0) + 1;

                        // Opted-out lists never publish this signal at all. Containers left
                        // undefined default to ready in the position components, so an opted-out
                        // list pays nothing for the feature.
                        if (state.props.hideItemsUntilMeasured) {
                            // A dynamic row must stay measurable without painting at its
                            // provisional recycled position. A cached size or a fixed size means
                            // measurement has nothing to correct, so those render immediately. The
                            // cheap check runs first so getFixedItemSize is only called for rows
                            // we would otherwise hide.
                            const isLayoutReady =
                                state.sizesKnown.has(id) ||
                                resolveContainerItemMetadata(state, containerIndex, i, indexedData.getItem(i))
                                    .fixedItemSize !== undefined;
                            set$(ctx, `containerLayoutReady${containerIndex}`, isLayoutReady, deferred);
                        }
                    }

                    // Container subscriptions can render synchronously when the key is published.
                    // Make the reverse lookup available first so getRenderedItem can resolve it.
                    indexByKey.set(id, i);
                    set$(ctx, `containerItemKey${containerIndex}`, id, deferred);
                    set$(ctx, `containerItemIndex${containerIndex}`, i, deferred);
                    set$(ctx, `containerItemData${containerIndex}`, indexedData.getItem(i), deferred);

                    // Update cache when adding new item
                    containerItemKeys!.set(id, containerIndex);
                    state.userScrollAnchorReset?.keys.add(id);

                    syncSticky(containerIndex, i);

                    if (containerIndex >= numContainers) {
                        numContainers = containerIndex + 1;
                    }
                }

                if (numContainers !== prevNumContainers) {
                    set$(ctx, "numContainers", numContainers);
                    if (numContainers > peek$(ctx, "numContainersPooled")) {
                        set$(ctx, "numContainersPooled", getExpandedContainerPoolSize(dataLength, numContainers));
                    }
                }
            }

            if (state.userScrollAnchorReset?.keys.size === 0) {
                state.userScrollAnchorReset = undefined;
            }
        }

        // Handle sticky container recycling
        const hasStickyContainers = state.stickyContainerPool.size > 0;
        if (hasStickyContainers) {
            handleStickyRecycling(
                ctx,
                layout,
                stickyHeaderIndicesArr,
                scroll,
                drawDistance,
                currentStickyIdx,
                pendingRemoval,
                isPinnedRenderIndex,
            );
        }

        const pendingRemovalSet = pendingRemoval.length > 0 ? new Set(pendingRemoval) : undefined;
        let didChangePositions = false;
        let didChangeIndex = false;
        // Grid spans and RTL positions can change independently of the row tops.
        const canReuseContainerSync = numColumns === 1 && !isHorizontalRTL(state);
        const syncOnlyChanged =
            canReuseContainerSync &&
            state.containerSyncAdjust === scrollAdjustPending &&
            !didDataChange &&
            !state.didDataChange &&
            !forceFullItemPositions &&
            !hasStickyContainers;
        state.containerSyncAdjust = canReuseContainerSync ? scrollAdjustPending : undefined;

        for (let i = 0; i < numContainers; i++) {
            if (syncOnlyChanged && !changedContainerIds?.has(i)) continue;
            const itemKey = peek$(ctx, `containerItemKey${i}`);

            // If it's pending removal, then it's not in view anymore
            if (pendingRemovalSet?.has(i)) {
                // Update cache when removing item
                if (itemKey !== undefined) {
                    containerItemKeys!.delete(itemKey);
                    changedContainerIds ??= new Set();
                    changedContainerIds.add(i);
                    state.containerItemGenerations[i] = (state.containerItemGenerations[i] ?? 0) + 1;
                }

                // Clear metadata when deallocating this physical container.
                state.containerItemMetadata.delete(i);

                // Clear sticky state if this was a sticky container
                if (state.stickyContainerPool.has(i)) {
                    set$(ctx, `containerSticky${i}`, false, deferred);
                    // Remove container from sticky pool
                    state.stickyContainerPool.delete(i);
                }

                set$(ctx, `containerItemKey${i}`, undefined, deferred);
                set$(ctx, `containerItemIndex${i}`, undefined, deferred);
                set$(ctx, `containerItemData${i}`, undefined, deferred);
                set$(ctx, `containerPosition${i}`, POSITION_OUT_OF_VIEW, deferred);
                set$(ctx, `containerColumn${i}`, -1, deferred);
                set$(ctx, `containerSpan${i}`, 1, deferred);
            } else {
                const itemIndex = indexByKey.get(itemKey);
                if (itemIndex !== undefined) {
                    didChangeIndex ||= peek$(ctx, `containerItemIndex${i}`) !== itemIndex;
                    didChangePositions =
                        syncMountedContainer(ctx, i, itemIndex, {
                            deferred,
                            layout,
                            scrollAdjustPending,
                            updateLayout: true,
                        }).didChangePosition || didChangePositions;
                }
            }
        }

        for (const [listener, value] of deferred) {
            listener(value);
        }

        if (changedContainerIds && (IsNewArchitecture || Platform.OS === "web")) {
            scheduleContainerLayout(ctx, changedContainerIds);
        } else if (Platform.OS === "web" && didChangeIndex) {
            // Retained rows changed order; wake the coordinator to sort DOM order without remeasuring.
            set$(ctx, "containerLayoutEpoch", (peek$(ctx, "containerLayoutEpoch") ?? 0) + 1);
        }

        if (Platform.OS === "web" && didChangePositions) {
            set$(ctx, "lastPositionUpdate", Date.now());
        }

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

        maybeEmitFirstVisibleItemChanged(
            state,
            firstVisibleScroll === undefined ? visibleRange.startNoBuffer : visibleRange.firstVisibleIndex,
        );

        if (!queuedInitialLayout && !state.didContainersLayout) {
            const isInitialLayoutReady = hasActiveInitialScroll(state)
                ? checkAllSizesKnown(state, state.startBuffered, state.endBuffered)
                : checkAllSizesKnown(state, state.startNoBuffer, state.endNoBuffer) ||
                  checkAllSizesKnown(state, state.startBuffered, state.endBuffered);
            if (isInitialLayoutReady) {
                setDidLayout(ctx);
                handleInitialScrollLayoutReady(ctx);
            }
        }

        if (viewabilityConfigCallbackPairs) {
            updateViewableItems(
                ctx,
                viewabilityConfigCallbackPairs,
                scrollLength,
                visibleRange.startNoBuffer ?? -1,
                visibleRange.endNoBuffer ?? -1,
                startBuffered ?? -1,
                endBuffered ?? -1,
                layout,
            );
        }

        notifySticky(activeStickyIndex);
    });
    return result;
}
