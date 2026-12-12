import { PixelRatio } from "@/platform/PixelRatio";
import { Platform } from "@/platform/Platform";
import type { StateContext } from "@/state/state";
import { warnDevOnce } from "@/utils/helpers";

const FLOATING_POINT_SLACK = 0.01;

export const NATIVE_LAYOUT_MEASUREMENT_EPSILON = 1 / PixelRatio.get() + FLOATING_POINT_SLACK;

function isWithinEpsilon(delta: number) {
    return Math.abs(delta) <= NATIVE_LAYOUT_MEASUREMENT_EPSILON;
}

export function isNativeLayoutNoise(delta: number) {
    // The cached row was rounded to 1/8 pt, while Android reports the next pixel-aligned size raw.
    return Math.abs(delta) <= NATIVE_LAYOUT_MEASUREMENT_EPSILON + (Platform.OS === "android" ? 1 / 16 : 0);
}

export function isNativeLayoutSizeNoise(heightDelta: number, widthDelta: number) {
    return isWithinEpsilon(heightDelta) && isWithinEpsilon(widthDelta);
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
