import { IsNative, IsNewArchitecture } from "@/constants-platform";
import { getViewPositionOffset } from "@/core/calculateOffsetWithOffsetPosition";
import { getContentInsetTop, getScrollRangeEnd } from "@/core/clampScrollOffset";
import { getDataItem, getDataLength, getLegacyData } from "@/core/IndexedData";
import { getLayoutOffset } from "@/core/layoutAccessors";
import { hasNativeScrollToStart } from "@/core/nativeScrollToStart";
import { getObservedScrollOffset } from "@/core/observedScroll";
import { shouldMaintainScrollAtEndOnDataChange } from "@/core/shouldMaintainScrollAtEndOnDataChange";
import { Platform } from "@/platform/Platform";
import { getContentInsetEnd } from "@/state/getContentInsetEnd";
import { getContentSize } from "@/state/getContentSize";
import { peek$, type StateContext } from "@/state/state";
import type { ScrollAdjustmentSource } from "@/types.internal";
import { getId } from "@/utils/getId";
import { getItemSize } from "@/utils/getItemSize";
import { requestAdjust } from "@/utils/requestAdjust";

// Web MVCP can keep a short-lived anchor lock while layout settles across consecutive frames.
const MVCP_ANCHOR_LOCK_TTL_MS = 300;
const MVCP_ANCHOR_LOCK_QUIET_PASSES_TO_RELEASE = 2;
const NATIVE_END_CLAMP_EPSILON = 1;

function resolveAnchorLock(
    state: StateContext["state"],
    enableMVCPAnchorLock: boolean,
    mvcpData: boolean,
    now: number,
) {
    // Reads the web MVCP anchor lock for this pass.
    // The lock bridges data changes and delayed layout updates so we keep the same anchor item,
    // but it must be cleared immediately if MVCP(data) is off, expired, or the anchor disappeared.
    if (!enableMVCPAnchorLock) {
        state.mvcpAnchorLock = undefined;
        return undefined;
    }

    const lock = state.mvcpAnchorLock;
    if (!lock) {
        return undefined;
    }

    const isExpired = now > lock.expiresAt;
    const isMissing = state.indexByKey.get(lock.id) === undefined;
    // Drop stale locks as soon as the anchor disappears, expires, or MVCP(data) is disabled.
    if (isExpired || isMissing || !mvcpData) {
        state.mvcpAnchorLock = undefined;
        return undefined;
    }
    return lock;
}

function updateAnchorLock(
    state: StateContext["state"],
    params: {
        anchorId: string | undefined;
        anchorPosition: number | undefined;
        dataChanged: boolean | undefined;
        now: number;
        positionDiff: number;
    },
) {
    // Updates the web MVCP anchor lock after computing the latest anchor position delta.
    // This keeps consecutive passes pinned to the same anchor while measurements settle,
    // then releases the lock after stable frames to return to normal behavior.
    if (Platform.OS === "web") {
        const { anchorId, anchorPosition, dataChanged, now, positionDiff } = params;
        const enableMVCPAnchorLock = !!dataChanged || !!state.mvcpAnchorLock;
        const mvcpData = state.props.maintainVisibleContentPosition.data;
        if (!enableMVCPAnchorLock || !mvcpData || state.scrollingTo || !anchorId || anchorPosition === undefined) {
            return;
        }

        const existingLock = state.mvcpAnchorLock;
        // Release the lock after a couple of stable passes once data updates have settled.
        const quietPasses =
            !dataChanged && Math.abs(positionDiff) <= MVCP_POSITION_EPSILON && existingLock?.id === anchorId
                ? existingLock.quietPasses + 1
                : 0;

        if (!dataChanged && quietPasses >= MVCP_ANCHOR_LOCK_QUIET_PASSES_TO_RELEASE) {
            state.mvcpAnchorLock = undefined;
            return;
        }

        state.mvcpAnchorLock = {
            expiresAt: now + MVCP_ANCHOR_LOCK_TTL_MS,
            id: anchorId,
            position: anchorPosition,
            quietPasses,
        };
    }
}

