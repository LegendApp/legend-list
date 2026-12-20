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
import { getCurrentTargetOffset } from "@/core/getCurrentTargetOffset";
import { getStartOffsetAdjustment } from "@/core/getStartOffsetAdjustment";
import { getDataItem, getDataLength } from "@/core/IndexedData";
import { handleInitialScrollLayoutReady } from "@/core/initialScrollLifecycle";
import type { LayoutIndexRange } from "@/core/LayoutStore";
import {
    materializeLayoutStoreRange,
    rebuildLayoutStoreExact,
    syncActiveRowLayoutStoreSpans,
    syncLayoutStoreState,
    syncLayoutStoreStructure,
} from "@/core/layoutStoreLifecycle";
import { prepareMVCP } from "@/core/mvcp";
import { currentNativeWindow, getNativeMeasurement } from "@/core/nativeMeasurement";
import { getObservedScrollOffset } from "@/core/observedScroll";
import { prepareDataLayout } from "@/core/prepareDataLayout";
import { reconcileContainers } from "@/core/reconcileContainers";
import { WorkKey } from "@/core/ScheduledWork";
import { getScrollTargetViewport, reconcileActiveScrollTarget } from "@/core/scrollTo";
import { prepareEndScroll, resolveInitialScrollOffset } from "@/core/scrollWindow";
import { shouldMaintainScrollAtEndOnDataChange } from "@/core/shouldMaintainScrollAtEndOnDataChange";
import { findCurrentStickyIndex, haveStickyHeadersChanged, notifyStickyHeaderChange } from "@/core/stickyHeaders";
import { Viewport } from "@/core/Viewport";
import { hasViewabilityConsumers, updateViewableItems } from "@/core/viewability";
import { batchedUpdates } from "@/platform/batchedUpdates";
import { Platform } from "@/platform/Platform";
import { Signal } from "@/state/Signal";
import { peek$, type StateContext, set$ } from "@/state/state";
import type { InternalState, NativeRenderWindow, ScrollAdjustmentSource } from "@/types.internal";
import { checkAllSizesKnown } from "@/utils/checkAllSizesKnown";
import type { DrawDistanceMode } from "@/utils/getEffectiveDrawDistance";
import { getEffectiveDrawDistance } from "@/utils/getEffectiveDrawDistance";
import { getId } from "@/utils/getId";
import { getScrollVelocity } from "@/utils/getScrollVelocity";
import { hasActiveInitialScroll } from "@/utils/hasActiveInitialScroll";
import { isInMVCPActiveMode } from "@/utils/isInMVCPActiveMode";
import { setDidLayout } from "@/utils/setDidLayout";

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
    // Destination sizes can move the landing point. Keep the source header active until native moves.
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
        nativeWindow?: NativeRenderWindow;
        observeOnly?: boolean;
        nativeStartEdgeJump?: boolean;
        forceFullItemPositions?: boolean;
        refreshFixedSizes?: boolean;
        mvcpAdjustmentSource?: ScrollAdjustmentSource;
        initialLayout?: boolean;
        scrollVelocity?: number;
        estimateByType?: boolean;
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
        // Project the destination before issuing an instant iOS jump. Only the
        // visible rows need to commit while the source viewport is still pinned.
        const jumpSource =
            !Platform.isWeb && Platform.OS === "ios" && !state.scrollingTo?.animated
                ? state.scrollingTo?.sourceViewport
                : undefined;
        // Measure the leading buffer before an instant native end jump settles. A later
        // shrink can otherwise move the anchor after scroll delivery disconnects.
        const prepareEndBuffer = state.observeNativeWindow && state.scrollingTo?.isScrollToEnd;
        const drawDistance =
            (!prepareEndBuffer && (jumpSource?.awaitingCommit || jumpSource?.jump)) ||
            (!Platform.isWeb &&
                (state.scrollingTo?.deferJumpBuffer || state.scrollingTo?.approachOffset !== undefined)) ||
            preparingJump ||
            (macOS && state.scrollbarDragging)
                ? 0
                : getEffectiveDrawDistance(ctx, params.drawDistanceMode);
        const { didMeasureEstimatedLayout, forceFullItemPositions, initialLayout } = params;
        // Initial allocation already owns the seeded layout and its fixed prefix.
        if (!Platform.isWeb && params.dataChanged) state.lastFastFlingAt = undefined;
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

        const measurement =
            !didDataChange && params.mvcpAdjustmentSource === "item-size" ? getNativeMeasurement(state) : undefined;
        const nativeWindow =
            !Platform.isWeb &&
            state.readOffsetRef &&
            !didDataChange &&
            !suppressInitialScrollSideEffects &&
            !measurement
                ? currentNativeWindow(state, params.nativeWindow, drawDistance)
                : (params.nativeWindow ?? measurement);
        const speed = nativeWindow?.speed ?? params.scrollVelocity ?? getScrollVelocity(state);

        ////// Calculate scroll state
        const { initialScroll, queuedInitialLayout } = state;
        const scrollState = suppressInitialScrollSideEffects
            ? // Measurements can move the end before the evaluator records it; render the
              // window there so this pass does not mount rows the landing never shows.
              initialScroll?.kind === "end" && !didDataChange
                ? getScrollRangeEnd(ctx)
                : (bootstrapInitialScrollState?.scroll ?? state.scroll)
            : hasActiveInitialScroll(state) &&
                initialScroll &&
                (!queuedInitialLayout || state.scrollingTo?.isInitialScroll)
              ? // The list stays hidden until the initial scroll lands. Until then, render
                // its target: rows measured at a transient native offset would move it.
                resolveInitialScrollOffset(ctx, initialScroll)
              : state.scroll;

        const previousStickyIndex = peek$(ctx, "activeStickyIndex");
        const stickyHeadersChanged = haveStickyHeadersChanged(state);
        const { scrollingTo } = state;
        const stable =
            !didDataChange && !stickyHeadersChanged && !forceFullItemPositions && !suppressInitialScrollSideEffects;
        const viewport = new Viewport(
            ctx,
            nativeWindow?.offset ?? scrollState,
            drawDistance,
            speed,
            stable &&
                !hasActiveInitialScroll(state) &&
                !scrollingTo &&
                !state.pendingNativeMVCPAdjust &&
                !!peek$(ctx, "readyToRender"),
            nativeWindow,
        );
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
                      viewport.scroll,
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

        if (params.nativeStartEdgeJump && materializeStartSeekPrefix(ctx, viewport.bottom)) {
            state.scrollForNextCalculateItemsInView = undefined;
            syncLayoutStoreState(ctx);
            viewport.move(viewport.offset, viewport.contentSize());
        }
        if (viewport.projection && !params.observeOnly) scheduleRenderRangeProjectionSettle(ctx);

        if (
            stable &&
            !hasEstimatedInitialLayout &&
            viewport.fits(params.observeOnly) &&
            (!Platform.isWeb || !isInMVCPActiveMode(state)) &&
            (stickyHeaderIndicesArr[currentSticky()] ?? -1) === previousStickyIndex
        ) {
            publishVisibility(viewport.sample(layout, undefined, true), true);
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
        const estimateByType = !!params.estimateByType && !didDataChange && !hasActiveInitialScroll(state);
        const resolvesSizes = estimateByType || !!state.props.getFixedItemSize;
        // Estimates and fixed sizes resolved in this pass can move later rows. Hold one of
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
            resolvesSizes &&
            state.props.maintainVisibleContentPosition.size &&
            renderedRange.startBuffered !== null &&
            renderedRange.endBuffered !== null
        ) {
            layout.forEachLayout(renderedRange.startBuffered, renderedRange.endBuffered, (index, top, size) => {
                if (top < viewport.end && top + size > viewport.scroll) {
                    fixedSizeAnchorIds.push(state.idCache[index] ?? getId(state, index));
                }
            });
        }
        const checkFixedSizeMVCP =
            fixedSizeAnchorIds.length > 0 ? prepareMVCP(ctx, false, "item-size", 0, fixedSizeAnchorIds) : undefined;
        const versionBeforeMVCP = layout?.offsetVersion;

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
        const source = indexedData.source && resolvesSizes ? indexedData : undefined;
        const prepared: PreparedItems | undefined = source || estimateByType ? new Map() : undefined;
        const revision = source?.getRevision();
        const prepare = () => {
            const { didChange, range: fixed } = materializeFixedLayoutStoreRangeAtOffsets(
                ctx,
                viewport.top,
                viewport.bottom,
                prepared,
                estimateByType,
            );
            if (didChange) syncLayoutStoreState(ctx);
            return fixed && materializeLayoutStoreRange(ctx, fixed.start, fixed.end);
        };
        let range = prepare();
        syncLayoutStoreState(ctx);

        const settleViewport = () => {
            viewport.total = viewport.contentSize();
            // Resolve a collapsed fixed tail backwards once before following the clamp.
            if (state.props.getFixedItemSize && viewport.clamp(viewport.scroll) < viewport.scroll) {
                prepareEndScroll(ctx);
                viewport.total = viewport.contentSize();
            }
            for (;;) {
                let offset = viewport.offset;
                if (preparingTarget && preparingTarget === state.scrollingTo) {
                    offset =
                        state.scroll =
                        state.scrollPending =
                        preparingTarget.targetOffset =
                            getCurrentTargetOffset(ctx, preparingTarget);
                }
                if (!viewport.settle(offset)) break;
                range = prepare();
                viewport.total = viewport.contentSize();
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
        const scrollBeforeMVCP = measurement?.offset ?? state.scroll;
        const scrollAdjustPendingBeforeMVCP = peek$(ctx, Signal.scrollAdjustPending) ?? 0;
        const didRetargetScroll = didDataChange && reconcileActiveScrollTarget(ctx);
        const applyMVCP =
            checkMVCP ??
            (checkFixedSizeMVCP && layout?.offsetVersion !== versionBeforeMVCP ? checkFixedSizeMVCP : undefined);
        if (applyMVCP && !didRetargetScroll) {
            const prependedCount = state.props.getItemType ? (prepend?.count ?? 0) : 0;
            applyMVCP(
                !state.scrollingTo && (resolvesSizes || prependedCount > 0)
                    ? (readAdjustment, anchorIndex) => {
                          if (
                              prependedCount > 0 &&
                              anchorIndex === prependedCount &&
                              state.dataSourceChange?.anchors?.has(state.idCache[anchorIndex]) &&
                              materializePrependedPredecessor(ctx, anchorIndex - 1)
                          ) {
                              syncLayoutStoreState(ctx);
                          }
                          const saved = viewport.offset;
                          const project = () =>
                              viewport.move(scrollBeforeMVCP + readAdjustment(), viewport.contentSize());
                          project();
                          for (;;) {
                              const { top, bottom } = viewport;
                              prepare();
                              project();
                              if (reconcileLayoutStorePinnedIndices(ctx, currentSticky(), prepared)) project();
                              else if (viewport.top === top && viewport.bottom === bottom) break;
                          }
                          viewport.move(saved);
                      }
                    : undefined,
            );
        }
        const didMVCPAdjustScroll =
            !!applyMVCP &&
            ((measurement?.offset ?? state.scroll) !== scrollBeforeMVCP ||
                (peek$(ctx, Signal.scrollAdjustPending) ?? 0) !== scrollAdjustPendingBeforeMVCP);
        if (didMVCPAdjustScroll) viewport.move(measurement?.offset ?? state.scroll);
        let observedNativeScroll: number | undefined;
        if (!Platform.isWeb && !state.scrollingTo) {
            if (mvcpAdjustmentSource === "item-size" && state.refScroller.current?.getCurrentScrollOffset) {
                observedNativeScroll = getObservedScrollOffset(ctx);
            } else if (
                Platform.OS === "ios" &&
                !didDataChange &&
                (mvcpAdjustmentSource === "item-size" || didMVCPAdjustScroll) &&
                state.lastNativeScroll !== undefined &&
                Math.abs(state.lastNativeScroll - (measurement?.offset ?? state.scroll)) < scrollLength
            ) {
                // Fabric can mount shorter rows before applying the anchor correction.
                // Keep the overlapping native viewport covered without filling a distant jump.
                observedNativeScroll = state.lastNativeScroll;
            }
        }
        if (viewport.cover(observedNativeScroll, didMVCPAdjustScroll)) {
            range = prepare();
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
        while (range) {
            const target = state.scrollingTo;
            let destinationStickyIdx = -1;
            if (
                target &&
                !target.isInitialScroll &&
                (target.approachOffset !== undefined ||
                    target.index !== undefined ||
                    didDataChange ||
                    state.props.dataSource)
            ) {
                const { start, end, itemOffset } = getScrollTargetViewport(
                    ctx,
                    target,
                    getCurrentTargetOffset(ctx, target),
                );
                state.scrollTargetPinnedRange = layout?.findIndexRangeAtOffsets(start, end);
                if (
                    target.animated &&
                    stickyHeaderIndicesArr.length &&
                    (target.approachOffset !== undefined || state.props.getFixedItemSize)
                ) {
                    destinationStickyIdx = findCurrentStickyIndex(layout, stickyHeaderIndicesArr, itemOffset, sorted);
                    // Native jumps here before the first scroll event. The pinned header can
                    // start above this window, even when every visible row is already mounted.
                    if (target.approachOffset !== undefined && destinationStickyIdx >= 0) {
                        pinRows(stickyHeaderIndicesArr[destinationStickyIdx]);
                    }
                }
            }
            if (
                !reconcileLayoutStorePinnedIndices(
                    ctx,
                    currentStickyIdx,
                    prepared,
                    range,
                    destinationStickyIdx,
                    pinRows,
                )
            )
                break;
            range = prepare();
            settleViewport();
            pinned = alwaysRenderIndicesSet;
            currentStickyIdx = currentSticky();
        }
        if (!range && state.scrollTargetPinnedRange) {
            pinRows(state.scrollTargetPinnedRange.start, state.scrollTargetPinnedRange.end);
        }
        const origin = !Platform.isWeb ? scrollingTo?.sourceViewport?.origin : undefined;
        if (origin) {
            const top = viewport.itemOffset(origin.offset);
            const originRange = layout?.findIndexRangeAtOffsets(top, top + scrollLength);
            if (originRange) pinRows(originRange.start, originRange.end);
            origin.stickyIndex =
                stickyHeaderIndicesArr[findCurrentStickyIndex(layout, stickyHeaderIndicesArr, top, sorted)] ?? -1;
            if (origin.stickyIndex >= 0) pinRows(origin.stickyIndex);
        }
        if (nativeWindow && previousStickyIndex >= 0) pinRows(previousStickyIndex);
        const activeStickyIndex = nativeWindow ? previousStickyIndex : publishSticky(currentStickyIdx);
        // A source reset or structural edit from a listener schedules its own layout.
        if (state.pendingDataSourceChange) return;
        const firstVisibleIndex = viewport.sample(layout, range);
        reconcileContainers(ctx, {
            canDeferBuffer:
                !nativeWindow &&
                !params.drawDistanceMode &&
                (!didMVCPAdjustScroll || observedNativeScroll !== undefined),
            currentStickyIdx,
            dataLength,
            didDataChange,
            drawDistance,
            forceFullItemPositions,
            nativeStart: observedNativeScroll === undefined ? undefined : viewport.itemOffset(observedNativeScroll),
            pinned,
            // A position or sticky-header listener can edit the source during this pass.
            prepared: indexedData === state.indexedData && revision === source?.getRevision() ? prepared : undefined,
            prevNumContainers,
            protectedContainerKeys,
            // Initial end alignment has no velocity. After a pause use the last direction.
            reverse: hasActiveInitialScroll(state)
                ? initialScroll?.viewPosition === 1
                : speed < 0 || (speed === 0 && state.scrollBufferDirection === -1),
            scroll: viewport.scroll,
            scrollAdjustPending: viewport.pending,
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

        if (!nativeWindow) {
            publishVisibility(firstVisibleIndex, false);
            notifySticky(activeStickyIndex);
        }
    });
    return result;
}
