import type { LayoutRectangle } from "@/platform/platform-types";

type ScrollPosition = { x: number; y: number };
type ViewSize = { height: number; width: number };
export type ScrollEventTarget = Window | HTMLElement;
// undefined owns its scroll box; null is an external scroller that has not mounted yet.
export type ExternalScrollTarget = ScrollEventTarget | null | undefined;

export function isWindowTarget(target: ExternalScrollTarget): target is Window {
    return typeof window !== "undefined" && target === window;
}

/**
 * iOS WebKit can apply an overflow scrollBy twice (WebKit 307600) or apply the fraction a frame
 * late. Both break the immediate offset read used to carry rounding into the next adjustment.
 * Keep native relative scrolling elsewhere so it includes momentum the main thread hasn't seen.
 */
export function scrollAdjustBy(target: ScrollEventTarget, left: number, top: number, interruptMomentum = false) {
    const doc = !isWindowTarget(target) && target.ownerDocument;
    if (!doc || target === doc.scrollingElement || !doc.defaultView?.CSS?.supports("-webkit-touch-callout", "none")) {
        target.scrollBy({ behavior: "auto", left, top });
        return;
    }

    // Capture the destination before hiding overflow can clamp a rubber-band offset.
    const options = { behavior: "auto" as const, left: target.scrollLeft + left, top: target.scrollTop + top };
    if (!interruptMomentum) {
        target.scrollTo(options);
        return;
    }

    // This also ends an active drag. Otherwise WebKit can restore the pre-prepend
    // offset on the next drag or momentum frame and lose the visible row.
    const overflowY = target.style.overflowY;
    target.style.overflowY = "hidden";
    try {
        void target.offsetHeight;
        target.scrollTo(options);
    } finally {
        target.style.overflowY = overflowY;
    }
}

export function getScrollPosition(target: ExternalScrollTarget): ScrollPosition {
    if (isWindowTarget(target)) {
        return { x: target.scrollX ?? target.pageXOffset ?? 0, y: target.scrollY ?? target.pageYOffset ?? 0 };
    }
    return { x: target?.scrollLeft ?? 0, y: target?.scrollTop ?? 0 };
}

/** Position in the owner's scrollable content, excluding the owner's border. */
export function getElementScrollPosition(element: HTMLElement | null, target: ExternalScrollTarget, rtlStart = false) {
    const rect = element?.getBoundingClientRect();
    const scroll = getScrollPosition(target);
    const parent = target && !isWindowTarget(target) ? target : null;
    const parentRect = parent?.getBoundingClientRect();
    // Negative RTL offsets start at the viewport's right edge, not the list's left edge.
    const startAdjustment = rtlStart
        ? (rect?.width ?? 0) -
          (isWindowTarget(target) ? target.document.documentElement.clientWidth : (parent?.clientWidth ?? 0))
        : 0;
    return {
        left: (rect?.left ?? 0) - (parentRect?.left ?? 0) - (parent?.clientLeft ?? 0) + scroll.x + startAdjustment,
        top: (rect?.top ?? 0) - (parentRect?.top ?? 0) - (parent?.clientTop ?? 0) + scroll.y,
    };
}

export function getContentSize(content: HTMLElement | null): ViewSize {
    return { height: content?.scrollHeight ?? 0, width: content?.scrollWidth ?? 0 };
}

export function getScrollContentSize(
    scrollElement: HTMLElement | null,
    contentElement: HTMLElement | null,
    externalTarget: ExternalScrollTarget,
): ViewSize {
    return getContentSize(externalTarget !== undefined ? contentElement : scrollElement);
}

export function getLayoutMeasurement(
    scrollElement: HTMLElement | null,
    externalTarget: ExternalScrollTarget,
    horizontal: boolean,
): ViewSize {
    if (externalTarget !== undefined) {
        const rect = scrollElement?.getBoundingClientRect();
        const viewport = isWindowTarget(externalTarget)
            ? { height: externalTarget.innerHeight, width: externalTarget.innerWidth }
            : { height: externalTarget?.clientHeight ?? 0, width: externalTarget?.clientWidth ?? 0 };
        return {
            height: horizontal ? (rect?.height ?? scrollElement?.clientHeight ?? 0) : viewport.height,
            width: horizontal ? viewport.width : (rect?.width ?? scrollElement?.clientWidth ?? 0),
        };
    }
    return { height: scrollElement?.clientHeight ?? 0, width: scrollElement?.clientWidth ?? 0 };
}

export function clampOffset(offset: number, maxOffset: number): number {
    return Math.max(0, Math.min(offset, maxOffset));
}

export function getMaxOffset(contentSize: ViewSize, layoutMeasurement: ViewSize, horizontal: boolean): number {
    const axis = horizontal ? "width" : "height";
    return Math.max(0, contentSize[axis] - layoutMeasurement[axis]);
}

export function resolveScrollableNode(
    scrollElement: HTMLElement | null,
    externalTarget: ExternalScrollTarget,
): HTMLElement | null {
    if (isWindowTarget(externalTarget)) {
        return (document.scrollingElement || document.documentElement || document.body) as HTMLElement | null;
    }
    return externalTarget === undefined ? scrollElement : externalTarget;
}

export function resolveScrollEventTarget(
    scrollElement: HTMLElement | null,
    externalTarget: ExternalScrollTarget,
): ScrollEventTarget | null {
    return externalTarget === undefined ? scrollElement : externalTarget;
}

export function getLayoutRectangle(
    element: HTMLElement,
    externalTarget: ExternalScrollTarget,
    horizontal: boolean,
): LayoutRectangle {
    if (externalTarget === undefined) {
        const rect = element.getBoundingClientRect();
        return { height: rect.height, width: rect.width, x: rect.left, y: rect.top };
    }
    const { left, top } = getElementScrollPosition(element, externalTarget);
    const { height, width } = getLayoutMeasurement(element, externalTarget, horizontal);
    return { height, width, x: left, y: top };
}

export function resolveExternalScrollOffset({
    clampedOffset,
    horizontal,
    listPos,
    scroll,
}: {
    clampedOffset: number;
    horizontal: boolean;
    listPos: { left: number; top: number };
    scroll: ScrollPosition;
}) {
    return {
        left: horizontal ? listPos.left + clampedOffset : scroll.x,
        top: horizontal ? scroll.y : listPos.top + clampedOffset,
    };
}

export function ownsScrollInput(target: EventTarget | null, scroller: HTMLElement, horizontal: boolean, direction = 0) {
    let element = target as HTMLElement | null;
    if (element?.nodeType !== 1) element = element?.parentElement ?? null;
    while (element && element !== scroller) {
        const style = getComputedStyle(element);
        const overflow = horizontal ? style.overflowX : style.overflowY;
        if (/auto|scroll|overlay/.test(overflow)) {
            const overscroll = horizontal ? style.overscrollBehaviorX : style.overscrollBehaviorY;
            if (/contain|none/.test(overscroll || style.overscrollBehavior)) return false;
            const size = horizontal
                ? element.scrollWidth - element.clientWidth
                : element.scrollHeight - element.clientHeight;
            const offset = horizontal ? element.scrollLeft + (style.direction === "rtl" ? size : 0) : element.scrollTop;
            if (size > 1 && (direction === 0 || (direction > 0 ? offset < size - 1 : offset > 1))) return false;
        }
        element = element.parentElement;
    }
    return element === scroller;
}
