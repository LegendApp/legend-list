import { PixelRatio } from "@/platform/PixelRatio";
import { Platform } from "@/platform/Platform";
import type { StateContext } from "@/state/state";
import type { ContainerItemMetadata } from "@/types.internal";
import { roundSize, warnDevOnce } from "@/utils/helpers";

const FLOATING_POINT_SLACK = 0.01;

export function getMeasuredItemSize(size: number, known: number | undefined) {
    if (Platform.OS === "web") return Math.round(size);
    if (known !== undefined && Math.abs(size - known) <= 1 / PixelRatio.get() + FLOATING_POINT_SLACK) return known;
    // Rounding Android's measured pixels to eighths of a point can add
    // another pixel between adjacent rows at fractional densities.
    return Platform.OS === "android" ? size : roundSize(size);
}

export function normalizeLayoutSize(size: number, fallback = 0) {
    if (!Number.isFinite(size) || size < 0) {
        warnDevOnce(
            "invalid-layout-size",
            `Item sizes must be finite non-negative numbers. Received ${size}; using ${fallback} instead.`,
        );
        return fallback;
    }
    return size;
}

export function getLayoutStorePropEstimatedSize(ctx: StateContext) {
    return (ctx.state.props.estimatedItemSize ?? 100) + ctx.scrollAxisGap;
}

export type ResolvedItemSize = Pick<ContainerItemMetadata, "fixedItemSize" | "getFixedItemSize" | "itemType">;

export function resolveFixedItemLayoutSize(
    ctx: StateContext,
    index: number,
    data: any,
    key?: string,
    resolved?: ResolvedItemSize,
) {
    const { getFixedItemSize, getItemType } = ctx.state.props;
    if (!getFixedItemSize || data === undefined) return;
    const size =
        resolved?.getFixedItemSize === getFixedItemSize
            ? resolved.fixedItemSize
            : getFixedItemSize(data, index, resolved?.itemType ?? getItemType?.(data, index) ?? "");
    if (size === undefined) return;
    const layoutSize = normalizeLayoutSize(normalizeLayoutSize(size) + ctx.scrollAxisGap);
    // Offscreen hints have no key and must not survive a data edit.
    if (key !== undefined) {
        const { state } = ctx;
        state.sizesKnown.set(key, layoutSize);
        state.fixedItemSizeKeys ??= new Set();
        state.fixedItemSizeKeys.add(key);
    }
    return layoutSize;
}
