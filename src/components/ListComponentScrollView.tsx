// biome-ignore lint/style/useImportType: Leaving this out makes it crash in some environments
import * as React from "react";
import {
    type CSSProperties,
    forwardRef,
    type HTMLAttributes,
    type ReactElement,
    type ReactNode,
    useCallback,
    useEffect,
    useImperativeHandle,
    useLayoutEffect,
    useRef,
} from "react";

import { devChecks } from "@/components/useDevChecks";
import { interruptUserScroll } from "@/core/cancelScroll";
import { clearInitialScrollAnchor } from "@/core/finishInitialScroll";
import { rearmEndFollowIfSettled } from "@/core/finishMaintainScrollAtEnd";
import { getDataLength } from "@/core/IndexedData";
import {
    beginNativeScrollToStart,
    cancelNativeScrollToStart,
    hasNativeScrollToStart,
} from "@/core/nativeScrollToStart";
import { useLatestRef } from "@/hooks/useLatestRef";
import type { LayoutRectangle, NativeSyntheticEvent } from "@/platform/platform-types";
import { StyleSheet } from "@/platform/StyleSheet";
import { listen$, peek$, useSelector$, useStateContext } from "@/state/state";
import type { InternalState } from "@/types.internal";
import { hasActiveInitialScroll } from "@/utils/hasActiveInitialScroll";
import { isInMVCPActiveMode } from "@/utils/isInMVCPActiveMode";
import { getNativeHorizontalRTLScrollType, isHorizontalRTL, peekLogicalHorizontalOffset } from "@/utils/rtl";
import { useRafCoalescer } from "@/utils/useRafCoalescer";
import { getWheelGesture, normalizeWheelDelta, type WheelGesture } from "@/utils/wheelGesture";
import { observeScrollLayout } from "./observeScrollLayout";
import {
    LEGEND_LIST_CONTENT_CONTAINER_CLASS,
    LEGEND_LIST_SCROLLBAR_X_HIDDEN_CLASS,
    LEGEND_LIST_SCROLLBAR_Y_HIDDEN_CLASS,
} from "./webConstants";
import {
    clampOffset,
    getContentSize,
    getElementScrollPosition,
    getLayoutMeasurement,
    getLayoutRectangle,
    getMaxOffset,
    getScrollContentSize,
    getScrollPosition,
    isWindowTarget,
    ownsScrollInput,
    resolveExternalScrollOffset,
    resolveScrollableNode,
    resolveScrollEventTarget,
    type ScrollEventTarget,
} from "./webScrollUtils";

export type LayoutChangeEvent = NativeSyntheticEvent<{ layout: LayoutRectangle }>;

export interface ScrollViewMethods {
    getBoundingClientRect(): DOMRect | null | undefined;
    getCurrentScrollOffset(): number;
    getRawScrollOffset(): number;
    getMaxScrollOffset(): number;
    getScrollableNode(): HTMLElement | null;
    getScrollEventTarget(): ScrollEventTarget | null;
    getScrollResponder(): HTMLElement | null;
    isWindowScroll?(): boolean;
    getContentNode?(): HTMLElement | null;
    isScrollInRange?(): boolean;
    scrollBy(x: number, y: number): void;
    scrollTo(options: { x?: number; y?: number; animated?: boolean }): void;
    scrollToEnd(options?: { animated?: boolean }): void;
    scrollToOffset(params: { offset: number; animated?: boolean }): void;
}

export interface ListComponentScrollViewProps {
    listProps?: InternalState["props"];
    className?: string;
    contentContainerClassName?: string;
    horizontal?: boolean;
    contentContainerStyle?: CSSProperties;
    contentOffset?: { x: number; y: number };
    maintainVisibleContentPosition?: { minIndexForVisible: number };
    onScroll?: (event: {
        nativeEvent: {
            contentOffset: { x: number; y: number };
            contentSize: { width: number; height: number };
            layoutMeasurement: { width: number; height: number };
        };
    }) => void;
    onInternalScrollEnd?: () => void;
    onMomentumScrollBegin?: (event: unknown) => void;
    onMomentumScrollEnd?: (event: {
        nativeEvent: {
            contentOffset: { x: number; y: number };
        };
    }) => void;
    snapToOffsets?: number[];
    showsHorizontalScrollIndicator?: boolean;
    showsVerticalScrollIndicator?: boolean;
    refreshControl?: ReactElement;
    children: ReactNode;
    style: CSSProperties;
    useWindowScroll?: boolean;
    scrollElement?: HTMLElement | null;
    onLayout: (event: LayoutChangeEvent) => void;
    onContentSizeChange?: (width: number, height: number) => void;
}

