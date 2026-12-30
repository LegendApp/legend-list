import { type Ref, useCallback, useEffect, useLayoutEffect, useMemo, useRef } from "react";
import { Animated, type NativeScrollEvent, type NativeSyntheticEvent, Platform } from "react-native";

import { USER_MOMENTUM_WAIT_TIMEOUT_MS } from "@/constants";
import { getDataLength } from "@/core/IndexedData";
import { WorkKey } from "@/core/ScheduledWork";
import { useCombinedRef } from "@/hooks/useCombinedRef";
import { useLatestRef } from "@/hooks/useLatestRef";
import { createAnimatedValue } from "@/platform/Animated";
import type { LooseScrollView } from "@/platform/scrollview-types";
import { Signal } from "@/state/Signal";
import { listen$, peek$, type StateContext, set$ } from "@/state/state";
import { toNativeHorizontalOffset } from "@/utils/rtl";

// RN exports and uses this for ScrollView's own sticky headers, but does not
// include it in the handwritten Animated types.
const nativeAnimated = Animated as typeof Animated & {
    attachNativeEvent: (
        view: unknown,
        eventName: string,
        mapping: { nativeEvent: { contentOffset: { x?: Animated.Value; y?: Animated.Value } } }[],
    ) => { detach: () => void };
};

