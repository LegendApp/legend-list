import { devChecks } from "@/components/useDevChecks";
import { isEndOfContentTarget } from "@/core/endOfContentTarget";
import { finishInitialScroll } from "@/core/finishInitialScroll";
import { materializeFixedLayoutStoreRangeAtOffsets } from "@/core/fixedLayoutMaterialization";
import { getIssuedOffset } from "@/core/getCurrentTargetOffset";
import { getStartOffsetAdjustment } from "@/core/getStartOffsetAdjustment";
import { getDataLength } from "@/core/IndexedData";
import {
    advanceCurrentInitialScrollSession,
    dispatchInitialScroll,
    resolveInitialScrollOffset,
    setInitialScrollTarget,
} from "@/core/initialScroll";
import {
    retargetInitialScroll,
    schedulePreservedEndAnchorCorrection,
    updateInitialScrollAnchor,
} from "@/core/initialScrollAnchor";
import { syncLayoutStoreState } from "@/core/layoutStoreLifecycle";
import { getObservedScrollOffset } from "@/core/observedScroll";
import { WorkKey } from "@/core/ScheduledWork";
import { Platform } from "@/platform/Platform";
import { Signal } from "@/state/Signal";
import { peek$, type StateContext } from "@/state/state";
import type { BootstrapInitialScrollSession } from "@/types.internal";
import { checkAllSizesKnown } from "@/utils/checkAllSizesKnown";
import { getId } from "@/utils/getId";

const DEFAULT_BOOTSTRAP_REVEAL_MAX_FRAMES = 8;
const DEFAULT_BOOTSTRAP_REVEAL_MAX_PASSES = 24;
const BOOTSTRAP_REVEAL_ABORT_WARNING =
    "LegendList bootstrap initial scroll aborted after exceeding convergence bounds.";

// Inspect the target viewport separately from the mounted buffer: measurements
// can move the resolved target beyond the rows currently mounted.
function getBootstrapRevealVisibleIndices(ctx: StateContext, offset: number) {
    const viewportStart = offset - getStartOffsetAdjustment(ctx) + (peek$(ctx, Signal.scrollAdjustPending) ?? 0);
    const viewportEnd = viewportStart + ctx.state.scrollLength;
    const { didChange, range } = materializeFixedLayoutStoreRangeAtOffsets(ctx, viewportStart, viewportEnd);
    if (didChange) syncLayoutStoreState(ctx);
    const indices: number[] = [];
    if (range) {
        ctx.state.layout!.forEachLayout(range.start, range.end, (index, top, size) => {
            if (top < viewportEnd && top + size > viewportStart) indices.push(index);
        });
    }
    return indices;
}

function abortBootstrapRevealIfNeeded(ctx: StateContext, bootstrap: BootstrapInitialScrollSession) {
    if (
        bootstrap.mountFrameCount < DEFAULT_BOOTSTRAP_REVEAL_MAX_FRAMES &&
        bootstrap.passCount < DEFAULT_BOOTSTRAP_REVEAL_MAX_PASSES
    )
        return false;
    if (devChecks) console.warn(BOOTSTRAP_REVEAL_ABORT_WARNING);
    settleBootstrap(ctx, bootstrap.scroll, !!ctx.state.refScroller.current);
    return true;
}

function ensureBootstrapInitialScrollFrameTicker(ctx: StateContext) {
    const { state } = ctx;
    if (
        state.hasEstimatedInitialLayout ||
        !state.initialScroll?.bootstrap ||
        state.scheduledWork.has(WorkKey.initialScrollFrame)
    )
        return;
    state.scheduledWork.frame(() => {
        const bootstrap = state.initialScroll?.bootstrap;
        if (state.isUnmounted || !bootstrap) return;
        bootstrap.mountFrameCount++;
        if (abortBootstrapRevealIfNeeded(ctx, bootstrap)) return;
        if (bootstrap.needsReevaluation) {
            bootstrap.needsReevaluation = false;
            state.triggerCalculateItemsInView?.({ forceFullItemPositions: true });
        }
        ensureBootstrapInitialScrollFrameTicker(ctx);
    }, WorkKey.initialScrollFrame);
}

