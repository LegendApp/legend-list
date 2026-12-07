// WebKit on iOS 26 and earlier applies a relative scroll on an overflow scroller twice: the element moves by the
// distance right away and by the same distance again one frame later.
// https://bugs.webkit.org/show_bug.cgi?id=307600
const PROBE_DISTANCE = 10;
// The second move lands a frame after the call, so this leaves a busy page time to report it.
const PROBE_TIMEOUT_MS = 1000;

let hasStartedProbe = false;
let isScrollByDoubled = false;

/**
 * Scrolls an element by a distance. Where the browser applies `scrollBy` twice, it scrolls to the absolute offset
 * instead, which the browser applies once. Other browsers keep `scrollBy`, which applies the distance to the live
 * scroll position, including momentum the main thread has not seen yet.
 */
export function scrollElementBy(element: HTMLElement, left: number, top: number) {
    // The page scroller is not affected, only overflow scrollers.
    const shouldScrollToOffset = isScrollByDoubled && element !== element.ownerDocument?.scrollingElement;
    if (shouldScrollToOffset) {
        element.scrollTo({ behavior: "auto", left: element.scrollLeft + left, top: element.scrollTop + top });
        return;
    }
    element.scrollBy({ behavior: "auto", left, top });
}

/** Checks once per page, with an invisible scroller, whether the browser applies `scrollBy` twice. */
export function probeScrollBy() {
    if (hasStartedProbe || typeof document === "undefined" || !document.body) {
        return;
    }
    hasStartedProbe = true;

    const probe = document.createElement("div");
    probe.setAttribute("aria-hidden", "true");
    probe.style.cssText =
        "position:fixed;top:0;left:0;width:1px;height:1px;overflow:auto;opacity:0;pointer-events:none";
    probe.appendChild(document.createElement("div")).style.height = `${PROBE_DISTANCE * 10}px`;
    document.body.appendChild(probe);

    const timeout = setTimeout(() => probe.remove(), PROBE_TIMEOUT_MS);
    probe.addEventListener(
        "scroll",
        () => {
            if (probe.scrollTop > PROBE_DISTANCE) {
                isScrollByDoubled = true;
                clearTimeout(timeout);
                probe.remove();
            }
        },
        { passive: true },
    );
    probe.scrollBy(0, PROBE_DISTANCE);
}

export function resetScrollByProbeForTests() {
    hasStartedProbe = false;
    isScrollByDoubled = false;
}