export function useStickyScrollHandler(
    stickyHeaderIndices: number[] | undefined,
    horizontal: boolean,
    ctx: StateContext,
    onScroll: (event: NativeSyntheticEvent<NativeScrollEvent>) => void,
    refScrollView: Ref<LooseScrollView | null>,
    customScrollView = false,
    dataLength = getDataLength(ctx.state),
) {
    const viewRef = useRef<LooseScrollView | null>(null);
    const attachmentRef = useRef<{ detach: () => void } | undefined>(undefined);
    const targetRef = useRef<unknown>(undefined);
    const generationRef = useRef(0);
    const isNativeSticky = stickyHeaderIndices?.some((index) => index >= 0 && index < dataLength);
    const detach = useCallback(() => {
        generationRef.current++;
        attachmentRef.current?.detach();
        attachmentRef.current = undefined;
        targetRef.current = undefined;
    }, []);
    // Start newly enabled headers at the observed position in their first commit.
    // The previous native value may have been detached while headers were off.
    const driver = useMemo(() => {
        const state = ctx.state;
        const { lastNativeScroll } = state;
        if (!isNativeSticky || lastNativeScroll === undefined) return ctx.animatedScrollY;
        return createAnimatedValue(
            horizontal
                ? toNativeHorizontalOffset(state, lastNativeScroll, state.nativeScrollGeometry?.content)
                : lastNativeScroll,
        );
    }, [ctx, horizontal, isNativeSticky]);

    const attachRef = useLatestRef((target?: ReturnType<LooseScrollView["getScrollableNode"]>) => {
        detach();
        const nativeTarget = isNativeSticky ? (target ?? viewRef.current?.getScrollableNode()) : undefined;
        if (nativeTarget != null) {
            attachmentRef.current = nativeAnimated.attachNativeEvent(nativeTarget, "onScroll", [
                {
                    nativeEvent: {
                        contentOffset: { [horizontal ? "x" : "y"]: ctx.animatedScrollY as unknown as Animated.Value },
                    },
                },
            ]);
            targetRef.current = nativeTarget;
        }
    });
    const onRef = useCallback(
        (view: LooseScrollView | null) => {
            detach();
            viewRef.current = view;
            if (view) {
                const generation = generationRef.current;
                // A custom scroller can replace its native view in a child-only
                // commit. Bind after Animated's old children finish detaching.
                queueMicrotask(() => {
                    if (generation === generationRef.current) {
                        attachRef.current();
                    }
                });
            }
        },
        [attachRef, detach],
    );
    const ref = useCombinedRef(onRef, refScrollView);

    // Animated.event on Animated.ScrollView adds a JS value listener whose
    // removal races native observer cleanup on iOS. Sticky transforms only need
    // the native event connection. Removing the last header can recreate the
    // native node. Rebind before the parent can start a scroll in layout.
    useLayoutEffect(() => {
        ctx.animatedScrollY = driver;
        attachRef.current();
        return detach;
    });

    // With no JS value listener, the JS copy of the offset stays stale, and Fabric
    // writes the transform it derives into the shadow tree when a scroll ends. Copy
    // the settled offset once so measure() reports pinned headers, as 3.7.2 did.
    // The setValue fallback also writes the native value, so never apply an offset
    // recorded before the binding changed, and skip settles with no new scroll events.
    useEffect(() => {
        if (!isNativeSticky) return;
        const { scheduledWork } = ctx.state;
        const value = ctx.animatedScrollY as unknown as Animated.Value & {
            __onAnimatedValueUpdateReceived?: (offset: number) => void;
        };
        let pendingOffset: number | undefined;
        // Animated derives a new header's first transform from its JS value, even
        // when the native driver owns scrolling. Only refresh that copy when a
        // header renders. Programmatic jumps own their projected offsets.
        let needsCopy = false;
        if (value.__onAnimatedValueUpdateReceived) {
            ctx.prepareStickyCommit = () => {
                if (needsCopy && pendingOffset !== undefined && !ctx.state.scrollingTo) {
                    value.__onAnimatedValueUpdateReceived?.(pendingOffset);
                    needsCopy = false;
                }
            };
        }
        ctx.onStickyScroll = (offset) => {
            pendingOffset = offset;
            needsCopy = true;
            const target = viewRef.current?.getScrollableNode();
            if (target != null && target !== targetRef.current) {
                // A stable handle can hide a native view swap. Supply the offset missed by the binding.
                attachRef.current(target);
                value.setValue(offset);
            }
        };
        const settle = (offset = pendingOffset) => {
            if (offset === undefined) return;
            pendingOffset = undefined;
            if (value.__onAnimatedValueUpdateReceived) value.__onAnimatedValueUpdateReceived(offset);
            else value.setValue(offset);
            // Re-render sticky headers so a commit writes the settled transform.
            set$(ctx, Signal.stickySettle, (peek$(ctx, Signal.stickySettle) ?? 0) + 1);
        };
        // Only sync the JS copy for instant jumps. A queued native write could overwrite a newer gesture.
        if (value.__onAnimatedValueUpdateReceived) ctx.syncStickyOffset = settle;
        // A fling release clears isScrollActive just before momentum begins; wait for it.
        // Scrolling again cancels the wait, so the settle only runs while inactive.
        const unlisten = listen$(ctx, "isScrollActive", (active) => {
            if (active) scheduledWork.cancel(WorkKey.stickySettle);
            else scheduledWork.timeout(settle, USER_MOMENTUM_WAIT_TIMEOUT_MS, WorkKey.stickySettle);
        });
        return () => {
            ctx.prepareStickyCommit = undefined;
            ctx.syncStickyOffset = undefined;
            unlisten();
            scheduledWork.cancel(WorkKey.stickySettle);
            ctx.onStickyScroll = undefined;
        };
    }, [attachRef, ctx, horizontal, isNativeSticky]);

    // Android scrollTo posts a redraw for the next frame, but native Animated moves
    // the sticky child immediately. RN's edge-length setter invalidates the parent
    // synchronously. Bind its default (no fade) to the same event as the transform.
    const scrollViewProps = useMemo(() => {
        if (Platform.OS !== "android" || !isNativeSticky || customScrollView) return;
        const offset = driver as unknown as Animated.Value;
        return { fadingEdgeLength: offset.interpolate({ inputRange: [0, 1], outputRange: [0, 0] }) };
    }, [customScrollView, driver, isNativeSticky]);

    return { ...scrollViewProps, animatedScrollY: driver, onScroll, refScrollView: ref };
}
