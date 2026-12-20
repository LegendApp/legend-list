import * as React from "react";

import { doMaintainScrollAtEnd } from "@/core/doMaintainScrollAtEnd";
import { interruptMaintainScrollAtEnd } from "@/core/finishMaintainScrollAtEnd";
import { getNativeMeasurement, readNativeOffset } from "@/core/nativeMeasurement";
import { WorkKey } from "@/core/ScheduledWork";
import { Platform } from "@/platform/Platform";
import type { StateContext } from "@/state/state";
import type { SynchronousScrollAdapter, SynchronousScrollControllerProps } from "@/types.base";

export const useScrollController = Platform.isWeb
    ? () => undefined
    : function useNativeController(adapter?: SynchronousScrollAdapter) {
          return React.useMemo(() => {
              const Controller = adapter?.getController();
              return Controller && { Controller, resolveScrollTagRef: { current: null as (() => void) | null } };
          }, [adapter]);
      };

// Outlast native preparation and delivery of the first (possibly coalesced) scroll event.
const PIN_TIMEOUT_MS = 500;

export function SynchronousScroll({
    Controller,
    ctx,
    nativeWindow,
    sparseScroll,
    resolveScrollTagRef,
}: {
    resolveScrollTagRef: SynchronousScrollControllerProps["resolveScrollTagRef"];
    Controller: React.ComponentType<SynchronousScrollControllerProps>;
    ctx: StateContext;
    nativeWindow?: boolean;
    sparseScroll?: boolean;
}) {
    const { state } = ctx;
    // The preceding input commit owns structural comparison. Only a committed
    // change advances the native controller, never a suspended render.
    const [generation, setGeneration] = React.useState(state.dataChangeEpoch);
    React.useLayoutEffect(() => {
        if (generation !== state.dataChangeEpoch) setGeneration(state.dataChangeEpoch);
    });
    const listener = React.useMemo(() => {
        const readOffsetRef = nativeWindow && Platform.OS === "ios" ? { current: null } : undefined;
        const binding = { active: true, Controller, onPrepareScroll, onScrollbarDrag, onWindow, readOffsetRef };
        function onWindow(window: Parameters<NonNullable<SynchronousScrollControllerProps["onWindow"]>>[0]) {
            if (!binding.active || state.isUnmounted || state.dataChangeEpoch !== generation || state.scrollingTo)
                return;
            if (!nativeWindow || state.scrollPreparation) return;
            if (!Number.isFinite(window.currentOffset)) return;
            const delta = window.offset - window.currentOffset;
            // Measurement must retain both the actual viewport and the requested buffer.
            state.nativeMeasurement = {
                after: Math.max(0, window.after + delta),
                before: Math.max(0, window.before - delta),
                generation,
                offset: window.currentOffset,
                speed: window.speed,
                viewport: window.viewport,
            };
            state.triggerCalculateItemsInView?.({ nativeWindow: window, scrollVelocity: window.speed });
        }
        const recordPosition = (offset: number) => {
            state.nativeMeasurement = {
                after: state.props.drawDistance,
                before: state.props.drawDistance,
                generation,
                offset,
                speed: 0,
                viewport: state.scrollLength,
            };
        };
        const refresh = () => {
            state.scrollForNextCalculateItemsInView = undefined;
            const sample = getNativeMeasurement(state);
            state.triggerCalculateItemsInView?.(
                sample ? { nativeWindow: sample, scrollVelocity: sample.speed } : undefined,
            );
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
        function onScrollbarDrag(dragging: boolean) {
            if (!binding.active || state.isUnmounted || state.dataChangeEpoch !== generation) return;
            if (!!state.scrollbarDragging === dragging) return;
            state.scrollbarDragging = dragging;
            // A pending landing or cancellation already owns the next refresh.
            if (!dragging && !state.scrollPreparation) refresh();
        }
        function onPrepareScroll(offset: number | null, currentOffset?: number, animated?: boolean) {
            if (!binding.active || state.isUnmounted || state.dataChangeEpoch !== generation) return;
            // A cancelled hold may arrive after UIKit has already moved again.
            currentOffset = readNativeOffset(state) ?? currentOffset;
            const current = state.scrollPreparation;
            if (offset === null) {
                if (!current) return;
                finish(currentOffset);
                if (state.scrollPreparation !== current) return;
                if (nativeWindow && currentOffset !== undefined && !state.scrollingTo) {
                    recordPosition(currentOffset);
                    release();
                    return;
                }
                if (currentOffset === undefined) state.nativeMeasurement = undefined;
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
            state.nativeMeasurement = undefined;
            const source = currentOffset ?? state.scroll;
            if (nativeWindow && currentOffset !== undefined && !state.scrollingTo) recordPosition(currentOffset);
            // A native animation or scrollbar jump can leave the end without a drag event.
            const holdEnd =
                (animated || Platform.OS === "macos") && !!state.props.maintainScrollAtEnd && offset < source - 1;
            if (!holdEnd) finish();
            const preparation = { animated, destination: offset, generation, holdEnd, release, source };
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
        }
        return binding;
    }, [Controller, ctx, generation, nativeWindow, sparseScroll, state]);

    React.useLayoutEffect(() => {
        listener.active = true;
        state.observeNativeWindow = nativeWindow;
        state.readOffsetRef = listener.readOffsetRef;
        state.synchronousScrollActive = Platform.OS === "macos";
        return () => {
            state.scrollbarDragging = false;
            const current = state.scrollPreparation;
            if (current?.generation === generation) {
                if (state.isUnmounted || state.dataChangeEpoch !== generation) current.release(false);
                else listener.onPrepareScroll(null);
            }
            state.nativeMeasurement = undefined;
            state.observeNativeWindow = false;
            state.readOffsetRef = undefined;
            state.synchronousScrollActive = false;
            listener.active = false;
        };
    }, [state, generation, listener, nativeWindow, sparseScroll]);

    return (
        <listener.Controller
            estimatedSize={state.props.estimatedItemSize}
            generation={generation}
            onPrepareScroll={listener.onPrepareScroll}
            onScrollbarDrag={listener.onScrollbarDrag}
            onWindow={listener.onWindow}
            readOffsetRef={listener.readOffsetRef}
            resolveScrollTagRef={resolveScrollTagRef}
            scrollViewRef={state.refScroller}
            suppressScrollEvents={sparseScroll}
            windowDistance={nativeWindow ? state.props.drawDistance : 0}
        />
    );
}
