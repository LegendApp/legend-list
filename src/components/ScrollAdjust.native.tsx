// biome-ignore lint/correctness/noUnusedImports: Leaving this out makes it crash in some environments
import * as React from "react";
import { View } from "react-native";

import { IsNewArchitecture } from "@/constants-platform";
import { PixelRatio } from "@/platform/PixelRatio";
import { Platform } from "@/platform/Platform";
import { useArr$, useStateContext } from "@/state/state";

export function ScrollAdjust() {
    const ctx = useStateContext();
    const [scrollAdjust, scrollAdjustUserOffset] = useArr$(["scrollAdjust", "scrollAdjustUserOffset"]);
    const horizontal = !!ctx.state?.props.horizontal;

    // Keep the anchor ahead of long lists without adding the adjustment to a low-precision Yoga coordinate.
    const bias = 10_000_000;
    const adjustment = (scrollAdjust || 0) + (scrollAdjustUserOffset || 0);
    // AppKit measures the frame without the layer transform.
    const translate = Platform.OS === "ios" || Platform.OS === "android";
    const position = translate ? bias : bias + adjustment;
    const scale = PixelRatio.get();
    // Fabric on iOS ignores frame deltas of half a point or less. Any two translated
    // positions must clear that threshold even when native skips intermediate commits.
    // At 2^21, float32 can round adjacent 2/3-point steps to half a point apart.
    const fabricIOS = IsNewArchitecture && Platform.OS === "ios";
    const step = fabricIOS ? (Math.abs(adjustment) >= 2 ** 21 ? scale : Math.floor(scale / 2) + 1) : 1;
    const translation = (Math.round((adjustment * scale) / step) * step) / scale;

    return (
        <View
            style={{
                height: 0,
                left: horizontal ? position : 0,
                position: "absolute",
                top: horizontal ? 0 : position,
                transform: translate
                    ? [horizontal ? { translateX: translation } : { translateY: translation }]
                    : undefined,
                width: 0,
            }}
        />
    );
}
