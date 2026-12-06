import { EDGE_POSITION_EPSILON } from "@/constants";
import { calculateOffsetForIndex } from "@/core/calculateOffsetForIndex";
import { calculateOffsetWithOffsetPosition } from "@/core/calculateOffsetWithOffsetPosition";
import { cancelScrollCompletionChecks } from "@/core/cancelImperativeScroll";
import { cancelScroll } from "@/core/cancelScroll";
import { clampScrollOffset } from "@/core/clampScrollOffset";
import { doScrollTo } from "@/core/doScrollTo";
import { finishScrollTo } from "@/core/finishScrollTo";
import {
    materializeFixedLayoutStoreRange,
    materializeFixedLayoutStoreRangeAtOffsets,
    materializeStartSeekPrefix,
} from "@/core/fixedLayoutMaterialization";
import { getCurrentTargetOffset, getMaintainedWebEndOffset } from "@/core/getCurrentTargetOffset";
import { getItemSpaceOffset } from "@/core/getStartOffsetAdjustment";
import { getDataLength } from "@/core/IndexedData";
import { initialScrollCompletion, initialScrollWatchdog } from "@/core/initialScrollSession";
import { getActiveLayoutStore, syncLayoutStoreState } from "@/core/layoutStoreLifecycle";
import { cancelNativeScrollToStart } from "@/core/nativeScrollToStart";
import { updateScroll } from "@/core/updateScroll";
import { Platform } from "@/platform/Platform";
import type { StateContext } from "@/state/state";
import { getDistanceFromStart } from "@/utils/edgeReachedGate";
import { getItemSizeAtIndex } from "@/utils/getItemSize";

type InternalScrollTarget = NonNullable<StateContext["state"]["scrollingTo"]>;

function syncInitialScrollNativeWatchdog(
    state: StateContext["state"],
    options: {
        isInitialScroll: boolean | undefined;
        requestedOffset: number;
        targetOffset: number;
    },
) {
    const { isInitialScroll, requestedOffset, targetOffset } = options;
    const existingWatchdog = initialScrollWatchdog.get(state);
    const shouldWatchInitialNativeScroll =
        !state.didFinishInitialScroll &&
        (isInitialScroll || !!existingWatchdog) &&
        initialScrollWatchdog.hasNonZeroTargetOffset(targetOffset);
    const shouldClearInitialNativeScrollWatchdog =
        !state.didFinishInitialScroll &&
        !!existingWatchdog &&
        initialScrollWatchdog.isAtZeroTargetOffset(requestedOffset);

    if (shouldWatchInitialNativeScroll) {
        state.hasScrolled = false;
        initialScrollWatchdog.set(state, {
            targetOffset,
        });
        return;
    }

    if (shouldClearInitialNativeScrollWatchdog) {
        initialScrollWatchdog.clear(state);
    }
}

export function findVisibleItemIndex(ctx: StateContext, viewportStart: number, viewportEnd: number) {
    const store = getActiveLayoutStore(ctx);
    const range = store?.findIndexRangeAtOffsets(viewportStart, viewportEnd);
    if (!range || !store) return undefined;
    for (let index = range.start; index <= range.end; index++) {
        const top = store.getOffset(index);
        if (top >= viewportEnd) break;
        const bottom = top + store.getSize(index) - ctx.scrollAxisGap;
        if (bottom > viewportStart && bottom > top) return index;
    }
    return undefined;
}

function getScrollTargetViewport(ctx: StateContext, targetOffset: number) {
    const itemOffset = getItemSpaceOffset(ctx, targetOffset);
    const start = Math.max(0, itemOffset);
    return { end: Math.max(start, itemOffset + ctx.state.scrollLength), itemOffset, start };
}

