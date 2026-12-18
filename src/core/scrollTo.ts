import { EDGE_POSITION_EPSILON } from "@/constants";
import { calculateOffsetForIndex } from "@/core/calculateOffsetForIndex";
import { calculateOffsetWithOffsetPosition } from "@/core/calculateOffsetWithOffsetPosition";
import { replaceScrollTarget } from "@/core/cancelImperativeScroll";
import { cancelScroll } from "@/core/cancelScroll";
import { doScrollTo, getScrollStart, prepareScroll } from "@/core/doScrollTo";
import { finishScrollTo } from "@/core/finishScrollTo";
import {
    materializeFixedLayoutStoreRangeAtOffsets,
    materializeStartSeekPrefix,
} from "@/core/fixedLayoutMaterialization";
import { getCurrentTargetOffset } from "@/core/getCurrentTargetOffset";
import { getItemSpaceOffset } from "@/core/getStartOffsetAdjustment";
import { getDataLength } from "@/core/IndexedData";
import { syncLayoutStoreState } from "@/core/layoutStoreLifecycle";
import { cancelNativeScrollToStart } from "@/core/nativeScrollToStart";
import { WorkKey } from "@/core/ScheduledWork";
import { prepareEndScroll } from "@/core/scrollWindow";
import { updateScroll } from "@/core/updateScroll";
import { Platform } from "@/platform/Platform";
import type { StateContext } from "@/state/state";
import { getDistanceFromStart } from "@/utils/edgeReachedGate";
import { resumeJumpBuffer } from "@/utils/getEffectiveDrawDistance";
import { getItemSizeAtIndex } from "@/utils/getItemSize";

type InternalScrollTarget = NonNullable<StateContext["state"]["scrollingTo"]>;

export function findVisibleItemIndex(ctx: StateContext, viewportStart: number, viewportEnd: number) {
    const store = ctx.state.layout;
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
    const itemOffset = getItemSpaceOffset(
        ctx,
        target.approachOffset ?? targetOffset,
        target.index === undefined ? undefined : 0,
    );
    const start = Math.max(0, itemOffset);
    // Range lookup includes the bottom edge. Avoid mounting a whole extra
    // row when the approach viewport ends exactly on a row boundary.
    const bottom = itemOffset + ctx.state.scrollLength;
    const end = target.approachOffset === undefined ? bottom : bottom - 0.001;
    return { end: Math.max(start, end), itemOffset, start };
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
    if (Platform.isWeb) cancelNativeScrollToStart(ctx);
    const { noScrollingTo, forceScroll, ...scrollTarget } = params;
    const { animated, isInitialScroll, offset: rawOffset, precomputedWithViewOffset } = scrollTarget;
    const { horizontal } = state.props;

    const requestedOffset =
        precomputedWithViewOffset || scrollTarget.isScrollToEnd
            ? rawOffset
            : calculateOffsetWithOffsetPosition(ctx, rawOffset, scrollTarget);
    const shouldPreserveRawInitialOffsetRequest = !!isInitialScroll && state.initialScroll?.kind === "offset";
    const destination = getCurrentTargetOffset(ctx, scrollTarget, requestedOffset);

    // Disable scroll adjust while scrolling so that it doesn't do extra work affecting the target offset
    state.scrollHistory.length = 0;

    // A raw MVCP correction keeps the current owner.
    const target = noScrollingTo ? undefined : Object.assign(scrollTarget, { targetOffset: destination });
    replaceScrollTarget(state, noScrollingTo ? state.scrollingTo : target);
    // Web landing retries already compensate for deferred index adjustments.
    const prepareIndex =
        target?.index !== undefined && target.landingRetries === undefined && !!state.props.getFixedItemSize;
    if (target) {
        state.pendingStartEdgeSeek = undefined;
        if (isInitialScroll && state.initialScroll?.completion)
            state.initialScroll.completion.nativeDispatch = undefined;
        if (!isInitialScroll) {
            // The replacement owns its offset samples, including the optimistic update for an instant scroll.
            state.pendingNativeMVCPAdjust = undefined;
            const pinOffset =
                target.landingRetries !== undefined && target.index !== undefined
                    ? getCurrentTargetOffset(ctx, target)
                    : destination;
            pinScrollTargetRenderRange(ctx, target, pinOffset);
            if (target !== state.scrollingTo) return;
            if (prepareIndex) {
                // Preparing the final row may have made a previously clamped index reachable.
                target.targetOffset = getCurrentTargetOffset(ctx, target);
                if (target !== state.scrollingTo) return;
            }
            if (!Platform.isWeb && animated) target.approachOffset = getScrollStart(ctx, target.targetOffset);
        }
    }
    if (target && !isInitialScroll) prepareScroll(ctx, target, dispatchScroll);
    else dispatchScroll(false);

    function dispatchScroll(prepared: boolean) {
        const targetOffset = target?.targetOffset ?? destination;
        let offset = shouldPreserveRawInitialOffsetRequest ? requestedOffset : targetOffset;
        // Animated requests have not moved yet. Layout can check completion before
        // the first scroll event, so keep the target only on scrollingTo until then.
        // Initial and instant scrolls still need the optimistic offset for settling.
        if (!animated || isInitialScroll) {
            state.scrollPending = targetOffset;
        }

        // A non-zero initial target completes only after observing that target or exhausting native retries.
        const initial = state.initialScroll;
        if (!state.didFinishInitialScroll && (isInitialScroll || initial?.completion?.pendingOffset !== undefined)) {
            if (targetOffset > 1) {
                state.hasScrolled = false;
                if (initial) {
                    initial.completion ??= {};
                    initial.completion.pendingOffset = targetOffset;
                }
            } else if (offset <= 1 && initial?.completion) {
                initial.completion.pendingOffset = undefined;
            }
        }

        if (!isInitialScroll && target && Math.abs(state.scroll - targetOffset) > 1) {
            if (animated) {
                // Keep the current viewport while preparing the destination.
                if (resumeJumpBuffer(state) || (!prepared && state.scrollTargetPinnedRange))
                    state.triggerCalculateItemsInView?.();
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
                !state.scrollRequest?.waiting &&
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
        if (state.scrollRequest?.waiting) finishScrollTo(ctx);
        else cancelScroll(ctx);
    } else if (index !== undefined && index !== target.index) {
        target.index = index;
        // The last frame still owns its native receipt and any final correction.
        if (!Platform.isWeb && target.androidMotion?.from !== undefined) return true;
        state.scheduledWork.microtask(() => {
            if (state.scrollingTo !== target) return;
            scrollTo(ctx, {
                ...target,
                itemSize: getItemSizeAtIndex(ctx, index),
                offset: calculateOffsetForIndex(ctx, index),
                precomputedWithViewOffset: false,
            });
        }, WorkKey.scrollTargetRetarget);
        return true;
    }
}
