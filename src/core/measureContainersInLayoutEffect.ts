import { evaluateBootstrapInitialScroll } from "@/core/bootstrapInitialScroll";
import { getScrollRangeEnd } from "@/core/clampScrollOffset";
import { measureContainerLayoutSize, setContainerLayoutBaseline } from "@/core/containerLayoutBaseline";
import { WorkKey } from "@/core/ScheduledWork";
import {
    type ItemSizeMeasurement,
    isContainerItemCurrent,
    ownsContainer,
    updateItemSizesBatch,
} from "@/core/updateItemSizes";
import * as slotSignal from "@/state/slotSignals";
import { peek$, type StateContext } from "@/state/state";
import { getId } from "@/utils/getId";
import { roundSize } from "@/utils/helpers";

export function measureContainersInLayoutEffect(
    ctx: StateContext,
    targetContainerIds: ReadonlySet<number> | null = null,
) {
    const dataChangeEpoch = ctx.state.dataChangeEpoch;
    const measurements: (ItemSizeMeasurement & { containerId: number; generation: number })[] = [];
    const containerIds = ctx.state.initialScroll?.bootstrap
        ? ctx.viewRefs.keys()
        : (targetContainerIds ?? ctx.viewRefs.keys());

    for (const containerId of containerIds) {
        const viewRef = ctx.viewRefs.get(containerId);
        const itemKey = peek$(ctx, slotSignal.key(containerId));
        const element = viewRef?.current as HTMLElement | null;
        if (itemKey !== undefined && element && isContainerItemCurrent(ctx, containerId, itemKey)) {
            const generation = ctx.state.containerSlots[containerId]?.generation ?? 0;
            const size = measureContainerLayoutSize(element);
            if (!size) continue;
            setContainerLayoutBaseline(element, size);
            // The observer skips a size that this pass already read.
            viewRef!.crossSize = roundSize(size[ctx.state.props.horizontal ? "height" : "width"]);
            measurements.push({
                containerId,
                generation,
                itemKey,
                size,
            });
        }
    }

    if (measurements.length > 0) {
        const layoutState = ctx.state;
        const wasMeasuringInLayout = layoutState.measuringContainersInLayout;
        layoutState.measuringContainersInLayout = true;
        try {
            updateItemSizesBatch(ctx, measurements);
        } finally {
            layoutState.measuringContainersInLayout = wasMeasuringInLayout;
        }
        if (!ctx.state.initialScroll?.bootstrap) return;
        ctx.state.scheduledWork.microtask(() => {
            const state = ctx.state;
            const bootstrap = state.initialScroll?.bootstrap;
            if (bootstrap?.visibleIndices?.length && state.dataChangeEpoch === dataChangeEpoch) {
                const measuredKeys = new Set<string>();
                for (const { containerId, generation, itemKey } of measurements) {
                    if (ownsContainer(ctx, containerId, itemKey, generation)) measuredKeys.add(itemKey);
                }
                const isCurrentViewportMeasured = bootstrap.visibleIndices.every((index) =>
                    measuredKeys.has(getId(state, index)),
                );
                const isCurrentBufferMeasured = Array.from(state.containerItemKeys.keys()).every((key) => {
                    const index = state.indexByKey.get(key);
                    return (
                        index === undefined ||
                        index < state.startBuffered ||
                        index > state.endBuffered ||
                        measuredKeys.has(key)
                    );
                });
                const physicalMax = state.refScroller.current?.getMaxScrollOffset?.();
                const layoutMax = getScrollRangeEnd(ctx);
                if (
                    isCurrentViewportMeasured &&
                    isCurrentBufferMeasured &&
                    physicalMax !== undefined &&
                    Math.abs(physicalMax - layoutMax) <= 1
                ) {
                    evaluateBootstrapInitialScroll(ctx);
                }
            }
        }, WorkKey.bootstrapMeasuredLayout);
    }
}