function pinScrollTargetRenderRange(ctx: StateContext, target: InternalScrollTarget, targetOffset: number) {
    const { state } = ctx;
    const { end, itemOffset, start } = getScrollTargetViewport(ctx, targetOffset);
    const didChangePrefix =
        !target.animated &&
        target.index === undefined &&
        target.clampToContentContainerMinSize &&
        getDistanceFromStart(ctx, target.offset) <= EDGE_POSITION_EPSILON &&
        materializeStartSeekPrefix(ctx, { itemOffset, targetOffset });
    const materialized = materializeFixedLayoutStoreRangeAtOffsets(ctx, start, end);
    if (didChangePrefix || materialized.didChange) {
        syncLayoutStoreState(ctx);
    }
    if (target !== state.scrollingTo) return;
    state.scrollTargetPinnedRange = materialized.range;
    if (materialized.range) state.scrollForNextCalculateItemsInView = undefined;
}

function refreshScrollTargetPin(ctx: StateContext, target: InternalScrollTarget) {
    const { state } = ctx;
    const pin = state.scrollTargetPinnedRange;
    if (!pin || target !== state.scrollingTo) return;

    const store = getActiveLayoutStore(ctx);
    if (!store) return;

    let preparedStart = pin.start;
    let preparedEnd = pin.end;
    let range = pin;
    while (target === state.scrollingTo) {
        const offset = getCurrentTargetOffset(ctx, target);
        if (target !== state.scrollingTo || (range === pin && offset === target.targetOffset)) return;
        const { end, start } = getScrollTargetViewport(ctx, offset);
        const nextRange = store.findIndexRangeAtOffsets(start, end);
        if (!nextRange) break;
        range = nextRange;
        if (range.start >= preparedStart && range.end <= preparedEnd) break;

        // Size only the newly exposed rows. A fixed predecessor can move the target again.
        const didChangeStart =
            range.start < preparedStart &&
            materializeFixedLayoutStoreRange(ctx, range.start, Math.min(range.end, preparedStart - 1));
        if (target !== state.scrollingTo) return;
        const didChangeEnd =
            range.end > preparedEnd &&
            materializeFixedLayoutStoreRange(ctx, Math.max(range.start, preparedEnd + 1), range.end);
        if (target !== state.scrollingTo) return;
        if (!didChangeStart && !didChangeEnd) break;

        syncLayoutStoreState(ctx);
        if (range.end < preparedStart || range.start > preparedEnd) {
            preparedStart = range.start;
            preparedEnd = range.end;
        } else {
            preparedStart = Math.min(preparedStart, range.start);
            preparedEnd = Math.max(preparedEnd, range.end);
        }
    }
    if (target === state.scrollingTo && (range.start < pin.start || range.end > pin.end)) {
        state.scrollTargetPinnedRange = range;
        return range;
    }
}

