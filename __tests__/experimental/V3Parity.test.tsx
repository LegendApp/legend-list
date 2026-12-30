import * as React from "react";
import { View } from "react-native";

import { LegendList as WebList } from "@/experimental/react";
import { LegendList } from "@/experimental/react-native";
import { Slots } from "@/experimental/slots";
import { useViewport } from "@/experimental/useViewport";
import { type ListInputs, Viewport } from "@/experimental/Viewport";
import { markerTranslation } from "@/experimental/window.native";
import { beforeAll, describe, expect, test } from "bun:test";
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
    test("end-aligned following lists keep the last visible row still on resize", () => {
        expect(chat).toEqual([-30, 150]);
    });
    test("an end anchor works independently of end following", () => {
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
    test("a start anchor overrides an end-aligned list on insertion", () => {
        expect(fromStart).toBe(500);
    });
    test("an end anchor overrides a start-aligned list on insertion", () => {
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
    test("disabling size anchoring also disables header compensation", () => {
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
    test("a following sibling sees the estimated extent on the first commit", () => {
        expect(initialHeight).toBe(5000);
    });
});

describe("showImmediately on empty to populated", () => {
    test.each([true, false])(
        "visible rows mount in the commit that replaces the empty state (recycled %p)",
        (recycled) => {
            const mounted = new Set<number>();
            const commits: number[][] = [];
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
                    commits.push([...mounted]);
                }, [items]);
                return (
                    <LegendList
                        {...base}
                        data={items}
                        estimatedListSize={{ height: 200, width: 300 }}
                        recycleItems={recycled}
                        renderItem={({ index }) => <Row index={index} />}
                        showImmediately
                    />
                );
            }
            let tree!: ReactTestRenderer;
            try {
                act(() => {
                    tree = TestRenderer.create(<App items={[]} />);
                });
                act(() => tree.update(<App items={data} />));
                expect(commits).toEqual([[], expect.arrayContaining([0, 1, 2, 3])]);
                expect([...mounted]).toEqual(expect.arrayContaining([0, 1, 2, 3]));
            } finally {
                act(() => tree?.unmount());
            }
        },
    );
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
    test("the previous dataset's timer cannot widen a just-replaced window", () => {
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
    test("the first pool covers the expanded window without mounting additional slots", () => {
        expect(expanded).toBe(initial);
    });
});

test.each([undefined, 60])("measures a native title and footer before layout events (estimate %s)", (estimate) => {
    const list = React.createRef<import("@/experimental/react-native").LegendListRef<number>>();
    const title = <React.Fragment>title</React.Fragment>;
    const footer = <React.Fragment>footer</React.Fragment>;
    const reads: number[] = [];
    function app(overlay: boolean) {
        const style = overlay ? { position: "absolute" as const } : undefined;
        return (
            <LegendList
                {...base}
                estimatedHeaderSize={estimate}
                estimatedListSize={{ height: 200, width: 320 }}
                ListFooterComponent={footer}
                ListFooterComponentStyle={style}
                ListHeaderComponent={title}
                ListHeaderComponentStyle={style}
                ref={list}
                renderItem={() => null}
                showImmediately
            />
        );
    }
    let tree!: ReactTestRenderer;
    try {
        act(() => {
            tree = TestRenderer.create(app(false));
        });
        const edge = (child: React.ReactElement) =>
            tree.root.findAllByType(View).find((n) => n.props.children === child)!.props;
        // The native test host drops refs. Deliver Fabric's synchronous callback before any layout event.
        act(() => {
            for (const [child, size] of [
                [title, 81],
                [footer, 35],
            ] as const) {
                edge(child).ref?.({
                    measure(callback: (...args: number[]) => void) {
                        reads.push(size);
                        callback(0, 0, 320, size);
                    },
                });
            }
        });
        const length = () => list.current!.getState().contentLength;
        expect(reads).toEqual([81, 35]);
        expect(length()).toBe(5116);
        const resize = (child: React.ReactElement, height: number) =>
            tree.root
                .findAll((n) => n.props.children === child && !!n.props.onLayout)[0]!
                .props.onLayout({ nativeEvent: { layout: { height } } });
        act(() => {
            resize(title, 100);
            resize(footer, 50);
        });
        expect(length()).toBe(5150);
        act(() => tree.update(app(true)));
        expect(length()).toBe(5000);
        expect(edge(title).ref).toBeUndefined();
        expect(edge(footer).ref).toBeUndefined();
        expect(reads).toEqual([81, 35]);
    } finally {
        act(() => tree?.unmount());
    }
});

test("fractional corrections stay on native pixels and clear Fabric's half-point cutoff", () => {
    for (const [scale, fabric] of [
        [3, true],
        [2, true],
        [2.625, false],
    ] as const) {
        for (const origin of [0, 2 ** 21, -(2 ** 21)]) {
            let previous = origin;
            for (let i = 1; i <= 48; i++) {
                const intended = origin + i / 8;
                const position = Math.fround(markerTranslation(intended, scale, fabric));
                if (position !== previous && fabric) expect(position - previous).toBeGreaterThan(0.5);
                expect(Math.abs(position - intended)).toBeLessThanOrEqual(0.5);
                previous = position;
            }
        }
    }
});

test("the row exactly below the viewport can keep its position when every visible key disappears", () => {
    const view = new Viewport<number>();
    const inputs = { ...base, maintainVisibleContentPosition: true };
    view.update({ height: 150, inputs });
    view.update({ observed: 550 });
    const next = [-2, -1, ...data.filter((key) => key < 11 || key > 13)];
    view.update({ height: 150, inputs: { ...inputs, data: next } });
    expect(view.scroll).toBe(500);
});