function shouldQueueNativeMVCPAdjust(
    dataChanged: boolean | undefined,
    state: StateContext["state"],
    positionDiff: number,
    prevTotalSize: number,
    prevScroll: number,
    scrollTarget: number | undefined,
) {
    if (
        !dataChanged ||
        Platform.OS === "web" ||
        !state.props.maintainVisibleContentPosition.data ||
        scrollTarget !== undefined ||
        positionDiff >= -MVCP_POSITION_EPSILON
    ) {
        return false;
    }

    const distanceFromEnd = prevTotalSize - prevScroll - state.scrollLength;
    return distanceFromEnd < Math.abs(positionDiff) - MVCP_POSITION_EPSILON;
}

function getPredictedNativeClamp(ctx: StateContext, unresolvedAmount: number, totalSize: number) {
    if (Math.abs(unresolvedAmount) <= MVCP_POSITION_EPSILON) {
        return 0;
    }

    const state = ctx.state;
    const maxScroll = getScrollRangeEnd(ctx, totalSize);
    const clampDelta = maxScroll - state.scroll;

    if (unresolvedAmount < 0) {
        return Math.max(unresolvedAmount, Math.min(0, clampDelta));
    }
    if (unresolvedAmount > 0) {
        return Math.min(unresolvedAmount, Math.max(0, clampDelta));
    }

    return 0;
}

function getProgressTowardAmount(targetDelta: number, nativeDelta: number) {
    return targetDelta < 0 ? -nativeDelta : nativeDelta;
}

function settlePendingNativeMVCPAdjust(ctx: StateContext, remainingAfterManual: number, nativeDelta: number) {
    const state = ctx.state;
    state.pendingNativeMVCPAdjust = undefined;

    const remaining = remainingAfterManual - nativeDelta;

    if (Math.abs(remaining) > MVCP_POSITION_EPSILON) {
        requestAdjust(ctx, remaining, "data");
    }
}

function maybeApplyPredictedNativeMVCPAdjust(ctx: StateContext) {
    const state = ctx.state;
    const pending = state.pendingNativeMVCPAdjust;
    if (!pending || Math.abs(pending.manualApplied) > MVCP_POSITION_EPSILON) {
        return;
    }

    const totalSize = getContentSize(ctx);
    const predictedNativeClamp = getPredictedNativeClamp(ctx, pending.amount, totalSize);
    if (Math.abs(predictedNativeClamp) <= MVCP_POSITION_EPSILON) {
        return;
    }

    const manualDesired = pending.amount - predictedNativeClamp;
    if (Math.abs(manualDesired) <= MVCP_POSITION_EPSILON) {
        return;
    }

    pending.manualApplied = manualDesired;
    requestAdjust(ctx, manualDesired, "data");
    pending.furthestProgressTowardAmount = 0;
}

export function resolvePendingNativeMVCPAdjust(ctx: StateContext, newScroll: number) {
    const state = ctx.state;
    const pending = state.pendingNativeMVCPAdjust;
    if (!pending) {
        return false;
    }

    const remainingAfterManual = pending.amount - pending.manualApplied;
    const nativeDelta = newScroll - (pending.startScroll + pending.manualApplied);
    const isWrongDirection =
        (remainingAfterManual < 0 && nativeDelta > MVCP_POSITION_EPSILON) ||
        (remainingAfterManual > 0 && nativeDelta < -MVCP_POSITION_EPSILON);
    const progressTowardAmount = getProgressTowardAmount(remainingAfterManual, nativeDelta);

    if (Math.abs(remainingAfterManual) <= MVCP_POSITION_EPSILON) {
        state.pendingNativeMVCPAdjust = undefined;
        return true;
    }

    if (isWrongDirection) {
        // If native scrolls away from the queued remainder instead of towards it, abandon the
        // handoff so later MVCP passes can resume normal recalculation instead of staying frozen.
        state.pendingNativeMVCPAdjust = undefined;
        return false;
    }

    if (progressTowardAmount + MVCP_POSITION_EPSILON >= Math.abs(remainingAfterManual)) {
        settlePendingNativeMVCPAdjust(ctx, remainingAfterManual, nativeDelta);
        return true;
    }

    const expectedNativeClampScroll = getScrollRangeEnd(ctx);
    const distanceToClamp = Math.abs(newScroll - expectedNativeClampScroll);
    const isAtExpectedNativeClamp = distanceToClamp <= NATIVE_END_CLAMP_EPSILON;

    if (isAtExpectedNativeClamp) {
        settlePendingNativeMVCPAdjust(ctx, remainingAfterManual, nativeDelta);
        return true;
    }

    if (
        state.pendingMaintainScrollAtEnd &&
        peek$(ctx, "isWithinMaintainScrollAtEndThreshold") &&
        progressTowardAmount > MVCP_POSITION_EPSILON
    ) {
        settlePendingNativeMVCPAdjust(ctx, remainingAfterManual, nativeDelta);
        return true;
    }

    if (progressTowardAmount > pending.furthestProgressTowardAmount + MVCP_POSITION_EPSILON) {
        pending.furthestProgressTowardAmount = progressTowardAmount;
        return false;
    }

    if (
        pending.furthestProgressTowardAmount > MVCP_POSITION_EPSILON &&
        progressTowardAmount < pending.furthestProgressTowardAmount - MVCP_POSITION_EPSILON
    ) {
        state.pendingNativeMVCPAdjust = undefined;
        return false;
    }

    return false;
}

