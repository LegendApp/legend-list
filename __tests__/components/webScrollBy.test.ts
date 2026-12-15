import { describe, expect, it, mock } from "bun:test";

import "../setup";

import { scrollElementBy } from "../../src/components/webScrollBy";

function createScroller(isIOS: boolean, isPage = false) {
    const ownerDocument = {
        defaultView: {
            CSS: {
                supports: (property: string, value: string) =>
                    isIOS && property === "-webkit-touch-callout" && value === "none",
            },
        },
        scrollingElement: null as HTMLElement | null,
    };
    // Only the scroll methods and offsets are needed to exercise the DOM adapter.
    const element = {
        ownerDocument,
        scrollBy: mock(() => {}),
        scrollLeft: 5,
        scrollTo: mock(() => {}),
        scrollTop: 100,
    } as unknown as HTMLElement;
    if (isPage) ownerDocument.scrollingElement = element;
    return element;
}

describe("scrollElementBy", () => {
    it("applies a whole-pixel correction once on iOS, even before the first frame", () => {
        const element = createScroller(true);

        scrollElementBy(element, 0, 300);

        expect(element.scrollTo).toHaveBeenCalledWith({ behavior: "auto", left: 5, top: 400 });
        expect(element.scrollBy).not.toHaveBeenCalled();
    });

    it("uses the current overflow offset for each fractional iOS correction", () => {
        const element = createScroller(true);
        scrollElementBy(element, 0, 10.5);
        element.scrollTop = 113;

        scrollElementBy(element, -2.5, -0.5);

        expect(element.scrollTo).toHaveBeenNthCalledWith(1, { behavior: "auto", left: 5, top: 110.5 });
        expect(element.scrollTo).toHaveBeenNthCalledWith(2, { behavior: "auto", left: 2.5, top: 112.5 });
        expect(element.scrollBy).not.toHaveBeenCalled();
    });

    it("keeps relative scrolling for the iOS page and other browsers", () => {
        for (const element of [createScroller(true, true), createScroller(false)]) {
            scrollElementBy(element, 3, 4);

            expect(element.scrollBy).toHaveBeenCalledWith({ behavior: "auto", left: 3, top: 4 });
            expect(element.scrollTo).not.toHaveBeenCalled();
        }
    });
});
