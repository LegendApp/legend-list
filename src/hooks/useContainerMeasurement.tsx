// biome-ignore lint/style/useImportType: Leaving this out makes it crash in some environments
import * as React from "react";
import { useLayoutEffect, useMemo } from "react";

import { measureContainerLayoutSize } from "@/core/containerLayoutBaseline";
import { measureRowsSkippedWhileHidden, scheduleContainerLayout } from "@/core/scheduleContainerLayout";
import { batchItemSizeUpdates, updateItemSizes, updateItemSizesBatch } from "@/core/updateItemSizes";
import { useContainerOnLayout } from "@/hooks/useOnLayoutSync";
import { Platform } from "@/platform/Platform";
import type { LayoutRectangle, LooseView } from "@/platform/scrollview-types";
import type { StateContext } from "@/state/state";
import { roundSize } from "@/utils/helpers";
import { isInMVCPActiveMode } from "@/utils/isInMVCPActiveMode";

interface ContainerMeasurementState {
    crossSize?: number;
    pendingMeasure?: () => void;
    horizontal: boolean;
    itemKey: string;
}

interface ProcessContainerLayoutOptions {
    containerId: number;
    ctx: StateContext;
    rectangle: LayoutRectangle;
    ref: React.RefObject<LooseView | null>;
    state: ContainerMeasurementState;
}

let pendingShrinks: Set<() => void> | undefined;

function scheduleWebShrink(confirm: () => void) {
    if (!pendingShrinks) {
        const batch = new Set<() => void>();
        pendingShrinks = batch;
        requestAnimationFrame(() => {
            pendingShrinks = undefined;
            batchItemSizeUpdates(() => {
                for (const measure of batch) measure();
            });
        });
    }
    pendingShrinks.add(confirm);
}

function cancelMeasurement(state: ContainerMeasurementState) {
    if (state.pendingMeasure) {
        pendingShrinks?.delete(state.pendingMeasure);
        state.pendingMeasure = undefined;
    }
}

export function processContainerLayout({ containerId, ctx, rectangle, ref, state }: ProcessContainerLayoutOptions) {
    const listState = ctx.state;
    const itemKey = state.itemKey;
    const generation = listState.containerSlots[containerId]?.generation ?? 0;
    cancelMeasurement(state);
    measureRowsSkippedWhileHidden(ctx);

    function apply(size: { height: number; width: number } = rectangle) {
        if (state.itemKey !== itemKey || (listState.containerSlots[containerId]?.generation ?? 0) !== generation) {
            return;
        }
        const measurement = { containerId, generation, itemKey, size };
        // Fabric delivers a burst of onLayout events after the synchronous measurement pass.
        if (!Platform.isWeb && ctx.pendingDragSizes) {
            ctx.pendingDragSizes.push(measurement);
        } else if (!Platform.isWeb && listState.scrollbarDragging) {
            const pending = [measurement];
            ctx.pendingDragSizes = pending;
            queueMicrotask(() => {
                ctx.pendingDragSizes = undefined;
                if (!listState.isUnmounted) updateItemSizesBatch(ctx, pending);
            });
        } else {
            updateItemSizes(ctx, measurement);
        }
    }

    const axis = state.horizontal ? "width" : "height";
    if (Platform.isWeb) {
        // Confirm transient shrinks after the browser has settled. Use the
        // assigned item's size since the same element can serve another item.
        const previous = listState.sizesKnown.get(itemKey);
        // A shrink that arrives with a new cross-axis size is a reflow, such as text rewrapping
        // in a wider row. It is the row's real size, and deferring it leaves the list one frame
        // too long for as long as the resize continues.
        const crossSize = roundSize(rectangle[state.horizontal ? "height" : "width"]);
        const didCrossAxisResize = state.crossSize !== undefined && crossSize !== state.crossSize;
        state.crossSize = crossSize;
        if (
            previous !== undefined &&
            roundSize(rectangle[axis]) + 1 < previous &&
            !didCrossAxisResize &&
            !isInMVCPActiveMode(listState)
        ) {
            const confirm = () => {
                if (state.pendingMeasure !== confirm) return;
                state.pendingMeasure = undefined;
                if (state.itemKey !== itemKey) return;
                const element = ref.current as unknown as HTMLElement | null;
                const size = element ? measureContainerLayoutSize(element) : rectangle;
                if (size) apply(size);
            };
            state.pendingMeasure = confirm;
            scheduleWebShrink(confirm);
            return;
        }
    }
    apply();
}

export function useContainerMeasurement({
    containerId,
    ctx,
    horizontal,
    itemKey,
}: {
    containerId: number;
    ctx: StateContext;
    horizontal: boolean;
    itemKey: string;
}) {
    // A mounted view owns its measurement requests across recycling.
    const ref = useMemo(() => {
        const row = {
            containerId,
            current: null as LooseView | null,
            horizontal,
            itemKey,
            onLayoutChange: (rectangle: LayoutRectangle) =>
                processContainerLayout({ containerId, ctx, rectangle, ref: row, state: row }),
            triggerLayout: () => scheduleContainerLayout(ctx, containerId),
        };
        return row;
    }, [containerId, ctx]);
    useLayoutEffect(() => {
        ctx.viewRefs.set(containerId, ref);
        return () => {
            cancelMeasurement(ref);
            if (ctx.viewRefs.get(containerId) === ref) ctx.viewRefs.delete(containerId);
        };
    }, [containerId, ctx, ref]);
    useLayoutEffect(() => {
        ref.horizontal = horizontal;
        ref.itemKey = itemKey;
        // Any commit can change row geometry, including updates for the same key.
        ref.triggerLayout();
    });
    const { onLayout } = useContainerOnLayout({
        measureInLayoutEffect: false,
        onLayoutChange: ref.onLayoutChange,
        ref,
        webLayoutResync: () => isInMVCPActiveMode(ctx.state),
    });
    return { onLayout, ref };
}
