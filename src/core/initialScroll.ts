import { calculateOffsetForIndex } from "@/core/calculateOffsetForIndex";
import { calculateOffsetWithOffsetPosition } from "@/core/calculateOffsetWithOffsetPosition";
import { clampScrollOffset, getScrollRangeEnd } from "@/core/clampScrollOffset";
import { isEndOfContentTarget } from "@/core/endOfContentTarget";
import { clearInitialScrollAnchor, finishInitialScroll } from "@/core/finishInitialScroll";
import {
    FIXED_SIZE_SAMPLE_COUNT,
    materializeFixedLayoutStoreIndex,
    sampleFixedItemSizes,
} from "@/core/fixedLayoutMaterialization";
import { getStartOffsetAdjustment } from "@/core/getStartOffsetAdjustment";
import { getDataLength } from "@/core/IndexedData";
import type { ActiveLayoutStore } from "@/core/LayoutStoreRuntime";
import { syncLayoutStoreState } from "@/core/layoutStoreLifecycle";
import { getObservedScrollOffset } from "@/core/observedScroll";
import { scrollTo } from "@/core/scrollTo";
import { Platform } from "@/platform/Platform";
import { peek$, type StateContext } from "@/state/state";
import type { ScrollIndexWithOffset, ScrollIndexWithOffsetAndContentOffset } from "@/types.base";
import { clampScrollIndex } from "@/utils/clampScrollIndex";
import { getEffectiveDrawDistance } from "@/utils/getEffectiveDrawDistance";
import { getItemSizeAtIndex } from "@/utils/getItemSize";
import { resetInitialRenderState } from "@/utils/setInitialRenderState";

type InternalInitialScrollTarget = NonNullable<StateContext["state"]["initialScroll"]>;

export function dispatchInitialScroll(
    ctx: StateContext,
    params: {
        forceScroll: boolean;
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
    state.scheduledWork.cancel("initialScrollCompletion");
    clearInitialScrollAnchor(state);
    state.initialScroll = { kind: "index", ...state.initialScroll, ...target };

    if (options?.resetDidFinish) {
        resetInitialRenderState(ctx, { resetInitialScroll: true });
    }
}

export function resolveInitialScrollOffset(
    ctx: StateContext,
    initialScroll: ScrollIndexWithOffset & { kind?: "offset" | "index" | "end" },
) {
    if ((initialScroll.kind ?? ctx.state.initialScroll?.kind) === "offset") {
        return (initialScroll as ScrollIndexWithOffsetAndContentOffset).contentOffset ?? 0;
    }

    const { dataSource, getFixedItemSize } = ctx.state.props;
    const store = ctx.state.layoutStoreRuntime?.store;
    const length = store?.length ?? 0;
    const target = clampScrollIndex(initialScroll.kind === "end" ? length : (initialScroll.index ?? 0), length);
    if (getFixedItemSize && store && target >= 0) {
        // Allocation samples the leading rows when it runs first.
        const shouldSample = !dataSource && store.getMeasuredCount() === 0 && !peek$(ctx, "numContainers");
        const sampled = shouldSample ? Math.min(FIXED_SIZE_SAMPLE_COUNT, length) : 0;
        if (shouldSample) sampleFixedItemSizes(ctx);
        // The sample already asked for its rows, including a target among them.
        if ((target >= sampled && materializeFixedLayoutStoreIndex(ctx, target)) || shouldSample) {
            syncLayoutStoreState(ctx);
        }
        if (!dataSource) return materializeInitialScrollWindow(ctx, initialScroll, store, target, sampled);
    }
    return getInitialScrollTargetOffset(ctx, initialScroll);
}

// Resolve the rows the first render lays out around the destination: the viewport plus the largest
// render buffer, 1.5 draw distances, on either side. The span grows outward from the destination row
// until resolved geometry fills that window, so rows without size never stop it. Steps that add no
// size double, and each resolves its unmeasured rows in order. Rows the sample already asked stay
// unmeasured without being asked again. Each pass keeps the span, moves the window by the sizes it
// resolves before the target, and publishes the geometry once.
function materializeInitialScrollWindow(
    ctx: StateContext,
    initialScroll: ScrollIndexWithOffset & { kind?: "offset" | "index" | "end" },
    store: ActiveLayoutStore,
    target: number,
    sampled: number,
) {
    const { scrollLength } = ctx.state;
    const buffer = getEffectiveDrawDistance(ctx) * 1.5;
    const isEnd = initialScroll.kind === "end";
    const getEnd = (index: number) => store.getOffset(index) + store.getSize(index);
    let first = -1;
    let last = -1;
    for (;;) {
        const offset = getInitialScrollTargetOffset(ctx, initialScroll);
        const start = offset - getStartOffsetAdjustment(ctx) - buffer;
        const end = start + scrollLength + buffer * 2;
        let shift = 0;
        let didChange = false;
        const resolve = (from: number, to: number) => {
            for (
                let index = store.findFirstUnmeasuredIndex(Math.max(from, sampled));
                index !== undefined && index <= to;
                index = store.findFirstUnmeasuredIndex(index + 1)
            ) {
                const size = store.getSize(index);
                if (materializeFixedLayoutStoreIndex(ctx, index)) {
                    didChange = true;
                    if (isEnd || index < target) shift += store.getSize(index) - size;
                }
            }
        };
        if (first < 0) {
            first = last = isEnd
                ? target
                : (store.findIndexRangeAtOffsets(start + buffer, start + buffer)?.start ?? target);
            if (first !== target) resolve(first, first);
        }
        for (let step = 1; first > 0 && store.getOffset(first) >= start + shift; ) {
            const next = Math.max(0, first - step);
            resolve(next, first - 1);
            step = store.getOffset(first) > store.getOffset(next) ? 1 : step * 2;
            first = next;
        }
        for (let step = 1; last < store.length - 1 && getEnd(last) <= end + shift; ) {
            const next = Math.min(store.length - 1, last + step);
            resolve(last + 1, next);
            step = getEnd(next) > getEnd(last) ? 1 : step * 2;
            last = next;
        }
        if (!didChange) return offset;
        syncLayoutStoreState(ctx);
    }
}

function getInitialScrollTargetOffset(
    ctx: StateContext,
    initialScroll: ScrollIndexWithOffset & { kind?: "offset" | "index" | "end" },
) {
    if (initialScroll.kind === "end") return getScrollRangeEnd(ctx);
    const baseOffset = initialScroll.index !== undefined ? calculateOffsetForIndex(ctx, initialScroll.index) : 0;
    const target = {
        ...initialScroll,
        clampToContentContainerMinSize: isEndOfContentTarget(initialScroll, getDataLength(ctx.state)),
    };
    const resolvedOffset = calculateOffsetWithOffsetPosition(ctx, baseOffset, target);
    return clampScrollOffset(ctx, resolvedOffset, target);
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
    const activeOffset = scrollingTo ? (scrollingTo.targetOffset ?? scrollingTo.offset) : undefined;
    const didOffsetChange =
        initialScroll.contentOffset === undefined || Math.abs(initialScroll.contentOffset - resolvedOffset) > 1;
    if (
        !isOffset &&
        (!options?.forceScroll || Platform.OS !== "web") &&
        !didOffsetChange &&
        isInitialScrollInProgress &&
        Math.abs(activeOffset! - resolvedOffset) <= 1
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
