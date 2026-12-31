import { PixelRatio } from "@/platform/PixelRatio";
import { Platform } from "@/platform/Platform";
import { roundSize } from "@/utils/helpers";

const FLOATING_POINT_SLACK = 0.01;

export const NATIVE_LAYOUT_MEASUREMENT_EPSILON = 1 / PixelRatio.get() + FLOATING_POINT_SLACK;

function isWithinEpsilon(delta: number) {
    return Math.abs(delta) <= NATIVE_LAYOUT_MEASUREMENT_EPSILON;
}

export function roundMeasuredSize(size: number) {
    // At fractional densities, rounding Android's measured pixels to 1/8 can push a one-pixel snap past the noise filter.
    return Platform.OS === "android" ? size : roundSize(size);
}

export function isNativeLayoutNoise(delta: number) {
    return isWithinEpsilon(delta);
}

export function isNativeLayoutSizeNoise(heightDelta: number, widthDelta: number) {
    return isWithinEpsilon(heightDelta) && isWithinEpsilon(widthDelta);
}
