import { isEndOfContentTarget } from "@/core/endOfContentTarget";
import { clearInitialScrollAnchor, finishInitialScroll } from "@/core/finishInitialScroll";
import { getIssuedOffset } from "@/core/getCurrentTargetOffset";
import { getDataLength } from "@/core/IndexedData";
import { getObservedScrollOffset } from "@/core/observedScroll";
import { WorkKey } from "@/core/ScheduledWork";
import { scrollTo } from "@/core/scrollTo";
import { resolveInitialScrollOffset } from "@/core/scrollWindow";
import { Platform } from "@/platform/Platform";
import type { StateContext } from "@/state/state";
import { clampScrollIndex } from "@/utils/clampScrollIndex";
import { getItemSizeAtIndex } from "@/utils/getItemSize";
import { resetInitialRenderState } from "@/utils/setInitialRenderState";

export { resolveInitialScrollOffset };

type InternalInitialScrollTarget = NonNullable<StateContext["state"]["initialScroll"]>;

export function dispatchInitialScroll(
    ctx: StateContext,
    params: {
        forceScroll: boolean;
        measuredInitialEnd?: boolean;
        resolvedOffset: number;
        target: InternalInitialScrollTarget;
        waitForCompletionFrame?: boolean;
    },
) {
    const { forceScroll, resolvedOffset, target, waitForCompletionFrame } = params;
    const requestedIndex = target.index;
    const index = requestedIndex !== undefined ? clampScrollIndex(requestedIndex, getDataLength(ctx.state)) : undefined;
    const itemSize = getItemSizeAtIndex(ctx, index);

    scrollTo(ctx, {
        animated: false,
        clampToContentContainerMinSize:
            ctx.state.initialScroll?.kind === "offset" || isEndOfContentTarget(target, getDataLength(ctx.state)),
        forceScroll,
        index: index !== undefined && index >= 0 ? index : undefined,
        isInitialScroll: true,
        itemSize,
        kind: target.kind === "end" ? "end" : undefined,
        measuredInitialEnd: params.measuredInitialEnd,
        offset: resolvedOffset,
        precomputedWithViewOffset: true,
        viewOffset: target.viewOffset,
        viewPosition: target.viewPosition,
        viewPositionFallback: target.viewPositionFallback,
        waitForInitialScrollCompletionFrame: waitForCompletionFrame,
    });
}

export function setInitialScrollTarget(
    ctx: StateContext,
    target: InternalInitialScrollTarget,
    options?: {
        resetDidFinish?: boolean;
    },
) {
    const { state } = ctx;
    state.scheduledWork.cancel(WorkKey.initialScrollCompletion);
    clearInitialScrollAnchor(state);
    state.initialScroll = { kind: "index", ...state.initialScroll, ...target };

    if (options?.resetDidFinish) {
        resetInitialRenderState(ctx, { resetInitialScroll: true });
    }
}

export function advanceCurrentInitialScrollSession(ctx: StateContext, options?: { forceScroll?: boolean }) {
    const state = ctx.state;
    const { initialScroll, queuedInitialLayout, scrollingTo } = state;
    const isInitialScrollInProgress = !!scrollingTo?.isInitialScroll;
    const isOffset = initialScroll?.kind === "offset";
    if (
        !initialScroll ||
        state.hasEstimatedInitialLayout ||
        state.didFinishInitialScroll ||
        (scrollingTo && !isInitialScrollInProgress) ||
        (!isOffset && !queuedInitialLayout && !isInitialScrollInProgress)
    )
        return false;

    const resolvedOffset = resolveInitialScrollOffset(ctx, initialScroll);
    const didOffsetChange =
        initialScroll.contentOffset === undefined || Math.abs(initialScroll.contentOffset - resolvedOffset) > 1;
    if (
        !isOffset &&
        (!options?.forceScroll || !Platform.isWeb) &&
        !didOffsetChange &&
        scrollingTo?.isInitialScroll &&
        Math.abs(getIssuedOffset(scrollingTo) - resolvedOffset) <= 1
    )
        return false;
    if (
        options?.forceScroll &&
        (isOffset || isInitialScrollInProgress) &&
        Math.abs(state.scroll - resolvedOffset) <= 1 &&
        Math.abs(state.scrollPending - resolvedOffset) <= 1 &&
        Math.abs(getObservedScrollOffset(ctx) - resolvedOffset) <= 1
    ) {
        if (isOffset && !scrollingTo) {
            finishInitialScroll(ctx, {
                preserveTarget: getDataLength(state) === 0,
                recalculateItems: true,
                syncObservedOffset: true,
            });
        }
        return false;
    }

    if (!isOffset && didOffsetChange) {
        setInitialScrollTarget(ctx, { ...initialScroll, contentOffset: resolvedOffset });
    }
    const forceScroll =
        options?.forceScroll ??
        (!!queuedInitialLayout ||
            (isOffset ? !!state.lastLayout && state.scrollLength > 0 : isInitialScrollInProgress && didOffsetChange));
    dispatchInitialScroll(ctx, { forceScroll, resolvedOffset, target: initialScroll });
    return true;
}