// A retarget keeps the original mount budget and seed, but starts a new convergence check.
function armBootstrap(ctx: StateContext, scroll: number, seedContentOffset?: number, onMount = false) {
    const initial = ctx.state.initialScroll!;
    const previous = initial.bootstrap;
    initial.bootstrap = {
        mountFrameCount: previous?.mountFrameCount ?? 0,
        needsReevaluation: !onMount,
        passCount: 0,
        scroll,
        seedContentOffset: seedContentOffset ?? previous?.seedContentOffset ?? scroll,
    };
    ensureBootstrapInitialScrollFrameTicker(ctx);
}

export function startBootstrapInitialScrollOnMount(ctx: StateContext) {
    const { state } = ctx;
    const target = state.initialScroll!;
    const offset = resolveInitialScrollOffset(ctx, target);
    const shouldFinishAtOrigin =
        offset === 0 &&
        target.kind !== "end" &&
        target.index === 0 &&
        (target.viewPosition ?? 0) === 0 &&
        Math.abs(target.viewOffset ?? 0) <= 1;
    const shouldFinishWithPreservedTarget = getDataLength(state) === 0 && target.index !== undefined;

    if (shouldFinishAtOrigin || shouldFinishWithPreservedTarget) {
        state.scheduledWork.cancel(WorkKey.initialScrollFrame);
        finishInitialScroll(ctx, {
            // Empty data retains its target for the first non-empty layout; origin targets are complete.
            preserveTarget: !shouldFinishAtOrigin,
            resolvedOffset: offset,
        });
    } else {
        armBootstrap(ctx, offset, Platform.isWeb ? 0 : offset, true);
    }
}

export function handleBootstrapInitialScrollDataChange(
    ctx: StateContext,
    options: {
        dataLength: number;
        didDataChange: boolean;
        initialScrollAtEnd: boolean;
        replay: boolean;
        stylePaddingEnd: number;
    },
) {
    const { state } = ctx;
    const { dataLength, didDataChange, initialScrollAtEnd, replay, stylePaddingEnd } = options;
    const initial = state.initialScroll;
    if (!initial) {
        updateInitialScrollAnchor(ctx, options);
        return;
    }
    if (initial.kind === "offset") return;
    const hadFinished = !!state.didFinishInitialScroll;
    const retarget = dataLength > 0 && (initialScrollAtEnd || initial.preserveForBottomPadding);
    if (!didDataChange && !replay && !retarget) return;
    const next = retarget
        ? retargetInitialScroll(initial, dataLength, peek$(ctx, "footerSize") || 0, stylePaddingEnd, initialScrollAtEnd)
        : initial;
    const changed = next.index !== initial.index || next.viewOffset !== initial.viewOffset;
    if (changed || initial.bootstrap || replay) {
        setInitialScrollTarget(ctx, next, { resetDidFinish: replay && hadFinished });
        armBootstrap(
            ctx,
            resolveInitialScrollOffset(ctx, next),
            replay && hadFinished && !initial.bootstrap ? getObservedScrollOffset(ctx, state.scrollPending) : undefined,
        );
    }
}

export function handleBootstrapInitialScrollFooterLayout(
    ctx: StateContext,
    options: {
        dataLength: number;
        footerSize: number;
        initialScrollAtEnd: boolean;
        stylePaddingEnd: number;
    },
) {
    const { state } = ctx;
    const target = state.initialScroll ?? state.initialScrollAnchor;
    if (!options.dataLength || (!options.initialScrollAtEnd && !isEndOfContentTarget(target, options.dataLength)))
        return;
    const initial = state.initialScroll;
    if (!initial) {
        updateInitialScrollAnchor(ctx, options);
    } else if (
        initial.kind !== "offset" &&
        (initial.bootstrap || initial.preserveForFooterLayout || state.scrollingTo?.isInitialScroll)
    ) {
        const next = retargetInitialScroll(
            initial,
            options.dataLength,
            options.footerSize,
            options.stylePaddingEnd,
            options.initialScrollAtEnd,
        );
        if (!initial.bootstrap && state.scrollingTo?.isInitialScroll) {
            setInitialScrollTarget(ctx, next);
            advanceCurrentInitialScrollSession(ctx, { forceScroll: true });
        } else if (next.index !== initial.index || next.viewOffset !== initial.viewOffset) {
            setInitialScrollTarget(ctx, next);
            armBootstrap(ctx, resolveInitialScrollOffset(ctx, next));
        } else {
            initial.preserveForFooterLayout = undefined;
        }
    }
}

