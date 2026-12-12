import { EDGE_POSITION_EPSILON } from "@/constants";
import { IsNative } from "@/constants-platform";
import { calculateOffsetForIndex } from "@/core/calculateOffsetForIndex";
import { calculateOffsetWithOffsetPosition } from "@/core/calculateOffsetWithOffsetPosition";
import { cancelScrollCompletionChecks } from "@/core/cancelImperativeScroll";
import { cancelScroll } from "@/core/cancelScroll";
import { clampScrollOffset } from "@/core/clampScrollOffset";
import { doScrollTo, getScrollStart, prepareScroll } from "@/core/doScrollTo";
import { finishScrollTo } from "@/core/finishScrollTo";
import {
    materializeFixedLayoutStoreRangeAtOffsets,
    materializeStartSeekPrefix,
} from "@/core/fixedLayoutMaterialization";
import { getCurrentTargetOffset, getMaintainedWebEndOffset } from "@/core/getCurrentTargetOffset";
import { getItemSpaceOffset } from "@/core/getStartOffsetAdjustment";
import { getDataLength } from "@/core/IndexedData";
import { initialScrollCompletion, initialScrollWatchdog } from "@/core/initialScrollSession";
import { getActiveLayoutStore, syncLayoutStoreState } from "@/core/layoutStoreLifecycle";
import { cancelNativeScrollToStart } from "@/core/nativeScrollToStart";
import { prepareEndScroll } from "@/core/scrollWindow";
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

export function getScrollTargetViewport(ctx: StateContext, target: InternalScrollTarget, targetOffset: number) {
    // Index geometry already reflects pending adjustments. Absolute offsets are native coordinates.
    const itemOffset = getItemSpaceOffset(ctx, targetOffset, target.index === undefined ? undefined : 0);
    const approach = IsNative ? (getScrollStart(ctx, targetOffset) ?? targetOffset) - targetOffset : 0;
    const start = Math.max(0, itemOffset + Math.min(0, approach));
    return { end: Math.max(start, itemOffset + ctx.state.scrollLength + Math.max(0, approach)), itemOffset, start };
}

function pinScrollTargetRenderRange(ctx: StateContext, target: InternalScrollTarget, targetOffset: number) {
    const { state } = ctx;
    const { end, itemOffset, start } = getScrollTargetViewport(ctx, target, targetOffset);
    const didChangePrefix =
        !target.animated &&
        target.index === undefined &&
        target.clampToContentContainerMinSize &&
        getDistanceFromStart(ctx, target.offset) <= EDGE_POSITION_EPSILON &&
        materializeStartSeekPrefix(ctx, { itemOffset, targetOffset });
    const materialized = materializeFixedLayoutStoreRangeAtOffsets(ctx, start, end);
    if (target.isScrollToEnd) {
        // A buffered predecessor can move the end even when the visible sizes match their estimates.
        prepareEndScroll(ctx, target);
    } else if (didChangePrefix || materialized.didChange) {
        syncLayoutStoreState(ctx);
    }
    if (target !== state.scrollingTo) return;
    state.scrollTargetPinnedRange = materialized.range;
    if (materialized.range) state.scrollForNextCalculateItemsInView = undefined;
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

    const requestedOffset =
        precomputedWithViewOffset || scrollTarget.isScrollToEnd
            ? scrollTargetOffset
            : calculateOffsetWithOffsetPosition(ctx, scrollTargetOffset, scrollTarget);
    const shouldPreserveRawInitialOffsetRequest = !!isInitialScroll && state.initialScroll?.kind === "offset";
    let targetOffset =
        precomputedWithViewOffset && !isInitialScroll
            ? requestedOffset
            : scrollTarget.isScrollToEnd
              ? getCurrentTargetOffset(ctx, scrollTarget)
              : (getMaintainedWebEndOffset(ctx, scrollTarget) ?? clampScrollOffset(ctx, requestedOffset, scrollTarget));

    // Disable scroll adjust while scrolling so that it doesn't do extra work affecting the target offset
    state.scrollHistory.length = 0;
    state.lastScrollDelta = 0;

    // noScrollingTo is used for the workaround in mvcp to fake it with scroll
    const target = noScrollingTo ? undefined : { ...scrollTarget, targetOffset };
    // Web landing retries already compensate for deferred index adjustments.
    const prepareIndex =
        target?.index !== undefined && target.landingRetries === undefined && !!state.props.getFixedItemSize;
    if (target) {
        state.pendingStartEdgeSeek = undefined;
        if (isInitialScroll) {
            initialScrollCompletion.resetFlags(state);
        }
        if (IsNative) target.sourceViewport = state.scrollingTo?.sourceViewport;
        state.scrollingTo = target;
        if (!isInitialScroll) {
            // The replacement owns its offset samples, including the optimistic update for an instant scroll.
            state.pendingNativeMVCPAdjust = undefined;
            const pinOffset =
                target.landingRetries !== undefined && target.index !== undefined
                    ? getCurrentTargetOffset(ctx, target)
                    : targetOffset;
            pinScrollTargetRenderRange(ctx, target, pinOffset);
            if (target !== state.scrollingTo) return;
            if (prepareIndex) {
                // Preparing the final row may have made a previously clamped index reachable.
                targetOffset = getCurrentTargetOffset(ctx, target);
                target.targetOffset = targetOffset;
                if (target !== state.scrollingTo) return;
            }
        }
    }
    if (target && !isInitialScroll) prepareScroll(ctx, target, dispatchScroll);
    else dispatchScroll(false);

    function dispatchScroll(prepared: boolean) {
        if (target) targetOffset = target.targetOffset;
        let offset = shouldPreserveRawInitialOffsetRequest ? requestedOffset : targetOffset;
        // Animated requests have not moved yet. Layout can check completion before
        // the first scroll event, so keep the target only on scrollingTo until then.
        // Initial and instant scrolls still need the optimistic offset for settling.
        if (!animated || isInitialScroll) {
            state.scrollPending = targetOffset;
        }

        // A non-zero initial target completes only after observing that target or exhausting native retries.
        syncInitialScrollNativeWatchdog(state, { isInitialScroll, requestedOffset: offset, targetOffset });

        if (!isInitialScroll && target && Math.abs(state.scroll - targetOffset) > 1) {
            if (animated) {
                // Keep the current viewport while preparing the destination.
                if (!prepared && state.scrollTargetPinnedRange) state.triggerCalculateItemsInView?.();
            } else {
                updateScroll(ctx, targetOffset, true, { markHasScrolled: false, preparingIndex: prepareIndex });
            }
            if (target !== state.scrollingTo) return;
            if (!prepared && animated && prepareIndex) {
                target.targetOffset = getCurrentTargetOffset(ctx, target);
                if (target !== state.scrollingTo) return;
            }
            offset = target.targetOffset;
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
        // The last frame still owns its native receipt and any final correction.
        if (IsNative && target.androidMotion?.from !== undefined) return true;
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
