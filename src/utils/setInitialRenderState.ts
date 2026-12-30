import { resetAdaptiveRender, setAdaptiveRender } from "@/core/adaptiveRender";
import { WorkKey } from "@/core/ScheduledWork";
import { Platform } from "@/platform/Platform";
import { peek$, type StateContext, set$ } from "@/state/state";
import { INITIAL_DRAW_DISTANCE, scheduleFullDrawDistancePrewarm } from "@/utils/getEffectiveDrawDistance";
import { flushInitialMountAdjusts } from "@/utils/requestAdjust";

export function resetInitialRenderState(
    ctx: StateContext,
    {
        resetLayout,
        resetInitialScroll,
    }: {
        resetLayout?: boolean;
        resetInitialScroll?: boolean;
    },
) {
    const { state } = ctx;
    if (resetLayout) {
        state.didContainersLayout = false;
        state.queuedInitialLayout = false;
        state.scrollBufferDirection = undefined;
        state.scrollHistory.length = 0;
        state.scheduledWork.cancel(WorkKey.renderRangeProjection);
        ctx.pendingBufferFill = false;
        state.scheduledWork.cancel(WorkKey.fillBuffer);
        // A fresh dataset has not delivered either edge notification yet.
        state.edgeReachedGate = undefined;
        state.isStartReached = null;
        state.isEndReached = null;
        state.startReachedSnapshot = undefined;
        state.endReachedSnapshot = undefined;
    }
    if (resetInitialScroll) {
        state.didFinishInitialScroll = false;
    }

    if (!Platform.isWeb) state.lastFastFlingAt = undefined;
    state.prewarmAfterFirstPaint = false;
    state.didFullDrawDistancePrewarm = false;
    set$(ctx, "readyToRender", false);
    resetAdaptiveRender(ctx);
}

export function setInitialRenderState(
    ctx: StateContext,
    {
        didLayout,
        didInitialScroll,
    }: {
        didLayout?: boolean;
        didInitialScroll?: boolean;
    },
) {
    const { state } = ctx;
    const {
        loadStartTime,
        props: { onLoad, onReady },
    } = state;
    if (didLayout) {
        state.didContainersLayout = true;
    }
    if (didInitialScroll) {
        state.didFinishInitialScroll = true;
    }

    const isReadyToRender = Boolean(state.didContainersLayout && state.didFinishInitialScroll);
    if (isReadyToRender && !peek$(ctx, "readyToRender")) {
        // Land queued adjustments in the same commit that reveals the list, so it never shows the unadjusted offset.
        flushInitialMountAdjusts(state);
        set$(ctx, "readyToRender", true);
        setAdaptiveRender(ctx, "normal", "ready");

        if (state.props.drawDistance > INITIAL_DRAW_DISTANCE) {
            state.drawDistanceLimit = INITIAL_DRAW_DISTANCE;
            scheduleFullDrawDistancePrewarm(ctx);
        }

        if (!state.didLoad) {
            state.didLoad = true;
            if (onLoad) {
                onLoad({ elapsedTimeInMs: Date.now() - loadStartTime });
            }
        }
        onReady?.();
    }
}
