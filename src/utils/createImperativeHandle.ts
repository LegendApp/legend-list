import { EDGE_POSITION_EPSILON, USER_MOMENTUM_WAIT_TIMEOUT_MS } from "@/constants";
import { calculateOffsetForIndex } from "@/core/calculateOffsetForIndex";
import { cancelScroll } from "@/core/cancelScroll";
import { getContentInsetTop } from "@/core/clampScrollOffset";
import { invalidateFixedItemSizes } from "@/core/containerItemMetadata";
import { doMaintainScrollAtEnd } from "@/core/doMaintainScrollAtEnd";
import { supersedeInitialScroll } from "@/core/finishInitialScroll";
import { armAppScrollRearm, interruptMaintainScrollAtEnd } from "@/core/finishMaintainScrollAtEnd";
import { getStartOffsetAdjustment } from "@/core/getStartOffsetAdjustment";
import { findIndexForKey, getDataLength } from "@/core/IndexedData";
import { retargetActiveInitialScrollAtEnd } from "@/core/initialScrollLifecycle";
import { clearItemSizeEstimates } from "@/core/itemSizeCache";
import { getLayoutOffset, getLayoutSize } from "@/core/layoutAccessors";
import { clearLayoutStoreKnownSizes, rebuildLayoutStoreExact, syncLayoutStoreState } from "@/core/layoutStoreLifecycle";
import { getObservedScrollOffset } from "@/core/observedScroll";
import { triggerMountedContainerLayouts } from "@/core/scheduleContainerLayout";
import { dispatchScrollRequest, type ScrollRequestRun, startScrollRequest } from "@/core/scrollRequestTracker";
import { findVisibleItemIndex, scrollTo } from "@/core/scrollTo";
import { scrollToEnd } from "@/core/scrollToEnd";
import { scrollToIndex } from "@/core/scrollToIndex";
import { setContentInsetOverride } from "@/core/updateContentMetrics";
import { updateItemSizes } from "@/core/updateItemSizes";
import { updateScroll } from "@/core/updateScroll";
import { recordViewabilityInteraction, updateViewableItems } from "@/core/viewability";
import { Platform } from "@/platform/Platform";
import { isScreenReaderEnabled } from "@/platform/screenReader";
import { getContentInsetEnd } from "@/state/getContentInsetEnd";
import { getContentSize } from "@/state/getContentSize";
import {
    type LegendListListenerType,
    type ListenerTypeValueMap,
    listen$,
    listenPosition$,
    peek$,
    type StateContext,
    set$,
} from "@/state/state";
import type { LegendListAverageItemSize, LegendListRef } from "@/types.base";
import type { LegendListInternalRef, ScrollRequest } from "@/types.internal";
import { isOutsideThresholdHysteresis } from "@/utils/checkThreshold";
import { getDistanceFromStart } from "@/utils/edgeReachedGate";
import { getId } from "@/utils/getId";
import { areKnownOrFixedItemSizesAvailable } from "@/utils/getItemSize";
import { getScrollVelocity } from "@/utils/getScrollVelocity";
import { findContainerId, isFunction } from "@/utils/helpers";

const DEFAULT_AVERAGE_ITEM_SIZE_TYPE = "default";

function getAverageItemSizes(state: StateContext["state"]): Record<string, LegendListAverageItemSize> {
    const averageItemSizes: Record<string, LegendListAverageItemSize> = {};

    for (const itemType in state.averageSizes) {
        const averageSize = state.averageSizes[itemType];
        if (averageSize) {
            averageItemSizes[itemType || DEFAULT_AVERAGE_ITEM_SIZE_TYPE] = {
                average: averageSize.avg,
                count: averageSize.num,
            };
        }
    }

    return averageItemSizes;
}

