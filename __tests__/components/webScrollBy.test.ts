import { afterEach, beforeEach, describe, expect, it, mock } from "bun:test";

import "../setup";

import { probeScrollBy, resetScrollByProbeForTests, scrollElementBy } from "../../src/components/webScrollBy";

type FakeElement = {
    children: FakeElement[];
    listeners: Array<() => void>;
    scrollLeft: number;
    scrollTop: number;
    style: Record<string, string>;
    addEventListener(type: string, listener: () => void): void;
    appendChild(child: FakeElement): FakeElement;
    remove(): void;
    scrollBy(x: number, y: number): void;
    setAttribute(): void;
};

/** Stands in for a browser that moves an element once or twice per `scrollBy`, as iOS 26 WebKit does. */
function installFakeDocument({ appliesScrollByTwice }: { appliesScrollByTwice: boolean }) {
    const body = { appendChild: (child: FakeElement) => body.children.push(child), children: [] as FakeElement[] };
    const createElement = (): FakeElement => {
        const element: FakeElement = {
            addEventListener: (_type, listener) => element.listeners.push(listener),
            appendChild: (child) => {
                element.children.push(child);
                return child;
            },
            children: [],
            listeners: [],
            remove: () => body.children.splice(body.children.indexOf(element), 1),
            scrollBy: (_x, y) => {
                const moves = appliesScrollByTwice ? 2 : 1;
                for (let move = 0; move < moves; move++) {
                    element.scrollTop += y;
                    for (const listener of element.listeners) listener();
                }
            },
            scrollLeft: 0,
            scrollTop: 0,
            setAttribute: () => {},
            style: {},
        };
        return element;
    };
    const scrollingElement = { scrollBy: mock(() => {}), scrollTo: mock(() => {}) };
    (globalThis as any).document = { body, createElement, scrollingElement };
    return { body, scrollingElement };
}

function createScroller(ownerDocument?: unknown) {
    return {
        ownerDocument,
        scrollBy: mock(() => {}),
        scrollLeft: 5,
        scrollTo: mock(() => {}),
        scrollTop: 100,
    } as unknown as HTMLElement;
}

describe("scrollElementBy", () => {
    const originalDocument = (globalThis as any).document;

    beforeEach(() => {
        resetScrollByProbeForTests();
    });

    afterEach(() => {
        (globalThis as any).document = originalDocument;
        resetScrollByProbeForTests();
    });

    it("scrolls the DOM element by the distance before the browser has been probed", () => {
        const scroller = createScroller();

        scrollElementBy(scroller, 3, 4);

        expect(scroller.scrollBy).toHaveBeenCalledWith({ behavior: "auto", left: 3, top: 4 });
        expect(scroller.scrollTo).not.toHaveBeenCalled();
    });

    it("scrolls to the absolute offset in a browser that applies scrollBy twice", () => {
        const { body } = installFakeDocument({ appliesScrollByTwice: true });
        const scroller = createScroller();

        probeScrollBy();
        scrollElementBy(scroller, 0, 300);

        expect(scroller.scrollTo).toHaveBeenCalledWith({ behavior: "auto", left: 5, top: 400 });
        expect(scroller.scrollBy).not.toHaveBeenCalled();
        expect(body.children).toHaveLength(0);
    });

    it("keeps scrollBy in a browser that applies it once", () => {
        installFakeDocument({ appliesScrollByTwice: false });
        const scroller = createScroller();

        probeScrollBy();
        scrollElementBy(scroller, 0, 300);

        expect(scroller.scrollBy).toHaveBeenCalledWith({ behavior: "auto", left: 0, top: 300 });
        expect(scroller.scrollTo).not.toHaveBeenCalled();
    });

    it("keeps scrollBy for the page scroller, which iOS WebKit scrolls once", () => {
        const { scrollingElement } = installFakeDocument({ appliesScrollByTwice: true });
        const pageScroller = scrollingElement as unknown as HTMLElement;
        Object.assign(pageScroller, { ownerDocument: (globalThis as any).document, scrollLeft: 0, scrollTop: 0 });

        probeScrollBy();
        scrollElementBy(pageScroller, 0, 300);

        expect(pageScroller.scrollBy).toHaveBeenCalledWith({ behavior: "auto", left: 0, top: 300 });
        expect(pageScroller.scrollTo).not.toHaveBeenCalled();
    });

    it("probes the browser once per page", () => {
        const { body } = installFakeDocument({ appliesScrollByTwice: false });

        probeScrollBy();
        probeScrollBy();

        expect(body.children).toHaveLength(1);
    });
});
