import type { ViewStyle } from "@/platform/scrollview-types";

export function getAutoOtherAxisStyle({
    style,
    horizontal,
    needsOtherAxisSize,
    otherAxisSize,
}: {
    style?: ViewStyle;
    horizontal: boolean;
    needsOtherAxisSize: boolean | undefined;
    otherAxisSize: number | undefined;
}): ViewStyle | undefined {
    if (!needsOtherAxisSize || !otherAxisSize || otherAxisSize <= 0) {
        return undefined;
    }

    const size = horizontal ? style?.height : style?.width;
    if (size != null && size !== "auto") return undefined;

    // A temporarily collapsed viewport must still be able to stretch when its parent grows.
    return horizontal ? { minHeight: otherAxisSize } : { minWidth: otherAxisSize };
}
