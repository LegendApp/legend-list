// biome-ignore lint/style/useImportType: Leaving this out makes it crash in some environments
import * as React from "react";
import { useCallback, useEffect, useLayoutEffect, useMemo, useReducer } from "react";

import { IsNewArchitecture } from "@/constants-platform";
import { measureContainerLayoutSize } from "@/core/containerLayoutBaseline";
import { measureRowsSkippedWhileHidden, scheduleContainerLayout } from "@/core/scheduleContainerLayout";
import { batchItemSizeUpdates, updateItemSizes } from "@/core/updateItemSizes";
import { useOnLayoutSync } from "@/hooks/useOnLayoutSync";
import { Platform } from "@/platform/Platform";
import type { LayoutRectangle, LooseView } from "@/platform/scrollview-types";
import type { ContextContainerType } from "@/state/ContextContainer";
import type { StateContext } from "@/state/state";
import { roundSize } from "@/utils/helpers";
import { isInMVCPActiveMode } from "@/utils/isInMVCPActiveMode";

interface ContainerMeasurementState {
    didLayout: boolean;
    pendingMeasure?: () => void;
    horizontal: boolean;
    itemKey: string;
    lastSize?: { height: number; width: number };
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
    if (!IsNewArchitecture) state.didLayout = true;
    cancelMeasurement(state);
    measureRowsSkippedWhileHidden(ctx);

    function apply(size: { height: number; width: number } = rectangle) {
        if (state.itemKey !== itemKey || (listState.containerSlots[containerId]?.generation ?? 0) !== generation) {
            return;
        }
        if (!IsNewArchitecture) state.lastSize = size;
        updateItemSizes(ctx, { containerId, generation, itemKey, size });
    }

    const axis = state.horizontal ? "width" : "height";
    if (Platform.OS === "web") {
        // Confirm transient shrinks after the browser has settled. Use the
        // assigned item's size since the same element can serve another item.
        const previous = listState.sizesKnown.get(itemKey);
        if (previous !== undefined && roundSize(rectangle[axis]) + 1 < previous && !isInMVCPActiveMode(listState)) {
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
    } else if (!IsNewArchitecture && !(roundSize(rectangle[axis]) > 0)) {
        state.pendingMeasure = apply;
        ref.current?.measure?.((_x, _y, width, height) => {
            if (state.pendingMeasure !== apply) return;
            state.pendingMeasure = undefined;
            apply({ height, width });
        });
        return;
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
    const legacy = IsNewArchitecture ? undefined : useReducer((version: number) => version + 1, 0);
    // A mounted view owns its measurement requests across recycling.
    const ref = useMemo<ContainerMeasurementState & ContextContainerType & React.RefObject<LooseView | null>>(
        () => ({
            containerId,
            current: null,
            didLayout: false,
            horizontal,
            itemKey,
            triggerLayout: legacy?.[1] ?? (() => scheduleContainerLayout(ctx, containerId)),
        }),
        [containerId, ctx],
    );
    const onLayoutChange = useCallback(
        (rectangle: LayoutRectangle) => {
            processContainerLayout({ containerId, ctx, rectangle, ref, state: ref });
        },
        [containerId, ctx, ref],
    );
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
        if (IsNewArchitecture) scheduleContainerLayout(ctx, containerId);
    });
    if (legacy) {
        useLayoutEffect(() => {
            if (legacy[0]) onLayoutChange({ height: 0, width: 0, x: 0, y: 0 });
        }, [legacy[0], onLayoutChange]);
        useEffect(() => {
            // Equal bounds can suppress native onLayout after recycling.
            ref.didLayout = false;
            const timeout = setTimeout(() => {
                if (!ref.didLayout && ref.lastSize) {
                    updateItemSizes(ctx, { containerId, itemKey: ref.itemKey, size: ref.lastSize });
                    ref.didLayout = true;
                }
            }, 16);
            return () => clearTimeout(timeout);
        }, [containerId, ctx, itemKey, ref]);
    }

    const { onLayout } = useOnLayoutSync({
        measureInLayoutEffect: !IsNewArchitecture,
        onLayoutChange,
        ref,
        webLayoutResync: () => isInMVCPActiveMode(ctx.state),
    });
    return { onLayout, ref };
}
