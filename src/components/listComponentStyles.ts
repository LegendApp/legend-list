import type { ViewStyle } from "@/platform/scrollview-types";

export function getAutoOtherAxisStyle({
    horizontal,
    needsOtherAxisSize,
    otherAxisSize,
}: {
    horizontal: boolean;
    needsOtherAxisSize: boolean | undefined;
    otherAxisSize: number | undefined;
}): ViewStyle | undefined {
    if (!needsOtherAxisSize || !otherAxisSize || otherAxisSize <= 0) {
        return undefined;
    }

    // A temporarily collapsed viewport must still be able to stretch when its parent grows.
    return horizontal ? { minHeight: otherAxisSize } : { minWidth: otherAxisSize };
}
