import * as React from "react";

import { LegendList as WebList } from "@/experimental/react";
import { LegendList } from "@/experimental/react-native";
import { Slots } from "@/experimental/slots";
import { useViewport } from "@/experimental/useViewport";
import { type ListInputs, Viewport } from "@/experimental/Viewport";
import { beforeAll, describe, expect, test } from "bun:test";
import { knownRegression } from "../helpers/knownRegression";
import { act } from "../helpers/testingLibrary";
import TestRenderer, { type ReactTestRenderer } from "../helpers/testRenderer";
import { installFakeClock, mockListContent } from "../helpers/webScrollHarness";

const data = Array.from({ length: 100 }, (_, i) => i);
const base = { data, drawDistance: 100, estimatedItemSize: 50, keyExtractor: String, recycleItems: true };
const native = { ...base, ios: true, native: true };

function readingPosition(chat: boolean, anchor?: "start" | "end") {
    const v = new Viewport<number>();
    const keep = { anchor, data: true };
    const inputs = {
        ...native,
        alignItemsAtEnd: chat,
        maintainScrollAtEnd: chat,
        maintainVisibleContentPosition: keep,
    };
    v.update({ height: 200, inputs });
    const frame = v.update({ observed: 500 });
    return { frame, inputs, v };
}

function afterResize(chat: boolean, anchor?: "start" | "end") {
    const { frame, v } = readingPosition(chat, anchor);
    // Rows 10 through 13 fill the screen. Grow row 11 while reading older messages.
    const row = frame.rows.find((item) => item.index === 11)!;
    v.update({ frame, measurements: [[row, 80]] });
    return [v.geometry.offset(10) - v.scroll, v.geometry.offset(13) - v.scroll];
}

test("ordinary lists and an explicit start anchor keep the top row still", () => {
    expect(afterResize(false)).toEqual([0, 180]);
    expect(afterResize(true, "start")).toEqual([0, 180]);
});

describe("bottom reading away from the live end", () => {
    let chat: number[], explicit: number[];
    beforeAll(() => {
        chat = afterResize(true);
        explicit = afterResize(false, "end");
    });
    knownRegression("end-aligned following lists keep the last visible row still on resize", () => {
        expect(chat).toEqual([-30, 150]);
    });
    knownRegression("an end anchor works independently of end following", () => {
        expect(explicit).toEqual([-30, 150]);
    });
});

describe("an insertion between visible rows", () => {
    function offset(chat: boolean, anchor?: "start" | "end") {
        const { v, inputs } = readingPosition(chat, anchor);
        const next = data.slice();
        next.splice(12, 0, 1000);
        v.update({ height: 200, inputs: { ...inputs, data: next } });
        return v.scroll;
    }
    let fromStart: number, fromEnd: number;
    beforeAll(() => {
        fromStart = offset(true, "start");
        fromEnd = offset(false, "end");
    });
    test("automatic anchoring follows the list alignment on data changes", () => {
        expect([offset(false), offset(true)]).toEqual([500, 550]);
    });
    knownRegression("a start anchor overrides an end-aligned list on insertion", () => {
        expect(fromStart).toBe(500);
    });
    knownRegression("an end anchor overrides a start-aligned list on insertion", () => {
        expect(fromEnd).toBe(550);
    });
});

describe("a measured header grows above the viewport", () => {
    function offset(keep: ListInputs<number>["maintainVisibleContentPosition"]) {
        const v = new Viewport<number>();
        const inputs = { ...native, header: 50, maintainVisibleContentPosition: keep };
        v.update({ height: 200, inputs });
        v.update({ observed: 500 });
        v.update({ height: 200, inputs: { ...inputs, header: 100 } });
        return v.scroll;
    }
    let disabled: number[];
    beforeAll(() => {
        disabled = [offset(false), offset({ size: false })];
    });
    test("compensates for header growth by default", () => expect(offset(undefined)).toBe(550));
    knownRegression("disabling size anchoring also disables header compensation", () => {
        expect(disabled).toEqual([500, 500]);
    });
});

