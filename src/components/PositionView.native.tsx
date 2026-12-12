import * as React from "react";
import { Animated, type LayoutChangeEvent, type StyleProp, View, type ViewStyle } from "react-native";

import { getStickyPushLimit } from "@/components/stickyPositionUtils";
import { POSITION_OUT_OF_VIEW } from "@/constants";
import { IsNewArchitecture } from "@/constants-platform";
import { getNativeScrollPoint } from "@/core/doScrollParams";
import { useValue$ } from "@/hooks/useValue$";
import { useArr$, useListContext } from "@/state/state";
import type { StickyHeaderConfig } from "@/types.base";
import { typedMemo } from "@/types.internal";
import { getComponent } from "@/utils/getComponent";

// biome-ignore lint/nursery/noShadow: const function name shadowing is intentional
const PositionViewState = typedMemo(function PositionViewState({
    id,
    horizontal,
    style,
    refView,
    ...rest
}: {
    id: number;
    horizontal: boolean;
    style: StyleProp<ViewStyle>;
    refView: React.RefObject<View>;
    onLayout: (event: LayoutChangeEvent) => void;
    children: React.ReactNode;
}) {
    const [position = POSITION_OUT_OF_VIEW, _itemKey, layoutReady = true] = useArr$([
        `containerPosition${id}`,
        `containerItemKey${id}`,
        `containerLayoutReady${id}`,
    ]);

    // Fabric cannot re-enter the current commit when layout measurement corrects an estimated
    // position. Keep an unknown-size assignment laid out but invisible until that correction lands.
    return (
        <View
            ref={refView}
            style={[style, horizontal ? { left: position } : { top: position }, !layoutReady && { opacity: 0 }]}
            {...rest}
            pointerEvents={layoutReady ? undefined : "none"}
        />
    );
});

// The Animated version is better on old arch but worse on new arch.
// And we don't want to use on new arch because it would make position updates
// not synchronous with the rest of the state updates.
// biome-ignore lint/nursery/noShadow: const function name shadowing is intentional
const PositionViewAnimated = typedMemo(function PositionViewAnimated({
    id,
    horizontal,
    style,
    refView,
    ...rest
}: {
    id: number;
    horizontal: boolean;
    style: StyleProp<ViewStyle>;
    refView: React.RefObject<View>;
    onLayout: (event: LayoutChangeEvent) => void;
    children: React.ReactNode;
}) {
    const position$ = useValue$(`containerPosition${id}`, {
        getValue: (v) => v ?? POSITION_OUT_OF_VIEW,
    });

    const position = horizontal ? { left: position$ } : { top: position$ };

    return <Animated.View ref={refView} style={[style, position]} {...rest} />;
});

// biome-ignore lint/nursery/noShadow: const function name shadowing is intentional
const PositionViewSticky = typedMemo(function PositionViewSticky({
    id,
    horizontal,
    style,
    refView,
    animatedScrollY,
    stickyHeaderConfig,
    children,
    ...rest
}: {
    id: number;
    horizontal: boolean;
    style: StyleProp<ViewStyle>;
    refView: React.RefObject<View>;
    animatedScrollY?: Animated.Value;
    onLayout: (event: LayoutChangeEvent) => void;
    stickyHeaderConfig?: StickyHeaderConfig;
    children: React.ReactNode;
}) {
    const { render: ctx } = useListContext();
    const [
        position = POSITION_OUT_OF_VIEW,
        alignItemsAtEndPadding = 0,
        headerSize = 0,
        stylePaddingTop = 0,
        itemKey,
        itemIndex,
        _totalSize = 0,
    ] = useArr$([
        `containerPosition${id}`,
        "alignItemsAtEndPadding",
        "headerSize",
        "stylePaddingTop",
        `containerItemKey${id}`,
        `containerItemIndex${id}`,
        "totalSize",
        // Re-render when a scroll settles so the commit carries the settled offset.
        "stickySettle",
    ]);
    const pushLimit = React.useMemo(
        () => getStickyPushLimit(ctx, itemIndex, itemKey),
        [ctx, itemIndex, itemKey, _totalSize],
    );

    // Separate headers can be pinned at their own offsets. A shared header
    // must keep its live binding as the native viewport moves between them.
    const source = ctx.state.scrollingTo?.sourceViewport;
    const jump = source?.jump;
    let projectedOffset: number | undefined;
    if (jump) {
        const origin = source.origin?.offset === source.offset ? undefined : source.origin;
        if (itemIndex === jump.index) {
            if (itemIndex !== source.stickyIndex && itemIndex !== origin?.stickyIndex) projectedOffset = jump.offset;
        } else if (itemIndex === source.stickyIndex) {
            if (itemIndex !== origin?.stickyIndex) projectedOffset = source.offset;
        } else if (itemIndex === origin?.stickyIndex) projectedOffset = origin.offset;
    }

    // Sticky headers follow scroll visually; keep this on transform.
    const transform = React.useMemo(() => {
        if (animatedScrollY) {
            const stickyConfigOffset = stickyHeaderConfig?.offset ?? 0;
            const stickyStart = position + headerSize + stylePaddingTop + alignItemsAtEndPadding - stickyConfigOffset;
            let nextStickyPosition: number | ReturnType<Animated.Value["interpolate"]>;

            if (projectedOffset !== undefined) {
                // Keep the native event node connected even when these are its only two children.
                const scroll = horizontal ? getNativeScrollPoint(ctx, projectedOffset, true).x : projectedOffset;
                const fixed = Math.min(pushLimit ?? Infinity, position + Math.max(0, scroll - stickyStart));
                nextStickyPosition = animatedScrollY.interpolate({ inputRange: [0, 1], outputRange: [fixed, fixed] });
            } else if (pushLimit !== undefined && pushLimit <= position) {
                nextStickyPosition = pushLimit;
            } else {
                nextStickyPosition = animatedScrollY.interpolate({
                    extrapolateLeft: "clamp",
                    extrapolateRight: pushLimit === undefined ? "extend" : "clamp",
                    inputRange: [stickyStart, stickyStart + (pushLimit === undefined ? 5000 : pushLimit - position)],
                    outputRange: [position, pushLimit ?? position + 5000],
                });
            }

            return horizontal ? [{ translateX: nextStickyPosition }] : [{ translateY: nextStickyPosition }];
        }
    }, [
        alignItemsAtEndPadding,
        animatedScrollY,
        ctx,
        headerSize,
        position,
        projectedOffset,
        pushLimit,
        stylePaddingTop,
        stickyHeaderConfig?.offset,
    ]);

    const viewStyle = React.useMemo(
        () => [style, { zIndex: itemIndex + 1000 }, { transform }],
        [style, itemIndex, transform],
    );

    const renderStickyHeaderBackdrop = React.useMemo(() => {
        if (!stickyHeaderConfig?.backdropComponent) {
            return null;
        }

        return (
            <View
                style={{
                    inset: 0,
                    pointerEvents: "none",
                    position: "absolute",
                }}
            >
                {getComponent(stickyHeaderConfig?.backdropComponent)}
            </View>
        );
    }, [stickyHeaderConfig?.backdropComponent]);

    return (
        <Animated.View ref={refView} style={viewStyle} {...rest}>
            {renderStickyHeaderBackdrop}
            {children}
        </Animated.View>
    );
});

export const PositionView = IsNewArchitecture ? PositionViewState : PositionViewAnimated;
export { PositionViewSticky };
