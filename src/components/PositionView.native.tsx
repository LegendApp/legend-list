import * as React from "react";
import { Animated, type LayoutChangeEvent, type StyleProp, View, type ViewStyle } from "react-native";

import { GridCellStyle } from "@/components/GridCellStyle.native";
import { getStickyPushLimit } from "@/components/stickyPositionUtils";
import { POSITION_OUT_OF_VIEW } from "@/constants";
import { getNativeScrollPoint } from "@/core/doScrollParams";
import { getLayoutSize } from "@/core/layoutAccessors";
import { WorkKey } from "@/core/ScheduledWork";
import { Signal } from "@/state/Signal";
import * as slotSignal from "@/state/slotSignals";
import { ContainerStyleContext, peek$, useArr$, useStateContext } from "@/state/state";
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
    nativeID?: string;
    onLayout: (event: LayoutChangeEvent) => void;
    children: React.ReactNode;
}) {
    const gridCell = React.useContext(GridCellStyle);
    const [position = POSITION_OUT_OF_VIEW, layoutReady = true] = useArr$([
        slotSignal.position(id),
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

// biome-ignore lint/nursery/noShadow: const function name shadowing is intentional
const PositionViewSticky = /* @__PURE__ */ typedMemo(function PositionViewSticky({
    id,
    horizontal,
    style,
    refView,
    animatedScrollY,
    stickyHeaderConfig,
    children,
    nativeID,
    ...rest
}: {
    id: number;
    horizontal: boolean;
    style: StyleProp<ViewStyle>;
    refView: React.RefObject<View>;
    animatedScrollY?: Animated.Value;
    nativeID?: string;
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
        Signal.alignItemsAtEndPadding,
        "headerSize",
        Signal.stylePaddingTop,
        slotSignal.key(id),
        slotSignal.index(id),
        "totalSize",
        // Re-render when a scroll settles so the commit carries the settled offset.
        Signal.stickySettle,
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

    const StickyHeader = React.useContext(ContainerStyleContext)?.StickyHeader;
    const stickyStart =
        position + headerSize + stylePaddingTop + alignItemsAtEndPadding - (stickyHeaderConfig?.offset ?? 0);
    const size = getLayoutSize(ctx, itemIndex);
    const previous = React.useRef<
        | {
              at: (scroll: number) => number;
              start: number;
              end: number;
              key: string | undefined;
              horizontal: boolean;
              shift: number;
          }
        | undefined
    >(undefined);
    if (animatedScrollY && !StickyHeader) ctx.prepareStickyCommit?.();
    const motion = React.useMemo(() => {
        if (animatedScrollY && !StickyHeader) {
            const limit = (pushLimit ?? Infinity) - position;
            const offscreen = stickyStart + limit + (size ?? 0) + Math.max(0, stickyHeaderConfig?.offset ?? 0);
            const at = (scroll: number) => {
                const translation = Math.min(limit, Math.max(0, scroll - stickyStart));
                return limit > 0 && size && scroll > offscreen
                    ? translation * Math.max(0, offscreen + 1 - scroll)
                    : translation;
            };
            let nextStickyPosition: number | ReturnType<Animated.Value["interpolate"]>;

            if (projectedOffset !== undefined) {
                // Keep the native event node connected even when these are its only two children.
                const scroll = horizontal ? getNativeScrollPoint(ctx, projectedOffset, true).x : projectedOffset;
                const fixed = at(scroll);
                nextStickyPosition = animatedScrollY.interpolate({ inputRange: [0, 1], outputRange: [fixed, fixed] });
            } else if (pushLimit !== undefined && pushLimit <= position) {
                nextStickyPosition = pushLimit - position;
            } else if (pushLimit !== undefined && size && size > 0) {
                const pin = pushLimit - position;

                nextStickyPosition = animatedScrollY.interpolate({
                    extrapolate: "clamp",
                    inputRange: [stickyStart, stickyStart + pin, offscreen, offscreen + 1],
                    outputRange: [0, pin, pin, 0],
                });
            } else {
                nextStickyPosition = animatedScrollY.interpolate({
                    extrapolateLeft: "clamp",
                    extrapolateRight: pushLimit === undefined ? "extend" : "clamp",
                    inputRange: [stickyStart, stickyStart + (pushLimit === undefined ? 5000 : pushLimit - position)],
                    outputRange: [0, pushLimit === undefined ? 5000 : pushLimit - position],
                });
            }

            // Fabric can keep the old native transform until the next scroll. Keep
            // both curves aligned during measurement. In motion this only works
            // inside their shared pinned range, where both have the same slope.
            const { lastNativeScroll, isDragging, isMomentumScrolling, scrollingTo } = ctx.state;
            const prior =
                previous.current && previous.current.horizontal === horizontal && previous.current.key === itemKey
                    ? previous.current
                    : undefined;
            const moving = isDragging || isMomentumScrolling || isAwaitingMomentum(ctx);
            let shift = moving ? 0 : (prior?.shift ?? 0);
            if (prior && position !== POSITION_OUT_OF_VIEW && lastNativeScroll !== undefined && !scrollingTo) {
                const scroll = horizontal ? getNativeScrollPoint(ctx, lastNativeScroll, true).x : lastNativeScroll;
                const pinned =
                    scroll >= Math.max(prior.start, stickyStart) && scroll < Math.min(prior.end, stickyStart + limit);
                if (!moving || pinned) shift = prior.shift + at(scroll) - prior.at(scroll);
            }
            const transform = [horizontal ? { translateX: nextStickyPosition } : { translateY: nextStickyPosition }];
            const layout = horizontal ? { left: position + shift } : { top: position + shift };
            if (shift) transform.push(horizontal ? { translateX: -shift } : { translateY: -shift });
            return {
                geometry:
                    position !== POSITION_OUT_OF_VIEW
                        ? { at, end: stickyStart + limit, horizontal, key: itemKey, shift, start: stickyStart }
                        : undefined,
                layout,
                transform,
            };
        }
    }, [
        StickyHeader,
        stickyStart,
        animatedScrollY,
        ctx,
        horizontal,
        position,
        itemKey,
        projectedOffset,
        pushLimit,
        size,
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

    if (StickyHeader) {
        return (
            <StickyHeader
                {...rest}
                nativeID={nativeID ? `${nativeID}:${position}` : undefined}
                pointerEvents="box-none"
                ref={refView}
                stickyLimit={
                    position === POSITION_OUT_OF_VIEW
                        ? 0
                        : pushLimit === undefined
                          ? Number.MAX_SAFE_INTEGER
                          : pushLimit - position
                }
                stickyStart={stickyStart}
                style={[style, { top: position, zIndex: itemIndex + 1000 }]}
            >
                {renderStickyHeaderBackdrop}
                {children}
            </StickyHeader>
        );
    }

    // During a gesture Fabric can commit a stale JS transform over the native
    // animation. Leave the row inline until the native driver pins it.
    const gesture =
        (peek$(ctx, "isScrollActive") || isAwaitingMomentum(ctx)) &&
        !ctx.state.scrollingTo &&
        projectedOffset === undefined;
    const nativeProps = gesture
        ? {
              passthroughAnimatedPropExplicitValues: {
                  style: {
                      transform: motion?.geometry?.shift
                          ? [
                                horizontal
                                    ? { translateX: -motion.geometry.shift }
                                    : { translateY: -motion.geometry.shift },
                            ]
                          : [],
                  },
              },
          }
        : undefined;
    return (
        <Animated.View
            {...nativeProps}
            nativeID={nativeID ? `${nativeID}:${position}` : nativeID}
            pointerEvents="box-none"
            ref={refView}
            style={viewStyle}
            {...rest}
        >
            {renderStickyHeaderBackdrop}
            {children}
        </Animated.View>
    );
});

// Drag end clears isScrollActive before momentum starts. Keep the native
// transform in control until either momentum begins or the header settles.
function isAwaitingMomentum(ctx: ReturnType<typeof useStateContext>) {
    return ctx.state.userScrollContentSize !== undefined && ctx.state.scheduledWork.has(WorkKey.stickySettle);
}

export { PositionViewState as PositionView };
export { PositionViewSticky };
