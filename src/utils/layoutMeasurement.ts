import { devChecks } from "@/components/useDevChecks";
import { PixelRatio } from "@/platform/PixelRatio";
import { Platform } from "@/platform/Platform";
import type { StateContext } from "@/state/state";
import type { ContainerItemMetadata, InternalState } from "@/types.internal";
import { roundSize } from "@/utils/helpers";

const FLOATING_POINT_SLACK = 0.01;
const ROUND_SIZE_HALF_STEP = 1 / 16;

export function getMeasuredItemSize(size: number, known: number | undefined) {
    if (Platform.isWeb) return Math.round(size);
    // Non-Android native sizes are rounded to 1/8 pt, so the stored baseline
    // can differ from the previous raw measurement by up to 1/16 pt.
    const roundingSlack = Platform.OS === "android" ? 0 : ROUND_SIZE_HALF_STEP;
    if (known !== undefined && Math.abs(size - known) <= 1 / PixelRatio.get() + FLOATING_POINT_SLACK + roundingSlack) {
        return known;
    }
    // Rounding Android's measured pixels to eighths of a point can add
    // another pixel between adjacent rows at fractional densities.
    return Platform.OS === "android" ? size : roundSize(size);
}

export function normalizeLayoutSize(size: number, fallback = 0) {
    if (!Number.isFinite(size) || size < 0) {
        devChecks?.invalidLayoutSize(size, fallback);
        return fallback;
    }
    return size;
}

export function getLayoutStorePropEstimatedSize(ctx: StateContext) {
    return (ctx.state.props.estimatedItemSize ?? 100) + ctx.scrollAxisGap;
}

export type ResolvedItemSize = Pick<ContainerItemMetadata, "fixedItemSize" | "getFixedItemSize" | "itemType">;

// Retain the callback even if the item intentionally has a dynamic size.
export function resolveFixedItemSize(state: InternalState, index: number, data: any, resolved?: ResolvedItemSize) {
    const { getFixedItemSize, getItemType } = state.props;
    if (resolved && resolved.getFixedItemSize === getFixedItemSize) return resolved.fixedItemSize;
    const size =
        data === undefined
            ? undefined
            : getFixedItemSize?.(data, index, resolved?.itemType ?? getItemType?.(data, index) ?? "");
    if (resolved) {
        resolved.getFixedItemSize = getFixedItemSize;
        resolved.fixedItemSize = size;
    }
    return size;
}

// Once a key is measured, a retained estimate must never resurface on invalidation.
export function recordItemSize(state: InternalState, key: string, size: number, fixed: boolean) {
    if (state.sizes.size) state.sizes.delete(key);
    state.sizesKnown.set(key, size);
    if (fixed) {
        state.fixedItemSizeKeys ??= new Set();
        state.fixedItemSizeKeys.add(key);
    } else state.fixedItemSizeKeys?.delete(key);
}

export function forgetItemSize(state: InternalState, key: string) {
    state.sizesKnown.delete(key);
    state.sizes.delete(key);
    state.fixedItemSizeKeys?.delete(key);
}

export function resolveFixedItemLayoutSize(
    ctx: StateContext,
    index: number,
    data: any,
    key?: string,
    resolved?: ResolvedItemSize,
) {
    const size = resolveFixedItemSize(ctx.state, index, data, resolved);
    if (size === undefined) return;
    const layoutSize = normalizeLayoutSize(normalizeLayoutSize(size) + ctx.scrollAxisGap);
    // Offscreen hints have no key and must not survive a data edit.
    if (key !== undefined) recordItemSize(ctx.state, key, layoutSize, true);
    return layoutSize;
}
