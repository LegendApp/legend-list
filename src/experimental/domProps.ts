import type * as React from "react";
// React Native props without a DOM equivalent. React warns about each one that reaches a div, even when undefined.
export const nativeOnly = new Set(
    "alwaysBounceHorizontal alwaysBounceVertical automaticallyAdjustContentInsets automaticallyAdjustKeyboardInsets automaticallyAdjustsScrollIndicatorInsets bounces bouncesZoom canCancelContentTouches centerContent collapsable contentInset contentInsetAdjustmentBehavior contentOffset decelerationRate directionalLockEnabled disableIntervalMomentum disableScrollViewPanResponder endFillColor fadingEdgeLength horizontal indicatorStyle invertStickyHeaders keyboardDismissMode keyboardShouldPersistTaps maximumZoomScale minimumZoomScale nativeID needsOffscreenAlphaCompositing nestedScrollEnabled onContentSizeChange onMomentumScrollBegin onMomentumScrollEnd onScrollBeginDrag onScrollEndDrag onScrollToTop overScrollMode pagingEnabled persistentScrollbar pinchGestureEnabled refreshControl removeClippedSubviews renderToHardwareTextureAndroid scrollEnabled scrollEventThrottle scrollIndicatorInsets scrollPerfTag scrollsToTop scrollToOverflowEnabled shouldRasterizeIOS showsHorizontalScrollIndicator showsVerticalScrollIndicator snapToAlignment snapToEnd snapToInterval snapToOffsets snapToStart StickyHeaderComponent stickyHeaderHiddenOnScroll testID zoomScale".split(
        " ",
    ),
);

// React Native wrappers pass style arrays. The references flatten them on web too.
function merge(style: unknown): Record<string, unknown> | undefined {
    return Array.isArray(style) ? Object.assign({}, ...style.map(merge)) : (style as Record<string, unknown>);
}

// CSS has no axis shorthands, and React only writes the properties that change, so a changed value for all four sides
// would replace any side next to it. Write each side out instead. As in React Native, a side wins over its axis, the
// CSS logical name wins over the native one, and both win over the value for all four sides.
export function flat(style: unknown, expandAll = true): React.CSSProperties | undefined {
    let result = merge(style);
    for (const box of ["padding", "margin"]) {
        const every = expandAll && typeof result?.[box] === "number" ? result[box] : undefined;
        if ((result?.[`${box}Horizontal`] ?? result?.[`${box}Vertical`] ?? every) == null) continue;
        const { [box]: all, [`${box}Horizontal`]: x, [`${box}Vertical`]: y, ...rest } = result!;
        // A CSS string such as "0 auto" stays whole, before the sides that override it.
        const edges: Record<string, unknown> = all != null && every == null ? { [box]: all } : {};
        for (const [logical, value, ...sides] of [
            ["Inline", x ?? every, "Left", "Right"],
            ["Block", y ?? every, "Top", "Bottom"],
        ] as const) {
            if (value == null || rest[box + logical] != null) continue;
            for (const side of sides) {
                edges[box + side] = rest[box + side] ?? value;
                delete rest[box + side]; // An undefined side would replace the value below.
            }
        }
        result = { ...edges, ...rest };
    }
    return result;
}