export function scrollTo(
    ctx: StateContext,
    params: InternalScrollTarget & { noScrollingTo?: boolean; forceScroll?: boolean },
) {
    const state = ctx.state;
    cancelNativeScrollToStart(ctx);
    const { noScrollingTo, forceScroll, ...scrollTarget } = params;
    const { animated, isInitialScroll, offset: scrollTargetOffset, precomputedWithViewOffset } = scrollTarget;
    const {
        props: { horizontal },
    } = state;

    // A new target owns completion, so callbacks from the previous target must stop first.
    cancelScrollCompletionChecks(state);

    const requestedOffset = precomputedWithViewOffset
        ? scrollTargetOffset
        : calculateOffsetWithOffsetPosition(ctx, scrollTargetOffset, scrollTarget);
    const shouldPreserveRawInitialOffsetRequest = !!isInitialScroll && state.initialScroll?.kind === "offset";
    const targetOffset =
        getMaintainedWebEndOffset(ctx, scrollTarget) ?? clampScrollOffset(ctx, requestedOffset, scrollTarget);
    let offset = shouldPreserveRawInitialOffsetRequest ? requestedOffset : targetOffset;

    // Disable scroll adjust while scrolling so that it doesn't do extra work affecting the target offset
    state.scrollHistory.length = 0;

    // noScrollingTo is used for the workaround in mvcp to fake it with scroll
    const target = noScrollingTo ? undefined : { ...scrollTarget, targetOffset };
    if (target) {
        state.pendingStartEdgeSeek = undefined;
        if (isInitialScroll) {
            initialScrollCompletion.resetFlags(state);
        }
        state.scrollingTo = target;
        if (!isInitialScroll) {
            // The replacement owns its offset samples, including the optimistic update for an instant scroll.
            state.pendingNativeMVCPAdjust = undefined;
            pinScrollTargetRenderRange(ctx, target, targetOffset);
            if (target !== state.scrollingTo) return;
        }
    }
    // Animated requests have not moved yet. Layout can check completion before
    // the first scroll event, so keep the target only on scrollingTo until then.
    // Initial and instant scrolls still need the optimistic offset for settling.
    if (!animated || isInitialScroll) {
        state.scrollPending = targetOffset;
    }

    // A non-zero initial target completes only after observing that target or exhausting native retries.
    syncInitialScrollNativeWatchdog(state, { isInitialScroll, requestedOffset: offset, targetOffset });

    if (!isInitialScroll && target) {
        // Web landing retries already compensate for deferred index adjustments.
        const followPreparedIndex =
            !!state.props.dataSource &&
            !state.maintainingScrollAtEnd &&
            target.index !== undefined &&
            target.landingRetries === undefined;
        if (Math.abs(state.scroll - targetOffset) > 1) {
            const refreshPin = followPreparedIndex
                ? { refreshScrollTargetPin: () => refreshScrollTargetPin(ctx, target) }
                : undefined;
            if (animated) {
                // Keep the current viewport selected, but force a pass so the pinned target
                // range mounts before native begins the animated scroll.
                if (state.scrollTargetPinnedRange) {
                    if (refreshPin) state.triggerCalculateItemsInView?.(refreshPin);
                    else state.triggerCalculateItemsInView?.();
                }
            } else {
                updateScroll(ctx, targetOffset, true, { markHasScrolled: false, ...refreshPin });
            }
        }
        if (target !== state.scrollingTo) return;
        if (followPreparedIndex) {
            offset = getCurrentTargetOffset(ctx, target);
            if (target !== state.scrollingTo) return;
            target.targetOffset = offset;
            if (!animated && offset !== targetOffset) {
                state.scrollPending = offset;
                state.scroll = offset;
            }
        }
    }

    if (forceScroll || !isInitialScroll || Platform.OS === "android") {
        if (
            scrollTarget.canSeekToStartEdge &&
            target === state.scrollingTo &&
            !ctx.scrollRequestTracker?.isWaitingToRun() &&
            state.refScroller.current &&
            Math.abs(getDistanceFromStart(ctx, offset)) <= EDGE_POSITION_EPSILON
        ) {
            state.pendingStartEdgeSeek = {};
        }
        doScrollTo(ctx, { animated, horizontal, isInitialScroll, offset });
    } else {
        state.scroll = targetOffset;
    }
}

export function reconcileActiveScrollTarget(ctx: StateContext) {
    const { state } = ctx;
    const target = state.scrollingTo;
    if (!target || target.isInitialScroll) return;
    const count = getDataLength(state);
    const index = target.isScrollToEnd
        ? count - 1
        : target.key === undefined
          ? target.index
          : state.indexByKey.get(target.key);
    if ((index === undefined && target.key !== undefined) || (index !== undefined && (index < 0 || index >= count))) {
        if (ctx.scrollRequestTracker?.isWaitingToRun()) finishScrollTo(ctx);
        else cancelScroll(ctx);
    } else if (index !== undefined && index !== target.index) {
        target.index = index;
        state.scheduledWork.microtask(() => {
            if (state.scrollingTo !== target) return;
            scrollTo(ctx, {
                ...target,
                itemSize: getItemSizeAtIndex(ctx, index),
                offset: calculateOffsetForIndex(ctx, index),
                precomputedWithViewOffset: false,
            });
        }, "scrollTargetRetarget");
        return true;
    }
}