interface ExtraPropsFromRN {
    contentInset?: { bottom?: number; left?: number; right?: number; top?: number };
    scrollEventThrottle?: number;
    ScrollComponent?: React.ComponentType<unknown>;
    testID?: string;
}

// React Native ScrollView/View props that have no DOM equivalent. Code shared with native often passes them,
// and forwarding them to the div makes React warn about unknown DOM props.
const NATIVE_ONLY_SCROLL_VIEW_PROPS = new Set([
    "alwaysBounceHorizontal",
    "alwaysBounceVertical",
    "automaticallyAdjustContentInsets",
    "automaticallyAdjustKeyboardInsets",
    "automaticallyAdjustsScrollIndicatorInsets",
    "bounces",
    "bouncesZoom",
    "canCancelContentTouches",
    "centerContent",
    "collapsable",
    "contentInsetAdjustmentBehavior",
    "decelerationRate",
    "directionalLockEnabled",
    "disableIntervalMomentum",
    "disableScrollViewPanResponder",
    "endFillColor",
    "fadingEdgeLength",
    "indicatorStyle",
    "invertStickyHeaders",
    "keyboardDismissMode",
    "keyboardShouldPersistTaps",
    "maximumZoomScale",
    "minimumZoomScale",
    "needsOffscreenAlphaCompositing",
    "nestedScrollEnabled",
    "onContentSizeChange",
    "onScrollBeginDrag",
    "onScrollEndDrag",
    "onScrollToTop",
    "overScrollMode",
    "pagingEnabled",
    "persistentScrollbar",
    "pinchGestureEnabled",
    "removeClippedSubviews",
    "renderToHardwareTextureAndroid",
    "scrollIndicatorInsets",
    "scrollPerfTag",
    "scrollToOverflowEnabled",
    "scrollsToTop",
    "shouldRasterizeIOS",
    "snapToAlignment",
    "snapToEnd",
    "snapToInterval",
    "snapToStart",
    "StickyHeaderComponent",
    "stickyHeaderHiddenOnScroll",
    "zoomScale",
]);

function omitNativeOnlyProps(props: Record<string, unknown>): Record<string, unknown> {
    const domProps: Record<string, unknown> = {};
    for (const key in props) {
        if (!NATIVE_ONLY_SCROLL_VIEW_PROPS.has(key)) {
            domProps[key] = props[key];
        }
    }
    return domProps;
}

const SCROLLBAR_HIDDEN_STYLE_ID = "legend-list-scrollbar-axis-hidden-style";
const SCROLL_END_FALLBACK_MS = 200;
const WHEEL_PASSIVE_RESTORE_MS = 1000;
const SCROLLBAR_HIDDEN_STYLE = `.${LEGEND_LIST_SCROLLBAR_Y_HIDDEN_CLASS}::-webkit-scrollbar:vertical{width:0;display:none;}.${LEGEND_LIST_SCROLLBAR_X_HIDDEN_CLASS}::-webkit-scrollbar:horizontal{height:0;display:none;}`;

function ensureScrollbarHiddenStyle() {
    if (typeof document === "undefined" || document.getElementById(SCROLLBAR_HIDDEN_STYLE_ID)) {
        return;
    }

    const styleElement = document.createElement("style");
    styleElement.id = SCROLLBAR_HIDDEN_STYLE_ID;
    styleElement.textContent = SCROLLBAR_HIDDEN_STYLE;
    document.head.appendChild(styleElement);
}

function getFiniteSnapOffsets(snapToOffsets: number[] | undefined): number[] {
    if (!snapToOffsets?.length) {
        return [];
    }

    const snapOffsets: number[] = [];
    const seen = new Set<number>();
    for (const offset of snapToOffsets) {
        if (Number.isFinite(offset) && !seen.has(offset)) {
            seen.add(offset);
            snapOffsets.push(offset);
        }
    }
    return snapOffsets;
}

function getSnapAnchorStyle(offset: number, horizontal: boolean): CSSProperties {
    return {
        height: horizontal ? "100%" : 1,
        left: horizontal ? offset : 0,
        pointerEvents: "none",
        position: "absolute",
        scrollSnapAlign: "start",
        top: horizontal ? 0 : offset,
        width: horizontal ? 1 : "100%",
    };
}