export function prepareMVCP(
    ctx: StateContext,
    dataChanged?: boolean,
    adjustmentSource?: ScrollAdjustmentSource,
    prependedCount = 0,
    idsInView = ctx.state.idsInView,
):
    | ((materializeAnchorRange?: (readAdjustment: () => number, anchorIndex: number | undefined) => void) => void)
    | undefined {
    const state = ctx.state;
    const { props } = state;
    const {
        maintainVisibleContentPosition: {
            anchor,
            autoscrollToTopThreshold,
            data: mvcpData,
            size: mvcpScroll,
            shouldRestorePosition,
        },
    } = props;
    const isWeb = Platform.OS === "web";
    const prefersTrailingAnchor = props.alignItemsAtEnd && props.maintainScrollAtEnd;
    const anchorsRetainedPrepend = !isWeb && prefersTrailingAnchor && !state.scrollingTo && prependedCount > 0;
    const anchorCandidateIds = prefersTrailingAnchor && !anchorsRetainedPrepend ? [...idsInView].reverse() : idsInView;

    const now = Date.now();
    const enableMVCPAnchorLock = isWeb && (!!dataChanged || !!state.mvcpAnchorLock);
    const scrollingTo = state.scrollingTo;
    if (scrollingTo?.key !== undefined) {
        const nextIndex = state.indexByKey.get(scrollingTo.key);
        if (nextIndex !== undefined) scrollingTo.index = nextIndex;
    }
    // A deferred scrollToEnd has not become state.scrollingTo yet. On web, data MVCP would otherwise
    // preserve the old visible anchor with an instant ScrollAdjust before the intended end scroll can animate.
    if (isWeb && dataChanged && state.pendingScrollToEnd && scrollingTo === undefined) {
        state.mvcpAnchorLock = undefined;
        return undefined;
    }

    const anchorLock = isWeb ? resolveAnchorLock(state, enableMVCPAnchorLock, mvcpData, now) : undefined;

    let prevPosition: number | undefined;
    let targetId: string | undefined;
    const idsInViewWithPositions: { id: string; position: number }[] = [];
    const scrollTarget = scrollingTo?.index;
    const scrollingToViewPosition = scrollingTo?.viewPosition;
    const isEndAnchoredScrollTarget =
        scrollTarget !== undefined &&
        getDataLength(state) > 0 &&
        scrollTarget >= getDataLength(state) - 1 &&
        (scrollingToViewPosition ?? 0) > 0;

    if (dataChanged && state.visibleContentAnchor?.sizeOnly) {
        state.visibleContentAnchor = undefined;
    }
    const explicitAnchor = state.visibleContentAnchor;
    const shouldMVCP = !!explicitAnchor || (dataChanged ? mvcpData : mvcpScroll);
    const indexByKey = state.indexByKey;
    const prevScroll = state.scroll;
    const prevTotalSize = getContentSize(ctx);
    if (shouldMVCP) {
        // Once native MVCP is handing control back, keep feeding that same pending adjust until the
        // platform settles instead of starting a second MVCP cycle from partially updated scroll state.
        if (!isWeb && state.pendingNativeMVCPAdjust && scrollTarget === undefined) {
            maybeApplyPredictedNativeMVCPAdjust(ctx);
            return undefined;
        }

        if (explicitAnchor && scrollTarget === undefined) {
            targetId = explicitAnchor.key;
            prevPosition = state.scroll - explicitAnchor.offset;
        } else if (anchorLock && scrollTarget === undefined) {
            targetId = anchorLock.id;
            prevPosition = anchorLock.position;
        } else if (scrollTarget !== undefined) {
            if (!IsNewArchitecture && scrollingTo?.isInitialScroll) {
                // In old architecture, we don't want to do MVCP for the initial scroll
                // because it can cause inaccuracy
                return undefined;
            }
            // If we're currently scrolling to a target index, do MVCP for its position
            targetId = scrollingTo?.key ?? getId(state, scrollTarget);
        } else if (idsInView.length > 0 && state.didContainersLayout && !dataChanged) {
            // Do MVCP for the first item fully in view, or the last one when read from the bottom
            targetId = anchorCandidateIds.find((id) => indexByKey.get(id) !== undefined);
        }

        if (dataChanged && idsInView.length > 0 && state.didContainersLayout) {
            // Capture visible anchors for fallback in case the primary anchor disappears after data updates.
            for (const id of anchorCandidateIds) {
                const index = indexByKey.get(id);
                if (index !== undefined) {
                    const previousSourcePosition = state.dataSourceAnchorPositions?.get(id);
                    // Only the retained suffix has an old position to preserve during a prepend.
                    if (anchorsRetainedPrepend && (index < prependedCount || previousSourcePosition === undefined)) {
                        continue;
                    }
                    const position = previousSourcePosition ?? getLayoutOffset(ctx, index);
                    if (position !== undefined) {
                        idsInViewWithPositions.push({ id, position });
                    }
                }
            }
        }

        if (targetId !== undefined && prevPosition === undefined) {
            const targetIndex = indexByKey.get(targetId);
            if (targetIndex !== undefined) {
                prevPosition = state.dataSourceAnchorPositions?.get(targetId) ?? getLayoutOffset(ctx, targetIndex);
            }
        }

        // Return a function to do MVCP based on the prepared values
        return (materializeAnchorRange) => {
            // A keyed redispatch already accounts for the rebuilt target's position and alignment.
            if (scrollTarget !== undefined && state.scrollingTo !== scrollingTo) {
                return;
            }
            let positionDiff = 0;
            let anchorIdForLock = anchorLock?.id;
            let anchorPositionForLock: number | undefined;
            let skipTargetAnchor = false;
            const data = getLegacyData(state) ?? [];

            // Respect shouldRestorePosition for locked anchors when data changes invalidate the old target.
            const shouldValidateLockedAnchor =
                isWeb &&
                dataChanged &&
                mvcpData &&
                scrollTarget === undefined &&
                targetId !== undefined &&
                anchorLock?.id === targetId &&
                shouldRestorePosition !== undefined;
            if (shouldValidateLockedAnchor && targetId !== undefined) {
                const index = indexByKey.get(targetId);
                if (index !== undefined) {
                    const item = getDataItem(state, index);
                    skipTargetAnchor = item === undefined || !shouldRestorePosition(item, index, data);
                    if (skipTargetAnchor && anchorLock?.id === targetId) {
                        state.mvcpAnchorLock = undefined;
                    }
                }
            }

            // If data changed then we need to find the first item fully in view
            // which was exists in the new data
            const shouldUseFallbackVisibleAnchor =
                dataChanged &&
                mvcpData &&
                scrollTarget === undefined &&
                (() => {
                    if (targetId === undefined || skipTargetAnchor) {
                        return true;
                    }
                    const targetIndex = indexByKey.get(targetId);
                    return targetIndex === undefined || getLayoutOffset(ctx, targetIndex) === undefined;
                })();
            if (shouldUseFallbackVisibleAnchor) {
                for (let i = 0; i < idsInViewWithPositions.length; i++) {
                    const { id, position } = idsInViewWithPositions[i];
                    const index = indexByKey.get(id);
                    if (index !== undefined && shouldRestorePosition) {
                        const item = getDataItem(state, index);
                        if (item === undefined || !shouldRestorePosition(item, index, data)) {
                            continue;
                        }
                    }
                    const newPosition = getLayoutOffset(ctx, index);
                    if (newPosition !== undefined) {
                        positionDiff = newPosition - position;
                        anchorIdForLock = id;
                        anchorPositionForLock = newPosition;
                        break;
                    }
                }
            }

            // If we have a targetId, then we can use the previous position of that item
            if (!skipTargetAnchor && targetId !== undefined && prevPosition !== undefined) {
                const targetIndex = indexByKey.get(targetId);
                const newPosition = getLayoutOffset(ctx, targetIndex);

                if (newPosition !== undefined) {
                    if (scrollingTo?.key === targetId) scrollingTo.index = targetIndex;
                    const totalSize = getContentSize(ctx);
                    let diff = newPosition - prevPosition;

                    if (diff !== 0 && isEndAnchoredScrollTarget && state.scroll + state.scrollLength > totalSize) {
                        // If we're scrolling to the end of the list, then there's two potential issues we workaround:
                        // 1. List items above the scroll target may be in view so we don't want to take too much adjusting
                        // 2. Adjusting too much could cause the list to scroll back up
                        if (diff > 0) {
                            diff = Math.max(0, totalSize - state.scroll - state.scrollLength);
                        } else {
                            // Content shrank while the end target was already past the new max scroll. Native will clamp
                            // to this value during layout, so keep JS state in sync and skip an extra MVCP anchor move.
                            const maxScroll = getScrollRangeEnd(ctx, totalSize);
                            state.scroll = maxScroll;
                            state.scrollPending = maxScroll;
                            diff = 0;
                        }
                    }

                    positionDiff = diff;
                    anchorIdForLock = targetId;
                    anchorPositionForLock = newPosition;
                }
            }

            if (
                scrollingTo &&
                scrollingToViewPosition !== undefined &&
                (scrollingToViewPosition > 0 || scrollingTo.viewPositionFallback)
            ) {
                const targetIndex = scrollingTo.index!;
                // Position rebuilding can retarget an end request after targetId was captured.
                const newSize = getItemSize(
                    ctx,
                    getId(state, targetIndex),
                    targetIndex,
                    getDataItem(state, targetIndex),
                );
                const prevSize = scrollingTo.itemSize;
                if (prevSize !== undefined && newSize !== prevSize) {
                    if (scrollingTo.viewPositionFallback) {
                        const viewport = state.scrollLength - getContentInsetTop(ctx) - getContentInsetEnd(ctx);
                        const previousSpace = viewport - Math.max(0, prevSize - ctx.scrollAxisGap);
                        const nextSpace = viewport - Math.max(0, newSize - ctx.scrollAxisGap);
                        positionDiff +=
                            getViewPositionOffset(
                                nextSpace,
                                scrollingToViewPosition,
                                scrollingTo.viewPositionFallback,
                            ) -
                            getViewPositionOffset(
                                previousSpace,
                                scrollingToViewPosition,
                                scrollingTo.viewPositionFallback,
                            );
                    } else {
                        positionDiff += (newSize - prevSize) * scrollingToViewPosition;
                    }
                    scrollingTo.itemSize = newSize;
                }
            }

            if (materializeAnchorRange && anchorIdForLock !== undefined && anchorPositionForLock !== undefined) {
                const anchorIndex = indexByKey.get(anchorIdForLock);
                const positionBefore = anchorPositionForLock;
                materializeAnchorRange(
                    () => positionDiff + (getLayoutOffset(ctx, anchorIndex) ?? positionBefore) - positionBefore,
                    anchorIndex,
                );
                const position = getLayoutOffset(ctx, anchorIndex);
                if (position !== undefined) {
                    positionDiff += position - anchorPositionForLock;
                    anchorPositionForLock = position;
                }
            }

            updateAnchorLock(state, {
                anchorId: anchorIdForLock,
                anchorPosition: anchorPositionForLock,
                dataChanged,
                now,
                positionDiff,
            });

            // Instant end following owns the end, rather than the visible row anchor. An anchor adjustment
            // would leave the list short of the end, or wait on native for a clamp that may never arrive.
            const follow = state.props.maintainScrollAtEnd;
            const shouldMaintainEnd =
                follow &&
                !follow.animated &&
                (dataChanged
                    ? shouldMaintainScrollAtEndOnDataChange(state)
                    : adjustmentSource === "item-size"
                      ? follow.onItemLayout
                      : adjustmentSource === "layout" && follow.onLayout) &&
                state.didFinishInitialScroll &&
                !state.isDragging &&
                state.userScrollContentSize === undefined &&
                !state.visibleContentAnchor &&
                !state.scrollingTo &&
                !ctx.scrollRequestTracker?.isWaitingToRun() &&
                peek$(ctx, "isFollowingEnd");
            if (shouldMaintainEnd) {
                const endOffset = getScrollRangeEnd(ctx);
                if (state.scroll > endOffset) {
                    // The platform clamps shrinking content to its new end; keep JS there without a command.
                    state.scroll = endOffset;
                    state.scrollPending = endOffset;
                }
                positionDiff = endOffset - state.scroll;
            }

            if (Platform.OS === "android" && !dataChanged && scrollTarget === undefined) {
                positionDiff = getAdjustAfterShrinkClamp(ctx, positionDiff);
            }

            if (
                shouldQueueNativeMVCPAdjust(dataChanged, state, positionDiff, prevTotalSize, prevScroll, scrollTarget)
            ) {
                state.pendingNativeMVCPAdjust = {
                    amount: positionDiff,
                    furthestProgressTowardAmount: 0,
                    manualApplied: 0,
                    startScroll: prevScroll,
                };
                maybeApplyPredictedNativeMVCPAdjust(ctx);
                return;
            }

            if (Math.abs(positionDiff) > MVCP_POSITION_EPSILON) {
                // An animated seek tracks the measured target. Android would shift the
                // rows again until it lands. On iOS only apply a reachable adjustment.
                if (
                    IsNative &&
                    scrollingTo?.animated &&
                    adjustmentSource === "item-size" &&
                    (Platform.OS === "android" || state.scroll + positionDiff < -getContentInsetTop(ctx))
                ) {
                    return;
                }
                const shouldSkipAdjustForMaintainedEnd =
                    ((state.maintainingScrollAtEnd === "pending-animated" ||
                        state.maintainingScrollAtEnd === "animated") &&
                        peek$(ctx, "isWithinMaintainScrollAtEndThreshold")) ||
                    // Web following retains ownership between animation requests, even when
                    // streaming growth moves the end beyond the threshold before the next frame.
                    (isWeb &&
                        props.maintainScrollAtEnd?.animated &&
                        (state.pendingMaintainScrollAtEnd ||
                            (dataChanged
                                ? shouldMaintainScrollAtEndOnDataChange(state)
                                : adjustmentSource === "item-size" && props.maintainScrollAtEnd.onItemLayout)) &&
                        state.didFinishInitialScroll &&
                        !state.endFollowInterrupted &&
                        peek$(ctx, "isFollowingEnd") &&
                        (!state.scrollingTo || state.scrollingTo.isScrollToEnd) &&
                        !ctx.scrollRequestTracker?.isWaitingToRun());

                if (!shouldSkipAdjustForMaintainedEnd) {
                    const isDataAdjustment = dataChanged && mvcpData;
                    const autoscrollToStart =
                        isWeb &&
                        isDataAdjustment &&
                        autoscrollToTopThreshold !== undefined &&
                        !shouldMaintainEnd &&
                        !state.scrollingTo &&
                        !hasNativeScrollToStart(ctx) &&
                        state.refScroller.current?.isScrollInRange?.() !== false &&
                        getObservedScrollOffset(ctx, prevScroll) <= autoscrollToTopThreshold;

                    // End following and target alignment can also produce positive data corrections.
                    const isPrepend =
                        isWeb &&
                        isDataAdjustment &&
                        !shouldMaintainEnd &&
                        !scrollingTo &&
                        positionDiff > 0 &&
                        anchorIdForLock !== undefined &&
                        !previousIndexByKey.has(state.idCache[0]!) &&
                        indexByKey.get(anchorIdForLock)! > previousIndexByKey.get(anchorIdForLock)!;
                    requestAdjust(
                        ctx,
                        positionDiff,
                        isPrepend ? "prepend" : isDataAdjustment ? "data" : adjustmentSource,
                    );

                    if (autoscrollToStart) {
                        state.scheduledWork.frame(() => {
                            if (!state.scrollingTo && !state.pendingScrollToEnd && !hasNativeScrollToStart(ctx)) {
                                state.mvcpAnchorLock = undefined;
                                ctx.scrollTo!({ animated: true, offset: 0 });
                            }
                        }, "mvcpAutoscrollToStart");
                    }
                }
            }
        };
    }
}
