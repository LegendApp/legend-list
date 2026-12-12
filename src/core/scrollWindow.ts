import { calculateOffsetForIndex } from "@/core/calculateOffsetForIndex";
import { calculateOffsetWithOffsetPosition } from "@/core/calculateOffsetWithOffsetPosition";
import { clampScrollOffset, getScrollRangeEnd } from "@/core/clampScrollOffset";
import { isEndOfContentTarget } from "@/core/endOfContentTarget";
import {
    FIXED_SIZE_SAMPLE_COUNT,
    materializeFixedLayoutStoreIndex,
    sampleFixedItemSizes,
} from "@/core/fixedLayoutMaterialization";
import { getCurrentTargetOffset } from "@/core/getCurrentTargetOffset";
import { getStartOffsetAdjustment } from "@/core/getStartOffsetAdjustment";
import { getDataLength } from "@/core/IndexedData";
import type { ActiveLayoutStore } from "@/core/LayoutStoreRuntime";
import { syncLayoutStoreState } from "@/core/layoutStoreLifecycle";
import { peek$, type StateContext } from "@/state/state";
import type { ScrollIndexWithOffset, ScrollIndexWithOffsetAndContentOffset } from "@/types.base";
import type { InternalScrollTarget } from "@/types.internal";
import { clampScrollIndex } from "@/utils/clampScrollIndex";
import { getEffectiveDrawDistance } from "@/utils/getEffectiveDrawDistance";

export function prepareEndScroll(ctx: StateContext, request?: InternalScrollTarget) {
    const store = ctx.state.layoutStoreRuntime?.store;
    if (store?.length && ctx.state.props.getFixedItemSize) {
        const target = store.length - 1;
        materializeFixedLayoutStoreIndex(ctx, target);
        // Reconciliation may have replaced the sizes since the last total was published.
        syncLayoutStoreState(ctx);
        materializeScrollWindow(ctx, store, target, 0, true, () =>
            request ? getCurrentTargetOffset(ctx, request) : getScrollRangeEnd(ctx),
        );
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
        if (!dataSource || initialScroll.kind === "end")
            return materializeScrollWindow(ctx, store, target, sampled, initialScroll.kind === "end", () =>
                getInitialScrollTargetOffset(ctx, initialScroll),
            );
    }
    return getInitialScrollTargetOffset(ctx, initialScroll);
}

// Resolve the rows around the destination: the viewport plus the largest
// render buffer, 1.5 draw distances, on either side. The span grows outward from the destination row
// until resolved geometry fills that window, so rows without size never stop it. Steps that add no
// size double, and each resolves its unmeasured rows in order. Rows the sample already asked stay
// unmeasured without being asked again. Each pass keeps the span, moves the window by the sizes it
// resolves before the target, and publishes the geometry once.
function materializeScrollWindow(
    ctx: StateContext,
    store: ActiveLayoutStore,
    target: number,
    sampled: number,
    isEnd: boolean,
    getOffset: () => number,
) {
    const { scrollLength } = ctx.state;
    // An end request can precede prewarming the initial render buffer.
    const buffer = (isEnd ? ctx.state.props.drawDistance : getEffectiveDrawDistance(ctx)) * 1.5;
    const getEnd = (index: number) => store.getOffset(index) + store.getSize(index);
    let first = -1;
    let last = -1;
    for (;;) {
        const offset = getOffset();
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
            // A large viewOffset can put the landing many rows away from the final item.
            first = last =
                isEnd && store.getOffset(target) <= end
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