describe("a shared web scroller before the first layout", () => {
    let initialHeight: number;
    beforeAll(() => {
        const saved = Object.getOwnPropertyDescriptor(globalThis, "ResizeObserver");
        const bounds = (top: number) => ({ getBoundingClientRect: () => ({ top }) });
        const owner = Object.assign(new EventTarget(), bounds(0), { clientHeight: 200, clientTop: 0 });
        const host = Object.assign(new EventTarget(), bounds(1000), {
            getClientRects: () => [{}],
            parentElement: owner,
        });
        const content = mockListContent();
        let tree: ReactTestRenderer | undefined;
        class Observer {
            observe() {}
            disconnect() {}
        }
        Object.defineProperty(globalThis, "ResizeObserver", { configurable: true, value: Observer });
        try {
            act(() => {
                tree = TestRenderer.create(
                    <WebList {...base} renderItem={() => null} scrollElement={owner as unknown as HTMLElement} />,
                    {
                        createNodeMock: ({ props }) => {
                            if (props.className !== "legend-list-content-container") return host;
                            initialHeight = props.style.height;
                            return content;
                        },
                    },
                );
            });
            expect(initialHeight).toBeNumber();
        } finally {
            act(() => tree?.unmount());
            if (saved) Object.defineProperty(globalThis, "ResizeObserver", saved);
            else Reflect.deleteProperty(globalThis, "ResizeObserver");
        }
    });
    knownRegression("a following sibling sees the estimated extent on the first commit", () => {
        expect(initialHeight).toBe(5000);
    });
});

describe("showImmediately on empty to populated", () => {
    const mounted = new Set<number>();
    let firstFill: number[];
    function Row({ index }: { index: number }) {
        React.useLayoutEffect(() => {
            mounted.add(index);
            return () => {
                mounted.delete(index);
            };
        }, [index]);
        return null;
    }
    function App({ items }: { items: number[] }) {
        React.useLayoutEffect(() => {
            if (items.length) firstFill = Array.from(mounted);
        }, [items]);
        return (
            <LegendList
                {...base}
                data={items}
                estimatedListSize={{ height: 200, width: 300 }}
                renderItem={({ index }) => <Row index={index} />}
                showImmediately
            />
        );
    }
    beforeAll(() => {
        let tree!: ReactTestRenderer;
        try {
            act(() => {
                tree = TestRenderer.create(<App items={[]} />);
            });
            act(() => tree.update(<App items={data} />));
            expect(Array.from(mounted)).toContain(3);
            expect(firstFill).toBeArray();
        } finally {
            act(() => tree?.unmount());
        }
    });
    knownRegression("visible rows mount in the commit that replaces the empty state", () => {
        expect(firstFill).toEqual(expect.arrayContaining([0, 1, 2, 3]));
    });
});

describe("iOS buffer expansion", () => {
    let afterReset: number, beforeReset: number;
    beforeAll(() => {
        const clock = installFakeClock();
        const props = { ...base, drawDistance: 300, getFixedItemSize: () => 50, renderItem: () => null };
        const write = () => {};
        let host!: ReturnType<typeof useViewport<number>>;
        function Probe({ page }: { page: number }) {
            const items = React.useMemo(() => data.map((id) => page * 100 + id), [page]);
            const result = useViewport(
                { ...props, data: items, dataKey: page },
                null,
                write,
                false,
                undefined,
                0,
                0,
                undefined,
                { ios: true },
            );
            React.useLayoutEffect(() => {
                host = result;
            });
            return null;
        }
        let tree!: ReactTestRenderer;
        try {
            act(() => {
                tree = TestRenderer.create(<Probe page={0} />);
            });
            act(() => host.resize(150, 250));
            act(() => clock.advance(96));
            beforeReset = host.frame.rows.length;
            act(() => tree.update(<Probe page={1} />));
            expect(host.frame.rows[0]?.item).toBe(100);
            act(() => clock.advance(4));
            afterReset = host.frame.rows.length;
            act(() => clock.advance(100));
            expect(host.frame.rows.length).toBeGreaterThan(beforeReset);
        } finally {
            act(() => tree?.unmount());
            clock.restore();
        }
    });
    knownRegression("the previous dataset's timer cannot widen a just-replaced window", () => {
        expect(afterReset).toBe(beforeReset);
    });
});

describe("iOS spare slots for a wide draw distance", () => {
    let initial: number, expanded: number;
    beforeAll(() => {
        const view = new Viewport<number>();
        const pool = new Slots(view);
        const inputs = { ...native, drawDistance: 750, getFixedItemSize: () => 50 };
        view.drawLimit = 50;
        pool.assign(view.update({ height: 150, inputs }));
        initial = pool.signals.length;
        expect(view.frame.rows.length).toBeLessThan(initial);
        view.drawLimit = Infinity;
        pool.assign(view.update({ height: 150, inputs }));
        expect(view.frame.rows.length).toBeGreaterThan(30);
        expanded = pool.signals.length;
    });
    knownRegression("the first pool covers the expanded window without mounting additional slots", () => {
        expect(expanded).toBe(initial);
    });
});