export function handleBootstrapInitialScrollLayoutChange(ctx: StateContext) {
    const { state } = ctx;
    const initial = state.initialScroll;
    if (!initial) {
        schedulePreservedEndAnchorCorrection(ctx);
    } else if (
        initial.kind !== "offset" &&
        getDataLength(state) > 0 &&
        (initial.bootstrap || initial.viewPosition === 1)
    ) {
        const offset = resolveInitialScrollOffset(ctx, initial);
        if (initial.bootstrap) {
            armBootstrap(ctx, offset);
        } else if (state.scrollingTo?.isInitialScroll && Math.abs(offset - getIssuedOffset(state.scrollingTo)) > 1) {
            initial.contentOffset = offset;
            dispatchInitialScroll(ctx, { forceScroll: true, resolvedOffset: offset, target: initial });
        }
    }
}

export function evaluateBootstrapInitialScroll(ctx: StateContext) {
    const state = ctx.state;
    const initialScroll = state.initialScroll;
    const bootstrap = initialScroll?.bootstrap;
    if (state.isUnmounted || !bootstrap || state.scrollingTo?.isInitialScroll) return;
    bootstrap.passCount++;
    if (abortBootstrapRevealIfNeeded(ctx, bootstrap)) return;

    const resolvedOffset = resolveInitialScrollOffset(ctx, initialScroll);
    const buffered = checkAllSizesKnown(state, state.startBuffered, state.endBuffered);
    const previous = bootstrap.visibleIndices;
    const visible = getBootstrapRevealVisibleIndices(ctx, resolvedOffset);
    bootstrap.visibleIndices = visible;

    if (Math.abs(bootstrap.scroll - resolvedOffset) > 1) {
        bootstrap.scroll = resolvedOffset;
    } else {
        if (
            !buffered ||
            !visible.length ||
            !visible.every((index) => state.sizesKnown.has(state.idCache[index] ?? getId(state, index)))
        )
            return;
        // Reveal only after two passes agree on exactly which rows are visible.
        if (previous?.length === visible.length && visible.every((index, i) => previous[i] === index)) {
            // Android can drop the mount contentOffset while content is materializing.
            const landed =
                !Platform.isWeb &&
                Platform.OS !== "android" &&
                Math.abs(bootstrap.seedContentOffset - resolvedOffset) <= 1 &&
                Math.abs(getObservedScrollOffset(ctx, state.scrollPending) - resolvedOffset) <= 1;
            settleBootstrap(ctx, resolvedOffset, !landed);
            return;
        }
    }
    bootstrap.needsReevaluation = true;
    ensureBootstrapInitialScrollFrameTicker(ctx);
}

function settleBootstrap(ctx: StateContext, resolvedOffset: number, dispatch: boolean) {
    const { state } = ctx;
    const target = state.initialScroll!;
    state.scheduledWork.cancel(WorkKey.initialScrollFrame);
    target.bootstrap = undefined;
    if (dispatch) {
        dispatchInitialScroll(ctx, {
            forceScroll: true,
            resolvedOffset,
            target,
            waitForCompletionFrame: Platform.isWeb,
        });
    } else {
        finishInitialScroll(ctx, {
            preserveTarget: getDataLength(state) > 0 && target.viewPosition === 1,
            recalculateItems: true,
            resolvedOffset,
        });
    }
}
