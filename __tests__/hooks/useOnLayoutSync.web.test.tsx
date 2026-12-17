import "../setup";

import * as React from "react";

import { afterEach, describe, expect, it, mock } from "bun:test";
import { setContainerLayoutBaseline } from "../../src/core/containerLayoutBaseline";
import TestRenderer, { act } from "../helpers/testRenderer";

let resizeObserverCallback: ((entry: ResizeObserverEntry) => void) | undefined;
const originalHTMLElement = globalThis.HTMLElement;
const observing = new Set<Element>();

class MockHTMLElement {
    getBoundingClientRect: () => DOMRect;

    constructor(getBoundingClientRect: () => DOMRect) {
        this.getBoundingClientRect = getBoundingClientRect;
    }
}

function createRect(width: number, height: number): DOMRect {
    return {
        bottom: height,
        height,
        left: 0,
        right: width,
        toJSON: () => ({}),
        top: 0,
        width,
        x: 0,
        y: 0,
    };
}

function createEntry(element: HTMLElement, contentHeight: number, borderHeight: number): ResizeObserverEntry {
    return {
        borderBoxSize: [{ blockSize: borderHeight, inlineSize: 320 }],
        contentRect: createRect(320, contentHeight),
        target: element,
    } as ResizeObserverEntry;
}

async function importWebUseOnLayoutSync() {
    mock.module("@/hooks/createResizeObserver", () => ({
        createResizeObserver: (_element: Element, callback: (entry: ResizeObserverEntry) => void) => {
            resizeObserverCallback = callback;
            observing.add(_element);
            return () => observing.delete(_element);
        },
    }));

    return import("../../src/hooks/useOnLayoutSync.tsx?web-layout-baseline");
}

afterEach(() => {
    resizeObserverCallback = undefined;
    observing.clear();
    globalThis.HTMLElement = originalHTMLElement;
});

