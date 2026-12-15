/**
 * iOS WebKit can apply an overflow scrollBy twice (WebKit 307600) or apply the fraction a frame
 * late. Both break the immediate offset read used to carry rounding into the next adjustment.
 * Keep native relative scrolling elsewhere so it includes momentum the main thread hasn't seen.
 */
export function scrollElementBy(element: HTMLElement, left: number, top: number) {
    const doc = element.ownerDocument;
    if (element !== doc?.scrollingElement && doc?.defaultView?.CSS?.supports("-webkit-touch-callout", "none")) {
        element.scrollTo({ behavior: "auto", left: element.scrollLeft + left, top: element.scrollTop + top });
        return;
    }
    element.scrollBy({ behavior: "auto", left, top });
}
