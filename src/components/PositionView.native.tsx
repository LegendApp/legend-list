import * as React from "react";
import { Animated, type LayoutChangeEvent, type StyleProp, View, type ViewStyle } from "react-native";

import { GridCellStyle } from "@/components/GridCellStyle.native";
import { getStickyPushLimit } from "@/components/stickyPositionUtils";
import { POSITION_OUT_OF_VIEW } from "@/constants";
import { IsNewArchitecture } from "@/constants-platform";
import { getNativeScrollPoint } from "@/core/doScrollParams";
import { useValue$ } from "@/hooks/useValue$";
import * as slotSignal from "@/state/slotSignals";
import { useArr$, useStateContext } from "@/state/state";
import type { StickyHeaderConfig } from "@/types.base";
import { typedMemo } from "@/types.internal";
import { getComponent } from "@/utils/getComponent";

// biome-ignore lint/nursery/noShadow: const function name shadowing is intentional
const PositionViewState = /* @__PURE__ */ typedMemo(function PositionViewState({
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
    const gridCell = React.useContext(GridCellStyle);
    const [position = POSITION_OUT_OF_VIEW, _itemKey, layoutReady = true] = useArr$([
        slotSignal.position(id),
        slotSignal.key(id),
        slotSignal.layoutReady(id),
    ]);

    // Fabric cannot re-enter the current commit when layout measurement corrects an estimated
    // position. Keep an unknown-size assignment laid out but invisible until that correction lands.
    return (
        <View
            ref={refView}
            style={[
                style,
                gridCell ?? (horizontal ? { left: position } : { top: position }),
                !layoutReady && { opacity: 0 },
            ]}
            {...rest}
            pointerEvents={layoutReady ? undefined : "none"}
        />
    );
});

// The Animated version is better on old arch but worse on new arch.
// And we don't want to use on new arch because it would make position updates
// not synchronous with the rest of the state updates.
// biome-ignore lint/nursery/noShadow: const function name shadowing is intentional
const PositionViewAnimated = /* @__PURE__ */ typedMemo(function PositionViewAnimated({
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
    const position$ = useValue$(slotSignal.position(id), {
        getValue: (v) => v ?? POSITION_OUT_OF_VIEW,
    });

    const position = horizontal ? { left: position$ } : { top: position$ };

    return <Animated.View ref={refView} style={[style, position]} {...rest} />;
});

// biome-ignore lint/nursery/noShadow: const function name shadowing is intentional
const PositionViewSticky = /* @__PURE__ */ typedMemo(function PositionViewSticky({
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
    ] = useArr$([
        slotSignal.position(id),
        "alignItemsAtEndPadding",
        "headerSize",
        "stylePaddingTop",
        slotSignal.key(id),
        slotSignal.index(id),
        "totalSize",
        // Re-render when a scroll settles so the commit carries the settled offset.
        "stickySettle",
    ]);
    // A reorder can move the next header without changing the total size.
    const pushLimit = getStickyPushLimit(ctx, itemIndex, itemKey);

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

    const previous = React.useRef<{ at: (scroll: number) => number; horizontal: boolean; shift: number } | undefined>(
        undefined,
    );
    const motion = React.useMemo(() => {
        if (animatedScrollY) {
            const stickyConfigOffset = stickyHeaderConfig?.offset ?? 0;
            const stickyStart = position + headerSize + stylePaddingTop + alignItemsAtEndPadding - stickyConfigOffset;
            const at = (scroll: number) =>
                Math.min(pushLimit ?? Infinity, position + Math.max(0, scroll - stickyStart));
            let nextStickyPosition: number | ReturnType<Animated.Value["interpolate"]>;

            if (projectedOffset !== undefined) {
                // Keep the native event node connected even when these are its only two children.
                const scroll = horizontal ? getNativeScrollPoint(ctx, projectedOffset, true).x : projectedOffset;
                const fixed = at(scroll);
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

            // Fabric can keep the old native transform until the next scroll. Move
            // a stationary header in layout with its rows and offset the new curve
            // by the same amount so both transforms agree at the current offset.
            const { lastNativeScroll, isDragging, isMomentumScrolling, scrollingTo } = ctx.state;
            const prior = previous.current?.horizontal === horizontal ? previous.current : undefined;
            let shift = prior?.shift ?? 0;
            if (
                prior &&
                position !== POSITION_OUT_OF_VIEW &&
                lastNativeScroll !== undefined &&
                !isDragging &&
                !isMomentumScrolling &&
                !scrollingTo
            ) {
                const scroll = horizontal ? getNativeScrollPoint(ctx, lastNativeScroll, true).x : lastNativeScroll;
                shift += at(scroll) - prior.at(scroll);
            }
            const transform = [horizontal ? { translateX: nextStickyPosition } : { translateY: nextStickyPosition }];
            const layout = shift ? (horizontal ? { left: shift } : { top: shift }) : undefined;
            if (shift) transform.push(horizontal ? { translateX: -shift } : { translateY: -shift });
            return {
                geometry:
                    IsNewArchitecture && position !== POSITION_OUT_OF_VIEW ? { at, horizontal, shift } : undefined,
                layout,
                transform,
            };
        }
    }, [
        alignItemsAtEndPadding,
        animatedScrollY,
        ctx,
        headerSize,
        horizontal,
        position,
        projectedOffset,
        pushLimit,
        stylePaddingTop,
        stickyHeaderConfig?.offset,
    ]);

    React.useLayoutEffect(() => {
        previous.current = motion?.geometry;
    }, [motion]);

    const viewStyle = React.useMemo(
        () => [style, { zIndex: itemIndex + 1000, ...motion?.layout, transform: motion?.transform }],
        [style, itemIndex, motion],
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
        <Animated.View pointerEvents="box-none" ref={refView} style={viewStyle} {...rest}>
            {renderStickyHeaderBackdrop}
            {children}
        </Animated.View>
    );
});

export const PositionView = IsNewArchitecture ? PositionViewState : PositionViewAnimated;
export { PositionViewSticky };