// biome-ignore lint/nursery/noShadow: const function name shadowing is intentional
export const ListComponentScrollView = /* @__PURE__ */ forwardRef(function ListComponentScrollView(
    {
        children,
        style,
        contentContainerClassName,
        contentContainerStyle,
        horizontal = false,
        contentOffset,
        maintainVisibleContentPosition,
        listProps,
        onScroll,
        onInternalScrollEnd,
        onMomentumScrollBegin: _onMomentumScrollBegin,
        onMomentumScrollEnd: _onMomentumScrollEnd,
        showsHorizontalScrollIndicator = true,
        showsVerticalScrollIndicator = true,
        refreshControl,
        useWindowScroll = false,
        scrollElement: externalScrollElement,
        onLayout,
        onContentSizeChange,
        ...props
    }: ListComponentScrollViewProps,
    ref: React.Ref<HTMLDivElement>,
) {
    const ctx = useStateContext();
    const anchoredEndSpaceSize = useSelector$("anchoredEndSpaceSize");
    const scrollRef = useRef<HTMLDivElement>(null);
    const contentRef = useRef<HTMLDivElement>(null);
    const externalTarget =
        externalScrollElement === undefined && useWindowScroll
            ? typeof window === "undefined"
                ? null
                : window
            : externalScrollElement;
    const isWindowScroll = isWindowTarget(externalTarget);
    const isExternalScroll = externalTarget !== undefined;
    const getScrollTarget = useCallback(
        () => resolveScrollEventTarget(scrollRef.current, externalTarget),
        [externalTarget],
    );

    const getMaxScrollOffset = useCallback(() => {
        const scrollElement = scrollRef.current;
        const contentSize = getScrollContentSize(scrollElement, contentRef.current, externalTarget);
        const layoutMeasurement = getLayoutMeasurement(scrollElement, externalTarget, horizontal);
        return getMaxOffset(contentSize, layoutMeasurement, horizontal);
    }, [externalTarget, horizontal]);

    const getExternalListPosition = useCallback(
        () =>
            getElementScrollPosition(
                scrollRef.current,
                externalTarget,
                horizontal && isHorizontalRTL(ctx.state) && getNativeHorizontalRTLScrollType(ctx.state) === "negative",
            ),
        [ctx, externalTarget, horizontal],
    );

    const getRawScrollOffset = useCallback(() => {
        const element = scrollRef.current;
        if (isExternalScroll) {
            const scroll = getScrollPosition(externalTarget);
            const listPos = getExternalListPosition();
            return horizontal ? scroll.x - listPos.left : scroll.y - listPos.top;
        }
        return (horizontal ? element?.scrollLeft : element?.scrollTop) ?? 0;
    }, [externalTarget, getExternalListPosition, horizontal, isExternalScroll]);

    const clampScrollOffset = useCallback(
        (offset: number) => {
            const maxOffset = getMaxScrollOffset();
            return horizontal &&
                isHorizontalRTL(ctx.state) &&
                getNativeHorizontalRTLScrollType(ctx.state) === "negative"
                ? -clampOffset(-offset, maxOffset)
                : clampOffset(offset, maxOffset);
        },
        [ctx, getMaxScrollOffset, horizontal],
    );

    const isScrollInRange = useCallback(() => {
        if (!isExternalScroll) return true;
        const offset = getRawScrollOffset();
        return Math.abs(offset - clampScrollOffset(offset)) <= 1;
    }, [clampScrollOffset, getRawScrollOffset, isExternalScroll]);

    const getCurrentScrollOffset = useCallback(() => {
        const offset = getRawScrollOffset();
        return isExternalScroll ? clampScrollOffset(offset) : offset;
    }, [clampScrollOffset, getRawScrollOffset, isExternalScroll]);

    const scrollToLocalOffset = useCallback(
        (offset: number, animated: boolean) => {
            const target = getScrollTarget();
            if (!target || typeof target.scrollTo !== "function") {
                return;
            }

            const behavior = animated ? "smooth" : "instant";
            const options: ScrollToOptions = { behavior };

            if (isExternalScroll) {
                const scroll = getScrollPosition(externalTarget);
                const listPos = getExternalListPosition();
                const { left, top } = resolveExternalScrollOffset({
                    clampedOffset: clampScrollOffset(offset),
                    horizontal,
                    listPos,
                    scroll,
                });
                options.left = left;
                options.top = top;
            } else {
                const maxOffset = getMaxScrollOffset();
                if (horizontal) {
                    // RTL scrollers with the negative scrollLeft convention take offsets in [-max, 0].
                    options.left = offset < 0 ? -clampOffset(-offset, maxOffset) : clampOffset(offset, maxOffset);
                } else {
                    options.top = clampOffset(offset, maxOffset);
                }
            }

            target.scrollTo(options);
        },
        [
            clampScrollOffset,
            externalTarget,
            getExternalListPosition,
            getMaxScrollOffset,
            getScrollTarget,
            horizontal,
            isExternalScroll,
        ],
    );

    useImperativeHandle(ref, () => {
        const api: ScrollViewMethods = {
            getBoundingClientRect: () => scrollRef.current?.getBoundingClientRect(),
            getContentNode: () => contentRef.current,
            getCurrentScrollOffset,
            getMaxScrollOffset,
            getRawScrollOffset,
            getScrollableNode: () => resolveScrollableNode(scrollRef.current, externalTarget),
            getScrollEventTarget: getScrollTarget,
            getScrollResponder: () => resolveScrollableNode(scrollRef.current, externalTarget),
            isScrollInRange,
            isWindowScroll: () => isWindowScroll,
            scrollBy: (x: number, y: number) => {
                const target = getScrollTarget();
                if (!target || typeof target.scrollBy !== "function") {
                    return;
                }
                target.scrollBy({ behavior: "auto", left: x, top: y });
            },
            scrollTo: (options: { x?: number; y?: number; animated?: boolean }) => {
                const { x = 0, y = 0, animated = true } = options;
                scrollToLocalOffset(horizontal ? x : y, animated);
            },
            scrollToEnd: (options: { animated?: boolean } = {}) => {
                const { animated = true } = options;
                const endOffset = getMaxScrollOffset();
                scrollToLocalOffset(endOffset, animated);
            },
            scrollToOffset: (params: { offset: number; animated?: boolean }) => {
                const { offset, animated = true } = params;
                scrollToLocalOffset(offset, animated);
            },
        };
        return api as unknown as HTMLDivElement & ScrollViewMethods;
    }, [
        externalTarget,
        getCurrentScrollOffset,
        getRawScrollOffset,
        getMaxScrollOffset,
        isScrollInRange,
        getScrollTarget,
        horizontal,
        isWindowScroll,
        scrollToLocalOffset,
    ]);

    // DOM scroll events can fire multiple times inside one paint. Coalesce them into a single
    // RN-shaped event per frame so downstream scroll bookkeeping sees stable measurements.
    const emitScroll = useCallback(() => {
        if (!onScroll || !scrollRef.current) {
            return;
        }

        const contentSize = getContentSize(contentRef.current);
        const layoutMeasurement = getLayoutMeasurement(scrollRef.current, externalTarget, horizontal);
        // Preserve the owner's position before/after this list for viewport calculations.
        // Imperative scroll targets still use the clamped list-local offset.
        const offset = getRawScrollOffset();

        const scrollEvent = {
            nativeEvent: {
                contentOffset: {
                    x: horizontal ? offset : 0,
                    y: horizontal ? 0 : offset,
                },
                contentSize: {
                    height: contentSize.height,
                    width: contentSize.width,
                },
                layoutMeasurement: {
                    height: layoutMeasurement.height,
                    width: layoutMeasurement.width,
                },
            },
        };

        onScroll(scrollEvent);
    }, [externalTarget, getRawScrollOffset, horizontal, onScroll]);

    const scrollEventCoalescer = useRafCoalescer(emitScroll);
    const scrollEndFallbackRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

    const emitScrollEnd = useCallback(() => {
        const timeout = scrollEndFallbackRef.current;
        if (timeout !== undefined) {
            clearTimeout(timeout);
            scrollEndFallbackRef.current = undefined;
        }
        scrollEventCoalescer.flush();
        onInternalScrollEnd?.();
    }, [onInternalScrollEnd, scrollEventCoalescer]);

    const handleScroll = useCallback(
        (_event: Event) => {
            if (!onScroll) {
                return;
            }

            const state = ctx.state;
            if (
                !hasActiveInitialScroll(state) &&
                !state.scrollingTo &&
                (state.maintainingScrollAtEnd || state.pendingMaintainScrollAtEnd)
            ) {
                const maxOffset = getMaxScrollOffset();
                if (
                    peekLogicalHorizontalOffset(state, getCurrentScrollOffset(), maxOffset) <
                    clampOffset(state.scroll, maxOffset) - 1
                ) {
                    interruptUserScroll(ctx);
                }
            }
            const shouldFlushImmediately =
                !!state?.scrollingTo ||
                (!!state?.initialScroll && !state.didFinishInitialScroll) ||
                (!!state && isInMVCPActiveMode(state));
            if (shouldFlushImmediately) {
                scrollEventCoalescer.flush();
            } else {
                scrollEventCoalescer.schedule();
            }

            if (onInternalScrollEnd) {
                const timeout = scrollEndFallbackRef.current;
                if (timeout !== undefined) {
                    clearTimeout(timeout);
                }
                scrollEndFallbackRef.current = setTimeout(emitScrollEnd, SCROLL_END_FALLBACK_MS);
            }
        },
        [
            ctx,
            emitScrollEnd,
            getCurrentScrollOffset,
            getMaxScrollOffset,
            onInternalScrollEnd,
            onScroll,
            scrollEventCoalescer,
        ],
    );

    useLayoutEffect(() => {
        const target = getScrollTarget();
        if (!target) return;
        target.addEventListener("scroll", handleScroll, { passive: true });
        if ("onscrollend" in target) target.addEventListener("scrollend", emitScrollEnd);
        return () => {
            target.removeEventListener("scroll", handleScroll);
            target.removeEventListener("scrollend", emitScrollEnd);
            const timeout = scrollEndFallbackRef.current;
            if (timeout !== undefined) {
                clearTimeout(timeout);
                scrollEndFallbackRef.current = undefined;
            }
            scrollEventCoalescer.cancel();
        };
    }, [emitScrollEnd, getScrollTarget, handleScroll, scrollEventCoalescer]);

    useEffect(() => {
        const target = getScrollTarget();
        if (!target) return;
        const isExplicitNavigation = () => {
            const state = ctx.state;
            const initial = state.initialScroll;
            if (hasActiveInitialScroll(state)) {
                return !(initial?.viewPosition === 1 && initial.index === getDataLength(state) - 1);
            }
            return !!(
                (state.scrollingTo &&
                    !state.scrollingTo.isInitialScroll &&
                    (!state.scrollingTo.isScrollToEnd || (state.scrollRequest && !state.maintainingScrollAtEnd))) ||
                (state.endFollowInterrupted && state.scrollRequest)
            );
        };
        const wheelAnimations = new WeakMap<Event, { explicit: boolean }>();
        const captureWheel = (event: Event) => {
            if (ctx.state.scrollingTo?.animated) {
                wheelAnimations.set(event, {
                    explicit: isExplicitNavigation(),
                });
            }
        };
        const acceptInput = (
            event: Event,
            direction: number,
            isNew = true,
            keepsExplicitOwner = false,
            isWheel = false,
        ) => {
            const state = ctx.state;
            const isScrollToStart = !horizontal && (event as KeyboardEvent).key === "Home";
            const captured = isWheel ? wheelAnimations.get(event) : undefined;
            if (
                !captured &&
                !state.props.onUserScroll &&
                !state.props.maintainScrollAtEnd &&
                !state.maintainingScrollAtEnd &&
                !state.pendingMaintainScrollAtEnd &&
                !state.scrollingTo &&
                !state.scrollRequest &&
                !state.initialScrollAnchor &&
                !hasNativeScrollToStart(ctx) &&
                !isScrollToStart &&
                !hasActiveInitialScroll(state)
            ) {
                return false;
            }
            const explicit = captured?.explicit ?? isExplicitNavigation();
            if (
                direction > 0 &&
                !explicit &&
                !state.initialScrollAnchor &&
                !hasNativeScrollToStart(ctx) &&
                !(isNew && state.props.onUserScroll)
            )
                return false;
            const node = resolveScrollableNode(scrollRef.current, externalTarget);
            const maxOffset = getMaxScrollOffset();
            const offset = peekLogicalHorizontalOffset(state, getCurrentScrollOffset(), maxOffset);
            if (
                !event.defaultPrevented &&
                node &&
                maxOffset > 1 &&
                (explicit || direction === 0 || (direction > 0 ? offset < maxOffset - 1 : offset > 1)) &&
                isScrollInRange()
            ) {
                if (!ownsScrollInput(event.target, node, horizontal, inputDirection(direction))) {
                    if (isWheel && !wheelAccepted) wheelStartedNested = true;
                    return false;
                }
                if (state.initialScrollAnchor) clearInitialScrollAnchor(state);
                // A wheel tail that predates a command keeps its gesture owner.
                // Browsers disagree on whether a wheel that interrupts a smooth scroll still applies natively
                // (Chromium drops it, WebKit and Firefox apply it), so the stop write applies it and the native
                // scroll is cancelled. A non-cancelable wheel still applies natively, so stop at the observed
                // offset without adding its delta again.
                if (explicit ? !keepsExplicitOwner : direction <= 0) {
                    const delta = isWheel && event.cancelable ? direction : 0;
                    // A descendant may cancel the animation before bubbling. Preserve its wheel delta,
                    // but only after that descendant has had the opportunity to consume the event.
                    const cancelledAnimationOffset =
                        captured && !state.scrollingTo && !state.scrollRequest?.waiting ? offset : undefined;
                    const appliedDelta =
                        cancelledAnimationOffset === undefined
                            ? interruptUserScroll(ctx, delta)
                            : interruptUserScroll(ctx, delta, cancelledAnimationOffset);
                    if (appliedDelta && event.cancelable) event.preventDefault();
                }
                if (isScrollToStart) beginNativeScrollToStart(ctx);
                else cancelNativeScrollToStart(ctx);
                if (isNew) state.props.onUserScroll?.();
                return true;
            }
            return false;
        };
        let wheelGesture: WheelGesture | undefined;
        let wheelAccepted = false;
        let wheelStartedNested = false;
        const inputDirection = (delta: number) =>
            isHorizontalRTL(ctx.state) && getNativeHorizontalRTLScrollType(ctx.state) !== "normal" ? -delta : delta;
        const onWheel = (nativeEvent: Event) => {
            const event = nativeEvent as WheelEvent;
            const delta = normalizeWheelDelta(
                horizontal ? event.deltaX || (event.shiftKey ? event.deltaY : 0) : event.deltaY,
                event.deltaMode,
                ctx.state.scrollLength,
            );
            if (delta !== 0 && !event.ctrlKey && !event.defaultPrevented) {
                wheelGesture = getWheelGesture(
                    wheelGesture,
                    delta,
                    event.timeStamp,
                    (event as WheelEvent & { momentum?: boolean }).momentum,
                );
                if (wheelGesture.isNew) {
                    wheelAccepted = false;
                    wheelStartedNested = false;
                }
                wheelAccepted =
                    acceptInput(
                        event,
                        inputDirection(delta),
                        !wheelAccepted,
                        !wheelGesture.isNew && (!wheelStartedNested || wheelAccepted),
                        true,
                    ) || wheelAccepted;
            }
        };
        let lastTouch: number | undefined;
        let touchAccepted = false;
        const onTouchStart = (nativeEvent: Event) => {
            const touch = (nativeEvent as TouchEvent).touches[0];
            lastTouch = touch ? (horizontal ? touch.clientX : touch.clientY) : undefined;
            touchAccepted = false;
            if (lastTouch !== undefined && isExplicitNavigation()) acceptInput(nativeEvent, 0, false);
        };
        const onTouchMove = (nativeEvent: Event) => {
            const touch = (nativeEvent as TouchEvent).touches[0];
            if (!touch) return;
            const position = horizontal ? touch.clientX : touch.clientY;
            if (lastTouch !== undefined && position !== lastTouch)
                touchAccepted =
                    acceptInput(nativeEvent, inputDirection(lastTouch - position), !touchAccepted) || touchAccepted;
            lastTouch = position;
        };
        const onKeyDown = (nativeEvent: Event) => {
            const event = nativeEvent as KeyboardEvent;
            const element = event.target as HTMLElement | null;
            if (
                event.repeat ||
                event.defaultPrevented ||
                element?.isContentEditable ||
                element?.closest?.(
                    "input, textarea, select, button, a, summary, [role=button], [role=checkbox], [role=radio], [role=menu], [role=menuitem], [role=listbox], [role=combobox], [role=slider], [role=tab], [role=tree]",
                )
            )
                return;
            // Page, Home/End and Space keys scroll the block axis, which a horizontal list does not own.
            // Alt/Cmd+Left/Right navigate history instead of scrolling.
            if (horizontal) {
                if ((event.key === "ArrowLeft" || event.key === "ArrowRight") && !event.altKey && !event.metaKey)
                    acceptInput(event, inputDirection(event.key === "ArrowLeft" ? -1 : 1));
            } else if (
                event.key === "ArrowUp" ||
                event.key === "PageUp" ||
                event.key === "Home" ||
                (event.key === " " && event.shiftKey)
            )
                acceptInput(event, -1);
            else if (event.key === "ArrowDown" || event.key === "PageDown" || event.key === "End" || event.key === " ")
                acceptInput(event, 1);
        };
        let scrollbarPressOffset: number | undefined;
        const onPointerDown = (nativeEvent: Event) => {
            scrollbarPressOffset = undefined;
            const event = nativeEvent as PointerEvent;
            const element = resolveScrollableNode(scrollRef.current, externalTarget);
            if (event.target !== element || !element || event.pointerType === "touch") return;
            const rect = element.getBoundingClientRect();
            const border = getComputedStyle(element);
            const inGutter = horizontal
                ? event.clientY >= rect.top + element.clientTop + element.clientHeight &&
                  event.clientY < rect.top + element.offsetHeight - (Number.parseFloat(border.borderBottomWidth) || 0)
                : (event.clientX >= rect.left + (Number.parseFloat(border.borderLeftWidth) || 0) &&
                      event.clientX < rect.left + element.clientLeft) ||
                  (event.clientX >= rect.left + element.clientLeft + element.clientWidth &&
                      event.clientX <
                          rect.left + element.offsetWidth - (Number.parseFloat(border.borderRightWidth) || 0));
            if (inGutter) {
                const explicit = isExplicitNavigation();
                const offset = getCurrentScrollOffset();
                if (acceptInput(event, 0) && !explicit) scrollbarPressOffset = offset;
            }
        };
        const onPointerRelease = () => {
            const offset = scrollbarPressOffset;
            scrollbarPressOffset = undefined;
            if (offset !== undefined && getCurrentScrollOffset() === offset) rearmEndFollowIfSettled(ctx);
        };
        let wheelPassive: boolean | undefined;
        let resetWheelTimer: ReturnType<typeof setTimeout> | undefined;
        const setWheelPassive = (passive: boolean) => {
            if (passive === wheelPassive) return;
            if (wheelPassive !== undefined) target.removeEventListener("wheel", onWheel);
            target.addEventListener("wheel", onWheel, { passive });
            wheelPassive = passive;
        };
        target.addEventListener("wheel", captureWheel, { capture: true, passive: true });
        setWheelPassive(!peek$(ctx, "isScrollActive"));
        const unlistenScrollActive = listen$(ctx, "isScrollActive", (active) => {
            clearTimeout(resetWheelTimer);
            if (active) {
                setWheelPassive(false);
            } else if (!wheelPassive) {
                // Changing the blocking wheel region repaints the scroller in Chromium. Keep it
                // stable across back-to-back scrolls, then restore passive handling after idle.
                resetWheelTimer = setTimeout(() => setWheelPassive(true), WHEEL_PASSIVE_RESTORE_MS);
            }
        });
        target.addEventListener("touchstart", onTouchStart, { passive: true });
        target.addEventListener("touchmove", onTouchMove, { passive: true });
        target.addEventListener("keydown", onKeyDown);
        target.addEventListener("pointerdown", onPointerDown);
        target.addEventListener("pointerup", onPointerRelease);
        target.addEventListener("pointercancel", onPointerRelease);
        return () => {
            unlistenScrollActive();
            if (ctx.state) cancelNativeScrollToStart(ctx);
            clearTimeout(resetWheelTimer);
            target.removeEventListener("wheel", captureWheel, true);
            target.removeEventListener("wheel", onWheel);
            target.removeEventListener("touchstart", onTouchStart);
            target.removeEventListener("touchmove", onTouchMove);
            target.removeEventListener("keydown", onKeyDown);
            target.removeEventListener("pointerdown", onPointerDown);
            target.removeEventListener("pointerup", onPointerRelease);
            target.removeEventListener("pointercancel", onPointerRelease);
        };
    }, [ctx, externalTarget, getCurrentScrollOffset, getMaxScrollOffset, getScrollTarget, horizontal, isScrollInRange]);

    // Set initial scroll offset
    useEffect(() => {
        const doScroll = () => {
            if (contentOffset) {
                scrollToLocalOffset(horizontal ? contentOffset.x || 0 : contentOffset.y || 0, false);
            }
        };
        doScroll();
        const frame = requestAnimationFrame(doScroll);
        return () => cancelAnimationFrame(frame);
    }, [contentOffset?.x, contentOffset?.y, horizontal, scrollToLocalOffset]);

    // The adapter owns layout in both external modes; the list itself is unbounded.
    useLayoutEffect(() => {
        const element = scrollRef.current;
        if (!onLayout || !element) return;
        return observeScrollLayout(element, externalTarget, () => {
            if (isExternalScroll && !ctx.state.lastLayout && !ctx.state.initialScroll) {
                // Seed the first range before layout allocates rows. The list may begin
                // below a header, or entirely outside the owner's viewport.
                ctx.state.scroll = ctx.state.scrollPending = getRawScrollOffset();
            }
            onLayout({ nativeEvent: { layout: getLayoutRectangle(element, externalTarget, horizontal) } });
            if (isExternalScroll) emitScroll();
        });
    }, [ctx, emitScroll, externalTarget, getRawScrollOffset, horizontal, isExternalScroll, onLayout]);

    // The DOM has no content size event, so observe the content element. This observer is separate from the
    // shared row observer because that one batches item size updates, which would still be pending in the callback.
    const onContentSizeChangeRef = useLatestRef(onContentSizeChange);
    const shouldReportContentSize = !!onContentSizeChange;
    useLayoutEffect(() => {
        const content = contentRef.current;
        if (!shouldReportContentSize || !content) return;
        let lastWidth: number | undefined;
        let lastHeight: number | undefined;
        const observer = new ResizeObserver(() => {
            const { width, height } = getContentSize(content);
            if (width !== lastWidth || height !== lastHeight) {
                lastWidth = width;
                lastHeight = height;
                onContentSizeChangeRef.current?.(width, height);
            }
        });
        observer.observe(content, { box: "border-box" });
        if (!horizontal) return () => observer.disconnect();

        // Horizontal children overflow the content element without resizing it, so observe them too.
        const observeChildren = () => {
            for (const child of Array.from(content.children)) {
                observer.observe(child, { box: "border-box" });
            }
        };
        observeChildren();
        const childObserver = new MutationObserver(observeChildren);
        childObserver.observe(content, { childList: true });
        return () => {
            childObserver.disconnect();
            observer.disconnect();
        };
    }, [horizontal, shouldReportContentSize]);

    const hiddenScrollIndicatorClassName =
        !isExternalScroll &&
        (horizontal
            ? !showsHorizontalScrollIndicator && LEGEND_LIST_SCROLLBAR_X_HIDDEN_CLASS
            : !showsVerticalScrollIndicator && LEGEND_LIST_SCROLLBAR_Y_HIDDEN_CLASS);

    useLayoutEffect(() => {
        if (hiddenScrollIndicatorClassName) {
            ensureScrollbarHiddenStyle();
        }
    }, [hiddenScrollIndicatorClassName]);

    const scrollViewStyle: CSSProperties = {
        ...(isExternalScroll
            ? {}
            : {
                  overflow: "auto",
                  overflowX: horizontal ? "auto" : showsHorizontalScrollIndicator ? "auto" : "hidden",
                  overflowY: horizontal ? (showsVerticalScrollIndicator ? "auto" : "hidden") : "auto",
                  WebkitOverflowScrolling: "touch", // iOS momentum scrolling
              }),
        ...StyleSheet.flatten(style),
        ...(maintainVisibleContentPosition
            ? {
                  // Chrome's native scroll anchoring can apply after LegendList's MVCP adjustment,
                  // causing the same header/item-size delta to be compensated twice.
                  overflowAnchor: "none",
              }
            : {}),
    };

    const inputs = listProps ?? ctx.state.props;
    const contentInsetEndAdjustment = Math.max(0, inputs.contentInsetEndAdjustment ?? 0);
    const anchoredEndInset = inputs.anchoredEndSpace && anchoredEndSpaceSize ? anchoredEndSpaceSize : 0;
    const renderedContentInsetEndAdjustment = Math.max(0, contentInsetEndAdjustment - anchoredEndInset);
    const contentInsetEndAdjustmentSpacerStyle: CSSProperties | undefined = renderedContentInsetEndAdjustment
        ? horizontal
            ? { flexShrink: 0, width: renderedContentInsetEndAdjustment }
            : { height: renderedContentInsetEndAdjustment }
        : undefined;
    const contentStyle: CSSProperties = {
        display: horizontal ? "flex" : "block",
        flexDirection: horizontal ? "row" : undefined,
        minHeight: horizontal ? undefined : "100%",
        minWidth: horizontal ? "100%" : undefined,
        ...StyleSheet.flatten(contentContainerStyle),
        ...(maintainVisibleContentPosition
            ? {
                  overflowAnchor: "none",
              }
            : {}),
    };
    const className = contentContainerClassName
        ? `${LEGEND_LIST_CONTENT_CONTAINER_CLASS} ${contentContainerClassName}`
        : LEGEND_LIST_CONTENT_CONTAINER_CLASS;

    const {
        contentContainerClassName: _contentContainerClassName,
        contentInset: _contentInset,
        scrollEventThrottle: _scrollEventThrottle,
        ScrollComponent: _ScrollComponent,
        snapToOffsets,
        className: scrollViewClassNameProp,
        testID,
        ...webProps
    } = props as ListComponentScrollViewProps & ExtraPropsFromRN & HTMLAttributes<HTMLDivElement>;
    const snapOffsets = !isExternalScroll ? getFiniteSnapOffsets(snapToOffsets) : [];
    if (snapOffsets.length > 0) {
        scrollViewStyle.scrollSnapType = horizontal ? "x mandatory" : "y mandatory";
        contentStyle.position = contentStyle.position ?? "relative";
    }
    const scrollViewClassName = hiddenScrollIndicatorClassName
        ? scrollViewClassNameProp
            ? `${scrollViewClassNameProp} ${hiddenScrollIndicatorClassName}`
            : hiddenScrollIndicatorClassName
        : scrollViewClassNameProp;

    devChecks?.gapClasses(contentContainerClassName, scrollViewClassNameProp);

    return (
        <div
            className={scrollViewClassName}
            data-testid={testID}
            // React Native's testID, rendered as react-native-web renders it for every other element
            ref={scrollRef}
            {...(omitNativeOnlyProps(webProps) as HTMLAttributes<HTMLDivElement>)}
            style={scrollViewStyle}
        >
            {refreshControl}
            <div className={className} ref={contentRef} style={contentStyle}>
                {snapOffsets.map((offset) => (
                    <div
                        aria-hidden={true}
                        data-legend-list-snap-anchor={offset}
                        key={`snap-${offset}`}
                        style={getSnapAnchorStyle(offset, horizontal)}
                    />
                ))}
                {children}
                {contentInsetEndAdjustmentSpacerStyle ? (
                    <div aria-hidden={true} style={contentInsetEndAdjustmentSpacerStyle} />
                ) : null}
            </div>
        </div>
    );
});