describe("useOnLayoutSync web measurement baseline", () => {
    it("measures replaced footer content before the next observer delivery", async () => {
        globalThis.HTMLElement = MockHTMLElement as unknown as typeof HTMLElement;
        const { useOnLayoutSync } = await importWebUseOnLayoutSync();
        mock.module("@/hooks/useOnLayoutSync", () => ({ useContainerOnLayout: useOnLayoutSync, useOnLayoutSync }));
        const { LayoutView } = await import("../../src/platform/LayoutView.tsx?web-footer");
        let height = 30;
        const element = new MockHTMLElement(() => createRect(320, height)) as unknown as HTMLElement;
        const heights: number[] = [];
        const footer = (label: string) => (
            <LayoutView onLayoutChange={(rect) => heights.push(rect.height)} style={{}}>
                {label}
            </LayoutView>
        );
        let renderer: TestRenderer.ReactTestRenderer;
        act(() => {
            renderer = TestRenderer.create(footer("child"), { createNodeMock: () => element });
        });
        const observer = resizeObserverCallback;
        height = 300;
        act(() => renderer!.update(footer("parent")));
        expect(heights).toEqual([30, 300]);
        expect(resizeObserverCallback).toBe(observer);
        act(() => resizeObserverCallback!(createEntry(element, height, height)));
        expect(heights).toEqual([30, 300]);
        act(() => renderer!.unmount());
    });

    it("uses current layout callbacks after data changes without resubscribing", async () => {
        globalThis.HTMLElement = MockHTMLElement as unknown as typeof HTMLElement;
        const { useOnLayoutSync } = await importWebUseOnLayoutSync();
        const getBoundingClientRect = mock(() => createRect(320, 180));
        const element = new MockHTMLElement(getBoundingClientRect) as unknown as HTMLElement;
        const observedDataLengths: number[] = [];
        const originalOnLayout = mock();
        const currentOnLayout = mock();
        const originalResync = mock(() => false);
        const currentResync = mock(() => true);
        function Probe({
            dataLength,
            onLayoutProp,
            webLayoutResync,
        }: {
            dataLength: number;
            onLayoutProp: typeof originalOnLayout;
            webLayoutResync: () => boolean;
        }) {
            const ref = React.useRef(element);
            const onLayoutChange = React.useCallback(() => observedDataLengths.push(dataLength), [dataLength]);
            useOnLayoutSync({ measureInLayoutEffect: false, onLayoutChange, onLayoutProp, ref, webLayoutResync });
            return null;
        }
        let renderer: TestRenderer.ReactTestRenderer;
        act(() => {
            renderer = TestRenderer.create(
                <Probe dataLength={0} onLayoutProp={originalOnLayout} webLayoutResync={originalResync} />,
            );
        });
        const observer = resizeObserverCallback;
        setContainerLayoutBaseline(element, createRect(320, 180));
        act(() => {
            renderer!.update(<Probe dataLength={33} onLayoutProp={currentOnLayout} webLayoutResync={currentResync} />);
        });
        expect(resizeObserverCallback).toBe(observer);
        expect(getBoundingClientRect).not.toHaveBeenCalled();
        expect(observedDataLengths).toEqual([]);
        act(() => {
            observer?.(createEntry(element, 212, 220));
            observer?.(createEntry(element, 212, 220));
        });
        expect(observedDataLengths).toEqual([33, 33]);
        expect(originalOnLayout).not.toHaveBeenCalled();
        expect(originalResync).not.toHaveBeenCalled();
        expect(currentOnLayout).toHaveBeenCalledTimes(2);
        expect(currentResync).toHaveBeenCalledTimes(2);
        act(() => renderer!.unmount());
    });

    it("follows the committed element when a row changes its wrapper without changing keys", async () => {
        globalThis.HTMLElement = MockHTMLElement as unknown as typeof HTMLElement;
        const { useOnLayoutSync } = await importWebUseOnLayoutSync();
        const first = new MockHTMLElement(() => createRect(320, 40)) as unknown as HTMLElement;
        const second = new MockHTMLElement(() => createRect(320, 55)) as unknown as HTMLElement;
        const onLayoutChange = mock();
        function Probe({ node }: { node: HTMLElement | null }) {
            const ref = React.useRef<HTMLElement | null>(null);
            React.useLayoutEffect(() => {
                ref.current = node;
            }, [node]);
            useOnLayoutSync({ measureInLayoutEffect: false, onLayoutChange, ref });
            return null;
        }
        let renderer: TestRenderer.ReactTestRenderer;
        act(() => {
            renderer = TestRenderer.create(<Probe node={first} />);
        });
        const old = resizeObserverCallback;
        expect([...observing]).toEqual([first]);
        act(() => renderer.update(<Probe node={first} />));
        expect(resizeObserverCallback).toBe(old);
        act(() => renderer.update(<Probe node={second} />));
        expect([...observing]).toEqual([second]);
        expect(resizeObserverCallback).not.toBe(old);
        act(() => resizeObserverCallback?.(createEntry(second, 52, 55)));
        expect(onLayoutChange).toHaveBeenCalledWith({ height: 55, width: 320, x: 0, y: 0 }, false);
        act(() => renderer.update(<Probe node={null} />));
        expect(observing.size).toBe(0);
        act(() => renderer.update(<Probe node={first} />));
        expect([...observing]).toEqual([first]);
        act(() => renderer.unmount());
        expect(observing.size).toBe(0);
    });

    it("delivers changes independently to two layout listeners on one viewport", async () => {
        const { useOnLayoutSync } = await importWebUseOnLayoutSync();
        const element = new MockHTMLElement(() => createRect(320, 100)) as unknown as HTMLElement;
        const first = mock(),
            second = mock();
        function Probe({ notify }: { notify: () => void }) {
            const ref = React.useRef(element);
            useOnLayoutSync({ onLayoutChange: notify, ref });
            return null;
        }
        let a!: TestRenderer.ReactTestRenderer, b!: TestRenderer.ReactTestRenderer;
        act(() => {
            a = TestRenderer.create(<Probe notify={first} />);
        });
        const onFirst = resizeObserverCallback;
        act(() => {
            b = TestRenderer.create(<Probe notify={second} />);
        });
        const entry = createEntry(element, 80, 90);
        act(() => {
            onFirst?.(entry);
            resizeObserverCallback?.(entry);
            onFirst?.(entry);
            resizeObserverCallback?.(entry);
        });
        expect(first).toHaveBeenCalledTimes(2);
        expect(second).toHaveBeenCalledTimes(2);
        act(() => {
            a.unmount();
            b.unmount();
        });
    });

    it("uses the parent measurement without another bounding rect read", async () => {
        globalThis.HTMLElement = MockHTMLElement as unknown as typeof HTMLElement;
        const { useOnLayoutSync } = await importWebUseOnLayoutSync();
        const getBoundingClientRect = mock(() => createRect(320, 180));
        const element = new MockHTMLElement(getBoundingClientRect) as unknown as HTMLElement;
        const onLayoutChange = mock();

        function Probe() {
            const ref = React.useRef(element);
            useOnLayoutSync({ measureInLayoutEffect: false, onLayoutChange, ref });
            return null;
        }

        act(() => {
            TestRenderer.create(<Probe />);
        });

        expect(getBoundingClientRect).not.toHaveBeenCalled();
        expect(onLayoutChange).not.toHaveBeenCalled();

        setContainerLayoutBaseline(element, createRect(320, 180));
        act(() => {
            resizeObserverCallback?.(createEntry(element, 172, 180));
        });

        expect(getBoundingClientRect).not.toHaveBeenCalled();
        expect(onLayoutChange).not.toHaveBeenCalled();

        act(() => {
            resizeObserverCallback?.(createEntry(element, 212, 220));
        });

        expect(onLayoutChange).toHaveBeenCalledTimes(1);
        expect(onLayoutChange).toHaveBeenCalledWith({ height: 220, width: 320, x: 0, y: 0 }, false);

        setContainerLayoutBaseline(element, createRect(320, 280));
        act(() => {
            resizeObserverCallback?.(createEntry(element, 212, 220));
            resizeObserverCallback?.(createEntry(element, 212, 220));
        });
        expect(onLayoutChange).toHaveBeenCalledTimes(2);
        expect(onLayoutChange).toHaveBeenLastCalledWith({ height: 220, width: 320, x: 0, y: 0 }, false);
        expect(getBoundingClientRect).not.toHaveBeenCalled();
    });

    it("emits the first observer measurement when no parent baseline exists", async () => {
        globalThis.HTMLElement = MockHTMLElement as unknown as typeof HTMLElement;
        const { useOnLayoutSync } = await importWebUseOnLayoutSync();
        const element = new MockHTMLElement(() => createRect(320, 180)) as unknown as HTMLElement;
        const onLayoutChange = mock();

        function Probe() {
            const ref = React.useRef(element);
            useOnLayoutSync({ measureInLayoutEffect: false, onLayoutChange, ref });
            return null;
        }

        act(() => {
            TestRenderer.create(<Probe />);
        });
        act(() => {
            resizeObserverCallback?.(createEntry(element, 172, 180));
        });

        expect(onLayoutChange).toHaveBeenCalledTimes(1);
        expect(onLayoutChange).toHaveBeenCalledWith({ height: 180, width: 320, x: 0, y: 0 }, false);
    });

    it("falls back to the element border box when the observer omits borderBoxSize", async () => {
        globalThis.HTMLElement = MockHTMLElement as unknown as typeof HTMLElement;
        const { useOnLayoutSync } = await importWebUseOnLayoutSync();
        const getBoundingClientRect = mock(() => createRect(320, 180));
        const element = new MockHTMLElement(getBoundingClientRect) as unknown as HTMLElement;
        const onLayoutChange = mock();

        function Probe() {
            const ref = React.useRef(element);
            useOnLayoutSync({ measureInLayoutEffect: false, onLayoutChange, ref });
            return null;
        }

        act(() => {
            TestRenderer.create(<Probe />);
        });
        act(() => {
            resizeObserverCallback?.({ contentRect: createRect(320, 172), target: element } as ResizeObserverEntry);
        });

        expect(getBoundingClientRect).toHaveBeenCalledTimes(1);
        expect(onLayoutChange).toHaveBeenCalledWith({ height: 180, width: 320, x: 0, y: 0 }, false);
    });
});

it("delegates external viewport layout without observing an imperative ref or null owner", async () => {
    const { useOnLayoutSync } = await importWebUseOnLayoutSync();
    const onLayoutChange = mock();
    const onLayoutProp = mock();
    let onLayout: ReturnType<typeof useOnLayoutSync>["onLayout"];
    function Probe() {
        const ref = React.useRef({ getScrollableNode: () => null } as any);
        ({ onLayout } = useOnLayoutSync({ onLayoutChange, onLayoutProp, ref, webExternalScroll: true }));
        return null;
    }
    let renderer: TestRenderer.ReactTestRenderer;
    act(() => {
        renderer = TestRenderer.create(<Probe />);
    });
    expect(resizeObserverCallback).toBeUndefined();
    const layout = { height: 500, width: 360, x: 20, y: 200 };
    act(() => {
        onLayout?.({ nativeEvent: { layout } } as any);
    });
    expect(onLayoutChange).toHaveBeenCalledWith(layout, false);
    expect(onLayoutProp).toHaveBeenCalledWith({ nativeEvent: { layout } });
    act(() => renderer!.unmount());
});
