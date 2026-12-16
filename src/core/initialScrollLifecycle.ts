import {
    handleBootstrapInitialScrollDataChange,
    startBootstrapInitialScrollOnMount,
} from "@/core/bootstrapInitialScroll";
import { cancelImperativeScroll, syncScrollActive } from "@/core/cancelImperativeScroll";
import { checkFinishedScroll } from "@/core/checkFinishedScroll";
import { clearPreservedInitialScrollTarget, finishInitialScroll } from "@/core/finishInitialScroll";
import { getDataLength } from "@/core/IndexedData";
import { advanceCurrentInitialScrollSession, setInitialScrollTarget } from "@/core/initialScroll";
import { schedulePreservedEndAnchorCorrection } from "@/core/initialScrollAnchor";
import { prepareFreshLayoutStore } from "@/core/prepareDataLayout";
import { WorkKey } from "@/core/ScheduledWork";
import { type StateContext, set$ } from "@/state/state";
import { resetInitialRenderState, setInitialRenderState } from "@/utils/setInitialRenderState";

export function retargetActiveInitialScrollAtEnd(ctx: StateContext) {
    const state = ctx.state;
    const initialScroll = state.initialScroll;
    if (state.didFinishInitialScroll) {
        return schedulePreservedEndAnchorCorrection(ctx);
    }

    if (
        !initialScroll ||
        initialScroll.kind === "offset" ||
        initialScroll.viewPosition !== 1 ||
        getDataLength(state) === 0
    ) {
        return false;
    }

    return advanceCurrentInitialScrollSession(ctx, { forceScroll: true });
}

export function handleInitialScrollLayoutReady(ctx: StateContext) {
    if (!ctx.state.initialScroll) {
        return;
    }

    const runScroll = () => advanceCurrentInitialScrollSession(ctx, { forceScroll: true });

    // Perform a second pass on the next frame to settle with measured sizes.
    runScroll();
    if (ctx.state.initialScroll?.kind !== "offset") {
        ctx.state.scheduledWork.frame(runScroll, WorkKey.initialScrollLayout);
    }

    checkFinishedScroll(ctx, { onlyIfAligned: true });
}

export function initializeInitialScrollOnMount(
    ctx: StateContext,
    options: {
        alwaysDispatchInitialScroll?: boolean;
        hasFooterComponent: boolean;
        initialContentOffset: number | undefined;
    },
) {
    const target = ctx.state.initialScroll;
    const offset = options.initialContentOffset ?? 0;
    if (target && target.kind !== "offset") {
        const preserveForFooterLayout = target.kind === "end" && options.hasFooterComponent;
        if (target.contentOffset === undefined || !!target.preserveForFooterLayout !== preserveForFooterLayout) {
            setInitialScrollTarget(ctx, { contentOffset: offset, index: target.index, preserveForFooterLayout });
        }
        startBootstrapInitialScrollOnMount(ctx);
    } else if (!options.alwaysDispatchInitialScroll && !offset) {
        if (target) finishInitialScroll(ctx, { resolvedOffset: offset });
        else setInitialRenderState(ctx, { didInitialScroll: true });
    }
}

export function handleInitialScrollDataChange(
    ctx: StateContext,
    options: {
        dataLength: number;
        didDataChange: boolean;
        didStartFreshData?: boolean;
        initialScrollAtEnd: boolean;
        reusePositions?: boolean;
        latestInitialScroll: StateContext["state"]["initialScroll"];
        stylePaddingEnd: number;
        useBootstrapInitialScroll: boolean;
    },
) {
    const {
        dataLength,
        didDataChange,
        didStartFreshData,
        initialScrollAtEnd,
        latestInitialScroll,
        stylePaddingEnd,
        useBootstrapInitialScroll,
    } = options;
    const state = ctx.state;
    const replay = dataLength > 0 && (!state.hasHadNonEmptyData || !!didStartFreshData);

    if (didStartFreshData) {
        // The previous dataset's scroll must not block or finish the new bootstrap.
        cancelImperativeScroll(state);
        syncScrollActive(ctx);
        state.endFollowInterrupted = false;
        state.userScrollContentSize = undefined;
        state.visibleContentAnchor = undefined;
        state.pendingEndMeasurements = undefined;
        set$(ctx, "isFollowingEnd", false);
        state.maintainingScrollAtEnd = undefined;
        state.pendingMaintainScrollAtEnd = false;
    }

    if (replay) {
        // A new dataset owns a new target. Only retargeting the same dataset may keep its measurements and retries.
        state.hasHadNonEmptyData = true;
        state.scheduledWork.cancel(WorkKey.initialScrollFrame);
        state.scheduledWork.cancel(WorkKey.initialScrollLayout);
        clearPreservedInitialScrollTarget(state);
        state.initialScroll = latestInitialScroll;
        if (!state.props.dataSource) prepareFreshLayoutStore(ctx);
    }

    if (useBootstrapInitialScroll) {
        handleBootstrapInitialScrollDataChange(ctx, {
            dataLength,
            didDataChange,
            initialScrollAtEnd,
            replay,
            stylePaddingEnd,
        });
    } else if (replay && !didStartFreshData && state.initialScroll && state.queuedInitialLayout) {
        if (state.didFinishInitialScroll) {
            if (state.initialScroll.kind !== "offset") return;
            resetInitialRenderState(ctx, { resetInitialScroll: true });
        }
        advanceCurrentInitialScrollSession(ctx);
    }
}
