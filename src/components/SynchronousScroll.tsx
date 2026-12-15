import * as React from "react";

import { doMaintainScrollAtEnd } from "@/core/doMaintainScrollAtEnd";
import { interruptMaintainScrollAtEnd } from "@/core/finishMaintainScrollAtEnd";
import { WorkKey } from "@/core/ScheduledWork";
import { Platform } from "@/platform/Platform";
import type { StateContext } from "@/state/state";
import type { SynchronousScrollControllerProps } from "@/types.base";

// Outlast native preparation and delivery of the first (possibly coalesced) scroll event.
const PIN_TIMEOUT_MS = 500;

export function SynchronousScroll({
    Controller,
    ctx,
}: {
    Controller: React.ComponentType<SynchronousScrollControllerProps>;
    ctx: StateContext;
}) {
    const { state } = ctx;
    // The preceding input commit owns structural comparison. Only a committed
    // change advances the native controller, never a suspended render.
    const [generation, setGeneration] = React.useState(state.dataChangeEpoch);
    React.useLayoutEffect(() => {
        if (generation !== state.dataChangeEpoch) setGeneration(state.dataChangeEpoch);
    });
    const active = React.useRef<typeof Controller | undefined>(Controller);
    const onPrepare = React.useMemo(() => {
        const refresh = () => {
            state.scrollForNextCalculateItemsInView = undefined;
            state.triggerCalculateItemsInView?.();
        };
        const release = (refreshRows = true) => {
            state.scheduledWork.cancel(WorkKey.scrollPreparation);
            state.scrollPreparation = undefined;
            if (refreshRows) refresh();
        };
        const finish = (offset?: number) => {
            const current = state.scrollPreparation;
            if (!current?.holdEnd) return;
            current.holdEnd = false;
            if (offset !== undefined && offset < current.source - 1) interruptMaintainScrollAtEnd(ctx);
            else if (state.pendingMaintainScrollAtEnd) doMaintainScrollAtEnd(ctx);
        };
        return (offset: number | null, currentOffset?: number) => {
            if (active.current !== Controller || state.isUnmounted || state.dataChangeEpoch !== generation) return;
            const current = state.scrollPreparation;
            if (offset === null) {
                if (!current) return;
                finish(currentOffset);
                if (state.scrollPreparation !== current) return;
                if (currentOffset !== undefined) {
                    const direction = Math.sign(currentOffset - current.source);
                    if ((state.scroll - currentOffset) * direction < -1) {
                        current.landing = currentOffset;
                        return;
                    }
                }
                release();
                return;
            }
            const source = currentOffset ?? state.scroll;
            // A macOS scrollbar jump can leave the end without a drag event.
            const holdEnd = Platform.OS === "macos" && !!state.props.maintainScrollAtEnd && offset < source - 1;
            if (!holdEnd) finish();
            const preparation = { destination: offset, generation, holdEnd, release, source };
            state.scrollPreparation = preparation;
            state.scheduledWork.timeout(
                () => {
                    finish();
                    if (state.scrollPreparation === preparation) release();
                },
                PIN_TIMEOUT_MS,
                WorkKey.scrollPreparation,
            );
            refresh();
        };
    }, [Controller, ctx, generation, state]);

    React.useLayoutEffect(() => {
        active.current = Controller;
        state.synchronousScrollActive = Platform.OS === "macos";
        return () => {
            const current = state.scrollPreparation;
            if (current?.generation === generation) {
                if (state.isUnmounted || state.dataChangeEpoch !== generation) current.release(false);
                else onPrepare(null);
            }
            state.synchronousScrollActive = false;
            active.current = undefined;
        };
    }, [state, generation, Controller, onPrepare]);

    return <Controller generation={generation} onPrepare={onPrepare} scrollViewRef={state.refScroller} />;
}