export function createImperativeHandle(
    ctx: StateContext,
    scheduleImperativeScrollCommit?: () => void,
): LegendListInternalRef {
    const state = ctx.state;
    const IMPERATIVE_SCROLL_SETTLE_MAX_WAIT_MS = 800;
    const IMPERATIVE_SCROLL_SETTLE_STABLE_FRAMES = 2;

    const isSettlingAfterDataChange = () =>
        !!state.didDataChange ||
        !!state.didColumnsChange ||
        state.scheduledWork.has("mvcpRecalculate") ||
        state.ignoreScrollFromMVCP !== undefined;

    const findItemIndex = (item: unknown) => {
        const data = state.indexedData;
        const items = data.array;
        if (items && item !== undefined) return items.indexOf(item);
        const length = data.getLength();
        for (let index = 0; index < length; index++) {
            if (data.getItem(index) === item) return index;
        }
        return -1;
    };

    const isScrollToIndexReady = (targetIndex: number, allowEmpty = false) => {
        const props = state.props;
        const dataLength = getDataLength(state);
        const anchorIndex = props.anchoredEndSpace?.anchorIndex;

        if (targetIndex < 0) {
            return allowEmpty;
        }
        if (targetIndex >= dataLength) {
            return false;
        }
        if (anchorIndex === undefined || anchorIndex < 0 || anchorIndex >= dataLength || targetIndex < anchorIndex) {
            return true;
        }

        return areKnownOrFixedItemSizesAvailable(ctx, anchorIndex, dataLength - 1);
    };

    const runWhenReady = (request: ScrollRequest, run: ScrollRequestRun, isReady?: () => boolean) => {
        if (state.scrollRequest !== request) return;
        // Android's native animator can overwrite an instant scrollTo. Wait for
        // momentum alongside layout, including a queued begin on a same-turn replacement.
        const waitForFling =
            !Platform.isWeb &&
            request.stopAnimation &&
            state.androidContentSize !== undefined &&
            request.motionOrigin === undefined;
        if (!waitForFling && !isSettlingAfterDataChange() && (!isReady || isReady())) {
            dispatchScrollRequest(ctx, request, run);
            return;
        }

        const startedAt = Date.now();
        const queued = waitForFling && !state.isMomentumScrolling;
        let stableFrames = 0;

        const check = () => {
            if (state.scrollRequest !== request) {
                return;
            }

            stableFrames = isSettlingAfterDataChange() || (isReady && !isReady()) ? 0 : stableFrames + 1;

            const elapsed = Date.now() - startedAt;
            const moving =
                waitForFling && (state.isMomentumScrolling || (queued && elapsed < USER_MOMENTUM_WAIT_TIMEOUT_MS));
            if (
                (!moving && stableFrames >= IMPERATIVE_SCROLL_SETTLE_STABLE_FRAMES) ||
                elapsed >= IMPERATIVE_SCROLL_SETTLE_MAX_WAIT_MS
            ) {
                dispatchScrollRequest(ctx, request, run);
                return;
            }

            if (state.scrollRequest === request) state.scheduledWork.frame(check, "imperativeScrollReady");
        };

        if (state.scrollRequest === request) state.scheduledWork.frame(check, "imperativeScrollReady");
    };

    const runScrollWithPromise = (run: ScrollRequestRun, isReady?: () => boolean, toEnd = false) =>
        new Promise<void>((resolve) => {
            if (state.isUnmounted) return resolve();
            const request = startScrollRequest(ctx, resolve);
            if (request !== state.scrollRequest) return;

            if (toEnd) {
                // Only this request can consume the end after the next props commit.
                request.pendingEnd = () => {
                    request.pendingEnd = undefined;
                    runWhenReady(request, run, isReady);
                };
                state.endFollowInterrupted = false;
                if (state.props.maintainScrollAtEnd) set$(ctx, "isFollowingEnd", true);
                scheduleImperativeScrollCommit?.();
            }
            supersedeInitialScroll(ctx);
            if (!toEnd) runWhenReady(request, run, isReady);
            else if (!scheduleImperativeScrollCommit) request.pendingEnd?.();
        });

    const scrollIndexIntoView = (
        options: Parameters<LegendListRef["scrollIndexIntoView"]>[0] & { key?: string },
    ): boolean | "unreachable" => {
        const { index, itemOffset, itemLength, viewportMargin, ...rest } = options;
        if (index < 0 || index >= getDataLength(state)) return "unreachable";
        const hasRegion = itemOffset !== undefined || itemLength !== undefined;
        const observed = getObservedScrollOffset(ctx);
        const position = calculateOffsetForIndex(ctx, index) + getStartOffsetAdjustment(ctx) + (itemOffset ?? 0);
        const size = hasRegion ? (itemLength ?? 0) : (getLayoutSize(ctx, index) ?? 0) - ctx.scrollAxisGap;
        const insetTop = getContentInsetTop(ctx);
        const viewportLength = state.scrollLength - insetTop - getContentInsetEnd(ctx);
        const viewportStart = observed + insetTop + (viewportMargin?.start ?? 0);
        const viewportEnd = observed + insetTop + viewportLength - (viewportMargin?.end ?? 0);
        if (!hasRegion && position <= viewportStart && position + size >= viewportEnd) return false;
        const above = position < viewportStart;
        const below = position + size > viewportEnd;
        if (above || below) {
            const alignStart = above || size > viewportEnd - viewportStart;
            scrollToIndex(ctx, {
                ...rest,
                index,
                viewOffset: hasRegion
                    ? (alignStart ? (viewportMargin?.start ?? 0) : viewportLength - (viewportMargin?.end ?? 0) - size) -
                      (itemOffset ?? 0)
                    : alignStart
                      ? (viewportMargin?.start ?? 0)
                      : -(viewportMargin?.end ?? 0),
                viewPosition: hasRegion || alignStart ? 0 : 1,
                viewPositionFallback: "start",
            });
            return true;
        }
        return false;
    };

    const navigateToItem = (
        { item, ...props }: Parameters<LegendListRef["scrollToItem" | "scrollItemIntoView"]>[0],
        intoView: boolean,
    ) =>
        runScrollWithPromise(() => {
            const index = findItemIndex(item);
            if (index < 0) return "unreachable";
            // The scroller may dispatch a replacement before returning.
            const target = { ...props, index, key: state.props.keyExtractor ? getId(state, index) : undefined };
            if (intoView) return scrollIndexIntoView(target);
            scrollToIndex(ctx, target);
            return true;
        });

    const refScroller = state.refScroller;
    const clearCaches = (options?: Parameters<LegendListRef["clearCaches"]>[0]) => {
        const mode = options?.mode ?? "sizes";
        const retainedEstimate = mode === "sizes" ? state.layoutStoreRuntime?.store.getEstimatedSize() : undefined;

        if (
            mode === "sizes" &&
            state.didContainersLayout &&
            !peek$(ctx, "isFollowingEnd") &&
            !state.scrollingTo &&
            !state.scrollRequest?.waiting
        ) {
            const viewportStart = state.scroll - getStartOffsetAdjustment(ctx);
            const index = findVisibleItemIndex(ctx, viewportStart, viewportStart + state.scrollLength);
            const position = getLayoutOffset(ctx, index);
            if (index !== undefined && position !== undefined) {
                state.visibleContentAnchor = {
                    key: getId(state, index),
                    offset: state.scroll - position,
                    sizeOnly: true,
                };
            }
        }
        clearItemSizeEstimates(ctx);
        // Retain the last measured geometry as estimates until the rows remeasure.
        if (retainedEstimate !== undefined) {
            for (const [key, size] of state.sizesKnown) {
                state.sizes.set(key, size);
            }
        }
        state.sizesKnown.clear();
        invalidateFixedItemSizes(state);
        for (const key in state.averageSizes) {
            delete state.averageSizes[key];
        }
        clearLayoutStoreKnownSizes(ctx);
        state.scrollForNextCalculateItemsInView = undefined;

        state.pendingTotalSize = undefined;

        if (mode === "full") {
            state.visibleContentAnchor = undefined;
            state.sizes.clear();
            state.totalSize = 0;
            set$(ctx, "totalSize", 0);
            state.indexByKey.clear();
            state.idCache.length = 0;
        }

        if (retainedEstimate !== undefined || state.props.getFixedItemSize !== undefined) {
            const store = rebuildLayoutStoreExact(ctx);
            if (retainedEstimate !== undefined) store?.setEstimatedSize(retainedEstimate);
            syncLayoutStoreState(ctx);
        }

        triggerMountedContainerLayouts(ctx);
        state.triggerCalculateItemsInView?.({ doMVCP: mode === "sizes", forceFullItemPositions: true });
    };

    const reportContentInset = (inset: Parameters<LegendListInternalRef["reportContentInset"]>[0], follow = true) => {
        const didChange = setContentInsetOverride(ctx, inset);
        updateScroll(ctx, state.scroll, true, { markHasScrolled: false });
        if (didChange && follow) {
            const didRetargetInitial = retargetActiveInitialScrollAtEnd(ctx);
            if (!didRetargetInitial) doMaintainScrollAtEnd(ctx);
        }
    };

    return {
        anchorVisibleContent: ({ key, hold = true } = {}) => {
            if (
                !state.didFinishInitialScroll ||
                state.freshDataTransitionEpoch !== state.handledFreshDataTransitionEpoch
            )
                return undefined;
            const observed = getObservedScrollOffset(ctx);
            const viewportStart = observed - getStartOffsetAdjustment(ctx);
            const index =
                key === undefined
                    ? findVisibleItemIndex(ctx, viewportStart, viewportStart + state.scrollLength)
                    : findIndexForKey(state, key);
            const position = getLayoutOffset(ctx, index);
            if (index === undefined || position === undefined) return undefined;
            const id = getId(state, index);
            const offset = viewportStart - position;
            if (hold && !(peek$(ctx, "isFollowingEnd") && peek$(ctx, "isAtEnd"))) {
                updateScroll(ctx, observed, true, { markHasScrolled: false });
                interruptMaintainScrollAtEnd(ctx);
                state.visibleContentAnchor = { key: id, offset: state.scroll - position };
            }
            return { key: String(id), offset };
        },
        cancelScroll: () => {
            armAppScrollRearm(ctx);
            cancelScroll(ctx);
        },
        clearCaches,
        flashScrollIndicators: () => refScroller.current!.flashScrollIndicators(),
        getAnimatableRef: () => refScroller.current!.getNativeScrollRef?.() ?? refScroller.current!,
        getNativeScrollRef: () => refScroller.current!,
        getScrollableNode: () => refScroller.current!.getScrollableNode(),
        getScrollResponder: () => refScroller.current!.getScrollResponder(),
        getState: () => {
            const contentLength = getContentSize(ctx);
            return {
                activeStickyIndex: peek$(ctx, "activeStickyIndex"),
                contentLength,
                data: state.indexedData.array ?? [],
                dataKey: state.props.dataKey,
                distanceFromEnd: Math.max(0, contentLength - getObservedScrollOffset(ctx) - state.scrollLength),
                elementAtIndex: (index: number) => ctx.viewRefs.get(findContainerId(ctx, getId(state, index)))?.current,
                end: state.endNoBuffer as number,
                endBuffered: state.endBuffered,
                getAverageItemSizes: () => getAverageItemSizes(state),
                indexByKey: (key: string) => state.indexByKey.get(key),
                isAtEnd: peek$(ctx, "isAtEnd"),
                isAtStart: peek$(ctx, "isAtStart"),
                isEndReached: state.isEndReached!,
                isFollowingEnd: !!peek$(ctx, "isFollowingEnd"),
                isNearEnd: peek$(ctx, "isNearEnd"),
                isNearStart: peek$(ctx, "isNearStart"),
                isStartReached: state.isStartReached!,
                isWithinMaintainScrollAtEndThreshold: peek$(ctx, "isWithinMaintainScrollAtEndThreshold"),
                listen: <T extends LegendListListenerType>(
                    signalName: T,
                    cb: (value: ListenerTypeValueMap[T]) => void,
                ) => listen$(ctx, signalName, cb),
                listenToPosition: (key: string, cb: (value: number) => void) => listenPosition$(ctx, key, cb),
                positionAtIndex: (index: number) => getLayoutOffset(ctx, index)!,
                positionByKey: (key: string) => {
                    const index = state.indexByKey.get(key);
                    return getLayoutOffset(ctx, index);
                },
                scroll: state.scroll,
                scrollLength: state.scrollLength,
                scrollVelocity: getScrollVelocity(state),
                sizeAtIndex: (index: number) => state.sizesKnown.get(getId(state, index)),
                sizes: state.sizesKnown,
                start: state.startNoBuffer as number,
                startBuffered: state.startBuffered,
            };
        },
        recordInteraction: () => recordViewabilityInteraction(ctx),
        reportContentInset,
        reportContentInsetForScrollInternal: (inset) => reportContentInset(inset, false),
        reportViewabilityInsetEndInternal: (inset) => {
            const next = Number.isFinite(inset) ? Math.max(0, inset) : 0;
            if (next === (state.viewabilityInsetEnd ?? 0)) {
                return;
            }
            state.viewabilityInsetEnd = next;
            // The controller scrolls on the UI thread; retain ownership through trailing frames.
            if (isScreenReaderEnabled()) armAppScrollRearm(ctx);
            if (state.viewabilityConfigCallbackPairs && state.startNoBuffer != null && state.endNoBuffer != null) {
                // A keyboard can cover stationary content without a scroll event.
                // Refresh viewability only; occlusion must not initiate scrolling.
                updateViewableItems(
                    ctx,
                    state.viewabilityConfigCallbackPairs,
                    state.scrollLength,
                    state.startNoBuffer,
                    state.endNoBuffer,
                    state.startBuffered,
                    state.endBuffered,
                );
            }
        },
        scrollIndexIntoView: (options) => runScrollWithPromise(() => scrollIndexIntoView(options)),
        scrollItemIntoView: (options) => navigateToItem(options, true),
        scrollToEnd: (options) =>
            runScrollWithPromise(
                () => scrollToEnd(ctx, options) || "unreachable",
                () => isScrollToIndexReady(getDataLength(state) - 1, true),
                true,
            ),
        scrollToIndex: (params) =>
            runScrollWithPromise(
                () => {
                    if (getDataLength(state) === 0) return "unreachable";
                    scrollToIndex(ctx, params);
                    return true;
                },
                params.index >= 0 ? () => isScrollToIndexReady(params.index) : undefined,
            ),
        scrollToItem: (options) => navigateToItem(options, false),
        scrollToKey: ({ key, ...params }) => {
            // Readiness can span many frames. Reuse a lookup until the data or keys change.
            let scanned: typeof state.indexedData;
            let epoch: number;
            let version: typeof state.props.dataVersion;
            let length: number;
            let cachedIndex: number | undefined;
            const lookup = () => {
                const data = state.indexedData;
                const revision = state.props.dataSource?.getRevision() ?? state.props.dataVersion;
                if (
                    data !== scanned ||
                    epoch !== state.dataChangeEpoch ||
                    version !== revision ||
                    length !== data.getLength() ||
                    (cachedIndex === undefined && data.source && state.indexByKey.has(key))
                ) {
                    scanned = data;
                    epoch = state.dataChangeEpoch;
                    version = revision;
                    length = data.getLength();
                    cachedIndex = findIndexForKey(state, key);
                }
                return cachedIndex;
            };
            return runScrollWithPromise(
                () => {
                    const index = lookup();
                    if (index === undefined) return "unreachable";
                    scrollToIndex(ctx, { ...params, index, key: getId(state, index) });
                    return true;
                },
                () => {
                    const index = lookup();
                    return index !== undefined && isScrollToIndexReady(index);
                },
            );
        },
        scrollToOffset: (params) =>
            runScrollWithPromise(() => {
                const originDistance = getDistanceFromStart(ctx, getObservedScrollOffset(ctx));
                const threshold = state.props.onStartReachedThreshold! * state.scrollLength;
                scrollTo(ctx, {
                    ...params,
                    canSeekToStartEdge:
                        !params.animated &&
                        getDistanceFromStart(ctx, params.offset) <= EDGE_POSITION_EPSILON &&
                        originDistance > EDGE_POSITION_EPSILON &&
                        isOutsideThresholdHysteresis(originDistance, false, threshold),
                    clampToContentContainerMinSize: true,
                });
                return true;
            }),
        setItemSize: (itemKey, size) => {
            updateItemSizes(ctx, { itemKey, size });
        },
        setScrollProcessingEnabled: (enabled: boolean) => {
            state.scrollProcessingEnabled = enabled;
        },
        setVisibleContentAnchorOffset: (value: number | ((val: number) => number)) => {
            const val = isFunction(value) ? value(peek$(ctx, "scrollAdjustUserOffset") || 0) : value;
            set$(ctx, "scrollAdjustUserOffset", val);
        },
    };
}
