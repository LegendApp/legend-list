import * as React from "react";
import { Animated, Platform, type ScrollViewProps, Text, View } from "react-native";

import { LegendList, useAdaptiveRender, useAdaptiveRenderChange } from "@/experimental/LegendList.native";
import type { LegendListRef } from "@/types.base";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, mock, spyOn, test } from "bun:test";
import { act } from "../helpers/testingLibrary";
import TestRenderer, { type ReactTestRenderer } from "../helpers/testRenderer";
import { installFakeClock } from "../helpers/webScrollHarness";

// The native mock exposes value storage and event binding. Evaluate two-point header curves here.
const animated = Animated.Value.prototype;
const originalCurve = Object.getOwnPropertyDescriptor(animated, "interpolate");
beforeAll(() => {
    Object.defineProperty(animated, "interpolate", {
        configurable: true,
        value(
            this: { getValue: () => number },
            {
                inputRange: [a, b],
                outputRange: [start, end],
                extrapolateLeft,
                extrapolateRight,
            }: {
                inputRange: number[];
                outputRange: number[];
                extrapolateLeft: string;
                extrapolateRight: string;
            },
        ) {
            return {
                at: () => {
                    const raw = this.getValue();
                    if (raw < a && extrapolateLeft === "clamp") return start;
                    if (raw > b && extrapolateRight === "clamp") return end;
                    return start + ((end - start) * (raw - a)) / (b - a);
                },
            };
        },
    });
});
afterAll(() => {
    if (originalCurve) Object.defineProperty(animated, "interpolate", originalCurve);
    else Reflect.deleteProperty(animated, "interpolate");
});

function setup(onStartReached?: () => void) {
    const ref = React.createRef<LegendListRef>();
    let surface!: ScrollViewProps;
    const commands: { animated: boolean; y: number }[] = [];
    let tree!: ReactTestRenderer;
    const Host = React.forwardRef((props: ScrollViewProps, forwarded) => {
        surface = props;
        React.useImperativeHandle(forwarded, () => ({ scrollTo: (p: (typeof commands)[number]) => commands.push(p) }));
        return null;
    });
    const blocked = new Promise<never>(() => {});
    function Pending(): never {
        throw blocked;
    }
    let append!: () => void;
    let prepend!: () => void;
    const initial = Array.from({ length: 20 }, (_, index) => index);
    function App({ follow = false }) {
        const [data, setData] = React.useState(initial);
        prepend = () => setData((items) => [...Array.from({ length: 10 }, (_, i) => i - 10), ...items]);
        append = () => setData((items) => [...items, items.length]);
        return (
            <LegendList
                data={data}
                estimatedItemSize={50}
                getFixedItemSize={() => 50}
                keyExtractor={String}
                maintainScrollAtEnd={follow ? { animated: true } : false}
                maintainVisibleContentPosition
                onStartReached={onStartReached}
                ref={ref}
                renderItem={() => null}
                renderScrollComponent={(props) => <Host {...props} />}
            />
        );
    }
    const app = (hidden = false, follow = false) => (
        <React.Suspense fallback={null}>
            <App follow={follow} />
            {hidden && <Pending />}
        </React.Suspense>
    );
    act(() => {
        tree = TestRenderer.create(app());
    });
    const list = ref.current!;
    return {
        append: () => append(),
        commands,
        dragTo: (y: number) =>
            act(() => {
                const event = { nativeEvent: { contentOffset: { x: 0, y } } } as never;
                surface.onScrollBeginDrag!(event);
                surface.onScroll!(event);
                surface.onScrollEndDrag!(event);
            }),
        layout: () => act(() => surface.onLayout!({ nativeEvent: { layout: { height: 300, width: 300 } } } as never)),
        list,
        prepend: () => act(() => prepend()),
        render: (hidden = false, follow = false) => act(() => tree.update(app(hidden, follow))),
        scroll: (y: number) => act(() => surface.onScroll!({ nativeEvent: { contentOffset: { x: 0, y } } } as never)),
        unmount: () => act(() => tree.unmount()),
    };
}

test("an animated command clears velocity until the user takes over", () => {
    const clock = installFakeClock();
    const timer = spyOn(performance, "now").mockImplementation(() => clock.now);
    const host = setup();
    try {
        host.layout();
        host.scroll(184);
        expect(host.list.getState().scrollVelocity).toBe(0);
        clock.tick();
        host.scroll(200);
        expect(host.list.getState().scrollVelocity).toBe(1);
        act(() => {
            void host.list.scrollToOffset({ animated: true, offset: 600 });
        });
        expect(host.list.getState().scrollVelocity).toBe(0);
        host.scroll(400);
        expect(host.list.getState()).toMatchObject({ scroll: 400, scrollVelocity: 0 });
        host.dragTo(300);
        expect(host.list.getState().scrollVelocity).toBe(0);
        clock.tick();
        host.scroll(268);
        expect(host.list.getState().scrollVelocity).toBe(-2);
    } finally {
        timer.mockRestore();
        host.unmount();
        clock.restore();
    }
});

test("uses the latest committed data when appending and scrolling to the end in the same batch", async () => {
    const clock = installFakeClock();
    const host = setup();
    const moves: Promise<void>[] = [];
    try {
        host.layout();
        act(() => {
            for (let n = 0; n < 2; n++) {
                host.append();
                moves.push(host.list.scrollToEnd({ animated: false }));
            }
        });
        expect(host.commands).toEqual([{ animated: false, y: 800 }]);
        host.scroll(800);
        act(() => clock.tick());
        await Promise.all(moves);
        expect(host.list.getState().scroll).toBe(800);
    } finally {
        host.unmount();
        clock.restore();
    }
});

for (const queued of [true, false]) {
    test(`settles navigation while hidden without replay on reconnect (before layout: ${queued})`, async () => {
        const clock = installFakeClock();
        const host = setup();
        try {
            if (!queued) host.layout();
            let settled = 0;
            const done = () => {
                settled++;
            };
            act(() => {
                void host.list.scrollToIndex({ animated: true, index: 5 }).then(done);
            });
            host.render(true);
            await Promise.resolve();
            expect(settled).toBe(1);
            act(() => {
                void host.list.scrollToEnd().then(done);
                void host.list.scrollToOffset({ animated: false, offset: 400 }).then(done);
                void host.list.scrollToKey({ key: "19" }).then(done);
                void host.list.scrollToIndex({ index: 18 }).then(done);
            });
            await Promise.resolve();
            expect(settled).toBe(5);
            host.render(false);
            host.layout();
            act(() => clock.advance(1200));
            expect(host.commands).toEqual([]);
            expect(host.list.getState().scroll).toBe(0);
        } finally {
            host.unmount();
            clock.restore();
        }
    });
}

test("keeps animated appends when a native end jump is still awaiting its last frame", async () => {
    const clock = installFakeClock();
    const host = setup();
    try {
        host.render(false, true);
        host.layout();
        let done = false;
        act(() => {
            void host.list.scrollToEnd({ animated: false }).then(() => {
                done = true;
            });
        });
        host.scroll(700);
        act(() => host.append());
        act(() => clock.tick());
        await Promise.resolve();
        expect(done).toBe(true);
        expect(host.commands.at(-1)).toEqual({ animated: true, y: 750 });
    } finally {
        host.unmount();
        clock.restore();
    }
});

test("mounts the tail first without moving a list that already fits", () => {
    for (const late of [false, true]) {
        let tree!: ReactTestRenderer;
        const ref = React.createRef<LegendListRef>();
        const order: number[] = [];
        const app = (items: number[]) => (
            <LegendList
                data={items}
                drawDistance={0}
                estimatedItemSize={100}
                estimatedListSize={{ height: 200, width: 320 }}
                getFixedItemSize={() => 100}
                initialScrollAtEnd
                ref={ref}
                renderItem={({ item }) => {
                    order.push(item);
                    return null;
                }}
                showImmediately
            />
        );
        act(() => {
            tree = TestRenderer.create(app(late ? [] : [0, 1]));
        });
        try {
            if (late) act(() => tree.update(app([0, 1])));
            expect(order.slice(0, 2)).toEqual([1, 0]);
            const state = ref.current!.getState();
            expect([state.scroll, state.positionAtIndex(0), state.positionAtIndex(1)]).toEqual([0, 0, 100]);
        } finally {
            act(() => tree.unmount());
        }
    }
});

function startup() {
    const ref = React.createRef<LegendListRef>();
    let surface!: ScrollViewProps;
    const calls: string[] = [];
    const writes: number[] = [];
    let tree: ReactTestRenderer | undefined;
    const data = Array.from({ length: 30 }, (_, i) => i);
    const Host = React.forwardRef((props: ScrollViewProps, forwarded) => {
        surface = props;
        React.useImperativeHandle(forwarded, () => ({ scrollTo: ({ y }: { y: number }) => writes.push(y) }));
        return <>{props.children}</>;
    });
    return {
        calls,
        layout: () => act(() => surface.onLayout!({ nativeEvent: { layout: { height: 150, width: 250 } } } as never)),
        ref,
        render({
            empty = false,
            index: initial,
            interval = 0,
        }: {
            empty?: boolean;
            index?: number;
            interval?: number;
        } = {}) {
            const list = (
                <LegendList
                    data={empty ? [] : data}
                    drawDistance={0}
                    estimatedListSize={{ height: 150, width: 250 }}
                    getFixedItemSize={() => 50}
                    initialScrollIndex={initial}
                    keyExtractor={String}
                    onFirstVisibleItemChanged={({ index }) => calls.push(`first${index}`)}
                    onLoad={() => calls.push("load")}
                    onReady={() => calls.push("ready")}
                    onScroll={(event) => calls.push(`offset${event.nativeEvent.contentOffset.y}`)}
                    onStickyHeaderChange={({ index }) => calls.push(`sticky${index}`)}
                    onViewableItemsChanged={({ viewableItems }) => {
                        if (viewableItems.length) calls.push("visible");
                    }}
                    ref={ref}
                    renderItem={() => null}
                    renderScrollComponent={(props) => <Host {...props} />}
                    scrollEventThrottle={interval}
                    showImmediately
                    stickyHeaderIndices={[0, 4]}
                />
            );
            act(() => {
                if (tree) tree.update(list);
                else tree = TestRenderer.create(list);
            });
            return surface.contentOffset?.y;
        },
        scroll: (y: number) => act(() => surface.onScroll!({ nativeEvent: { contentOffset: { x: 0, y } } } as never)),
        unmount: () => act(() => tree?.unmount()),
        writes,
    };
}

test("seeds native contentOffset before layout without a second scroll or a bootstrap sticky event", () => {
    const host = startup();
    try {
        expect(host.render({ index: 8 })).toBe(400);
        expect(host.ref.current!.getState().start).toBe(8);
        expect(host.calls).toEqual([]);
        host.layout();
        expect(host.writes).toEqual([]);
        expect(host.calls).toEqual(["first8", "load", "ready", "visible"]);
        host.scroll(100);
        expect(host.calls).toContain("sticky0");
    } finally {
        host.unmount();
    }
});
test.each([true, false])("orders callbacks after both layout and data arrive (layout first %s)", (measured) => {
    const host = startup();
    try {
        host.render({ empty: true });
        if (measured) host.layout();
        expect(host.calls).toEqual([]);
        host.render();
        if (!measured) {
            expect(host.calls).toEqual([]);
            host.layout();
        }
        expect(host.calls).toEqual(["first0", "load", "ready", "visible", "sticky0"]);
    } finally {
        host.unmount();
    }
});
test("throttling only affects consumer callbacks and cancels a stale trailing event when disabled", () => {
    const clock = installFakeClock();
    const host = startup();
    try {
        host.render({ interval: 64 });
        host.layout();
        host.scroll(50);
        host.scroll(100);
        expect(host.ref.current!.getState().scroll).toBe(100);
        expect(host.calls.filter((x) => x.startsWith("offset"))).toEqual(["offset50"]);
        host.render();
        host.scroll(150);
        act(() => clock.advance(80));
        expect(host.calls.filter((x) => x.startsWith("offset"))).toEqual(["offset50", "offset150"]);
    } finally {
        host.unmount();
        clock.restore();
    }
});

test.each(["unchanged", "corrected", "interrupted"])(
    "starts a measured native list at its estimated index (%s)",
    (scenario) => {
        const saved = Platform.OS;
        Object.assign(Platform, { OS: scenario === "interrupted" ? "android" : "ios" });
        const clock = installFakeClock();
        const ref = React.createRef<LegendListRef>();
        let surface!: ScrollViewProps;
        const writes: number[] = [];
        const Host = React.forwardRef((props: ScrollViewProps, forwarded) => {
            surface = props;
            React.useImperativeHandle(forwarded, () => ({ scrollTo: ({ y }: { y: number }) => writes.push(y) }));
            return <>{props.children}</>;
        });
        let tree!: ReactTestRenderer;
        const opacity = () => tree.root.findAllByType(View)[0]?.props.style.opacity;
        const event = (y: number) => ({ nativeEvent: { contentOffset: { x: 0, y } } }) as never;
        try {
            act(() => {
                tree = TestRenderer.create(
                    <LegendList
                        data={Array.from({ length: 30 }, (_, i) => i)}
                        drawDistance={300}
                        estimatedItemSize={50}
                        estimatedListSize={{ height: 150, width: 200 }}
                        initialScrollIndex={{ index: 4, viewOffset: 13, viewPosition: 0.5 }}
                        keyExtractor={String}
                        ref={ref}
                        renderItem={() => null}
                        renderScrollComponent={(props) => <Host {...props} />}
                    />,
                );
            });
            expect(surface.contentOffset?.y).toBe(137);
            expect(opacity()).toBe(0);
            act(() => surface.onLayout!({ nativeEvent: { layout: { height: 150, width: 250 } } } as never));
            expect(writes).toEqual([]);
            const resize = (height: number) => act(() => ref.current!.setItemSize("4", { height, width: 250 }));
            if (scenario === "unchanged") {
                resize(50);
                act(() => clock.advance(50));
                expect(writes).toEqual([]);
            } else {
                resize(90);
                expect(writes).toEqual([157]);
                expect(opacity()).toBe(0);
                if (scenario === "interrupted") {
                    for (let i = 0; i < 6 && writes.length < 2; i++) act(() => clock.tick());
                    expect(writes).toEqual([157, 156]);
                    act(() => surface.onScrollBeginDrag!(event(156)));
                    act(() => surface.onScroll!(event(425)));
                    act(() => surface.onScrollEndDrag!(event(475)));
                    act(() => clock.advance(600));
                    expect(writes).toEqual([157, 156]);
                    expect(ref.current!.getState().scroll).toBe(475);
                } else {
                    act(() => surface.onScroll!(event(137)));
                    resize(130);
                    expect(writes).toEqual([157, 177]);
                    expect(opacity()).toBe(0);
                    act(() => surface.onScroll!(event(177)));
                    expect(ref.current!.getState().scroll).toBe(177);
                }
            }
            expect(opacity()).toBe(1);
        } finally {
            act(() => tree?.unmount());
            clock.restore();
            Object.assign(Platform, { OS: saved });
        }
    },
);

test.each([true, false])("keeps adaptive rows light until initial layout is ready (fixed %s)", (fixed) => {
    const clock = installFakeClock();
    const calls: string[] = [];
    const modes: string[] = [];
    const ref = React.createRef<LegendListRef>();
    let surface!: ScrollViewProps;
    let tree: ReactTestRenderer | undefined;
    const Host = React.forwardRef((props: ScrollViewProps, forwarded) => {
        surface = props;
        React.useImperativeHandle(forwarded, () => ({ scrollTo() {} }));
        return <>{props.children}</>;
    });
    function Probe() {
        modes.push(useAdaptiveRender());
        useAdaptiveRenderChange((mode) => calls.push(`row ${mode}`));
        return null;
    }
    const data = Array.from({ length: 30 }, (_, i) => String(i));
    const run = (enabled = true) => {
        const node = (
            <LegendList
                data={data}
                drawDistance={0}
                estimatedItemSize={50}
                estimatedListSize={{ height: 150, width: 250 }}
                experimental_adaptiveRender={
                    enabled
                        ? {
                              enterVelocity: 0,
                              exitDelay: 500,
                              initialMode: "light",
                              onChange: (mode, reason) => calls.push(`${reason} ${mode}`),
                          }
                        : undefined
                }
                getFixedItemSize={fixed ? () => 50 : undefined}
                keyExtractor={String}
                onLoad={() => calls.push("load")}
                onReady={() => calls.push("ready")}
                ref={ref}
                renderItem={({ index }) => (index === 0 ? <Probe /> : null)}
                renderScrollComponent={(props) => <Host {...props} />}
                showImmediately
            />
        );
        act(() => {
            if (tree) tree.update(node);
            else tree = TestRenderer.create(node);
        });
    };
    try {
        run();
        expect(modes[0]).toBe("light");
        expect(calls).toEqual([]);
        act(() => surface.onLayout!({ nativeEvent: { layout: { height: 150, width: 250 } } } as never));
        if (!fixed) {
            expect(calls).toEqual([]);
            act(() => {
                for (let i = 0; i < 3; i++) ref.current!.setItemSize(String(i), { height: 50, width: 250 });
            });
        }
        expect(calls).toEqual(["row normal", "ready normal", "load", "ready"]);
        expect(modes.at(-1)).toBe("normal");
        const scroll = (y: number, timestamp: number) =>
            act(() => surface.onScroll!({ nativeEvent: { contentOffset: { x: 0, y }, timestamp } } as never));
        scroll(15, 1000);
        expect(modes.at(-1)).toBe("normal");
        scroll(30, 1016);
        expect(calls.slice(-2)).toEqual(["row light", "scroll light"]);
        run(false);
        expect(modes.at(-1)).toBe("normal");
        const before = calls.length;
        act(() => clock.advance(1000));
        expect(calls).toHaveLength(before);
    } finally {
        act(() => tree?.unmount());
        clock.restore();
    }
});

test("uses mounted native rows for small steps and refills ahead without losing callbacks or landing events", async () => {
    const clock = installFakeClock();
    const ref = React.createRef<LegendListRef>();
    const first: number[] = [];
    const writes: number[] = [];
    const rendered: number[] = [];
    const visible: number[][] = [];
    let host!: ScrollViewProps;
    let tree!: ReactTestRenderer;
    const Host = React.forwardRef((props: ScrollViewProps, forwarded) => {
        host = props;
        React.useImperativeHandle(forwarded, () => ({ scrollTo: ({ y }: { y: number }) => writes.push(y) }));
        return <>{props.children}</>;
    });
    const scroll = (y: number) => act(() => host.onScroll!({ nativeEvent: { contentOffset: { x: 0, y } } } as never));
    try {
        act(() => {
            tree = TestRenderer.create(
                <LegendList
                    data={Array.from({ length: 200 }, (_, i) => i)}
                    drawDistance={250}
                    estimatedItemSize={50}
                    getFixedItemSize={() => 50}
                    keyExtractor={String}
                    onFirstVisibleItemChanged={({ index }) => first.push(index)}
                    onViewableItemsChanged={({ viewableItems }) =>
                        visible.push(viewableItems.map((item) => item.index!))
                    }
                    ref={ref}
                    renderItem={({ index }) => {
                        rendered.push(index);
                        return null;
                    }}
                    renderScrollComponent={(props) => <Host {...props} />}
                />,
            );
        });
        act(() => host.onLayout!({ nativeEvent: { layout: { height: 400, width: 250 } } } as never));
        act(() => clock.advance(250));
        const handle = ref.current!;
        const before = rendered.length;
        let landed = false;
        act(() => {
            void handle.scrollToOffset({ animated: false, offset: 100 }).then(() => {
                landed = true;
            });
        });
        expect(writes).toEqual([100]);
        expect(handle.getState().scroll).toBe(100);
        expect(rendered).toHaveLength(before);
        expect(first.at(-1)).toBe(2);
        expect(visible.at(-1)?.[0]).toBe(2);
        await Promise.resolve();
        expect(landed).toBe(false);
        scroll(100);
        act(() => clock.advance(32));
        await Promise.resolve();
        expect(landed).toBe(true);
        for (let offset = 200; offset <= 1200; offset += 100) {
            scroll(offset);
            expect(handle.getState().scroll).toBe(offset);
            expect(first.at(-1)).toBe(offset / 50);
            expect(handle.getState().endBuffered).toBeGreaterThanOrEqual((offset + 400 + 125) / 50 - 1);
        }
        expect(rendered.length).toBeGreaterThan(before);
        expect(writes).toEqual([100]);
    } finally {
        act(() => tree?.unmount());
        clock.restore();
    }
});

test.each([false, true])(
    "shares a native offset between adjacent sticky rows and detaches it (horizontal %s)",
    (horizontal) => {
        const clock = installFakeClock();
        const api = Animated as typeof Animated & {
            attachNativeEvent: (
                node: unknown,
                name: string,
                config: { nativeEvent: { contentOffset: Record<string, Animated.Value> } }[],
            ) => { detach(): void };
        };
        const driver = spyOn(api, "attachNativeEvent");
        const disconnects: unknown[] = [];
        driver.mockImplementation((node) => ({
            detach: () => {
                disconnects.push(node);
            },
        }));
        let target = 1;
        const Host = React.forwardRef((props: ScrollViewProps, forwarded) => {
            React.useImperativeHandle(forwarded, () => ({ getScrollableNode: () => target }));
            return <View>{props.children}</View>;
        });
        let tree!: ReactTestRenderer;
        const axis = horizontal ? "x" : "y";
        const position = horizontal ? "start" : "top";
        const translation = horizontal ? "translateX" : "translateY";
        const surface = () => tree.root.findByType(Host).props;
        const item = (at: number) => {
            const node = tree.root.findAllByType(Animated.View).find((r) => r.props.style[0][position] === at)!;
            return node.props.style[1].transform[0][translation].at() as number;
        };
        const values = Array.from({ length: 50 }, (_, i) => i);
        const app = (headers?: number[]) => (
            <LegendList
                data={values}
                estimatedItemSize={50}
                getFixedItemSize={() => 50}
                horizontal={horizontal}
                recycleItems
                renderItem={() => null}
                renderScrollComponent={(props) => <Host {...props} />}
                stickyHeaderConfig={{ offset: 10 }}
                stickyHeaderIndices={headers}
            />
        );
        try {
            act(() => {
                tree = TestRenderer.create(app([0, 4, 8]));
            });
            act(() => surface().onLayout({ nativeEvent: { layout: { height: 300, width: 300 } } }));
            act(() => clock.advance(200));
            expect(driver).toHaveBeenCalledTimes(1);
            const offset = driver.mock.calls[0][2][0].nativeEvent.contentOffset[axis];
            offset.setValue(70);
            expect(item(0)).toBe(80);
            expect(item(200)).toBe(0);
            offset.setValue(180);
            expect(item(0)).toBe(150);
            offset.setValue(220);
            expect(item(200)).toBe(30);
            const event = (n: number) => ({ nativeEvent: { contentOffset: { [axis]: n } } });
            const write = spyOn(offset, "setValue");
            act(() => surface().onScrollBeginDrag(event(220)));
            act(() => surface().onScroll(event(220)));
            act(() => clock.advance(180));
            expect(write).not.toHaveBeenCalled();
            act(() => surface().onScrollEndDrag(event(220)));
            act(() => surface().onMomentumScrollBegin(event(220)));
            act(() => surface().onScroll(event(257)));
            expect(write).not.toHaveBeenCalled();
            act(() => surface().onMomentumScrollEnd(event(257)));
            expect(write).toHaveBeenCalledTimes(1);
            expect(write).toHaveBeenCalledWith(257);
            target = 2;
            act(() => surface().onScroll(event(275)));
            expect(driver).toHaveBeenCalledTimes(2);
            expect(disconnects).toEqual([1]);
            act(() => tree.update(app()));
            act(() => clock.advance(500));
            expect(disconnects).toEqual([1, 2]);
            expect(write).toHaveBeenCalledTimes(2);
            act(() => tree.update(app([0, 4, 8])));
            expect(driver).toHaveBeenCalledTimes(3);
            expect(item(200)).toBe(85);
            write.mockRestore();
        } finally {
            act(() => tree?.unmount());
            driver.mockRestore();
            clock.restore();
        }
    },
);

test("keeps RTL sticky headers and snap offsets in the host's coordinates as the extent and scroll mode change", () => {
    const clock = installFakeClock();
    const api = Animated as typeof Animated & {
        attachNativeEvent: (
            node: unknown,
            name: string,
            config: { nativeEvent: { contentOffset: Record<string, Animated.Value> } }[],
        ) => { detach(): void };
    };
    const driver = spyOn(api, "attachNativeEvent");
    driver.mockImplementation(() => ({ detach() {} }));
    const ref = React.createRef<LegendListRef>();
    let surface!: ScrollViewProps;
    const Host = React.forwardRef((props: ScrollViewProps, forwarded) => {
        surface = props;
        React.useImperativeHandle(forwarded, () => ({ getScrollableNode: () => 1, scrollTo: () => {} }));
        return <View>{props.children}</View>;
    });
    const header = () => {
        const node = tree.root.findAllByType(Animated.View).find((r) => r.props.style[0].start === 200)!;
        return node.props.style[1].transform[0].translateX.at() as number;
    };
    const app = (length: number) => (
        <LegendList
            data={Array.from({ length }, (_, i) => i)}
            estimatedItemSize={50}
            getFixedItemSize={() => 50}
            horizontal
            recycleItems
            ref={ref}
            renderItem={() => null}
            renderScrollComponent={(props) => <Host {...props} />}
            rtl
            snapToIndices={[0, 4]}
            stickyHeaderIndices={[0, 4, 8]}
        />
    );
    let tree!: ReactTestRenderer;
    const snaps: number[][] = [];
    try {
        act(() => {
            tree = TestRenderer.create(app(50));
        });
        act(() => surface.onLayout!({ nativeEvent: { layout: { height: 300, width: 300 } } } as never));
        act(() => clock.advance(200));
        const stop = ref.current!.getState().listen("snapToOffsets", (value) => snaps.push(value));
        const offset = driver.mock.calls[0][2][0].nativeEvent.contentOffset.x;
        // Inverted hosts measure from the far end. Header 4 has pinned 60 points past its start.
        expect(surface.snapToOffsets).toEqual([2200, 2000]);
        offset.setValue(2200 - 260);
        expect(header()).toBe(-60);
        act(() => tree.update(app(60)));
        expect(surface.snapToOffsets).toEqual([2700, 2500]);
        expect(snaps.at(-1)).toEqual([2700, 2500]);
        offset.setValue(2700 - 260);
        expect(header()).toBe(-60);
        // A narrower viewport moves the far end without changing the rows.
        act(() => surface.onLayout!({ nativeEvent: { layout: { height: 300, width: 280 } } } as never));
        expect(surface.snapToOffsets).toEqual([2720, 2520]);
        offset.setValue(2720 - 260);
        expect(header()).toBe(-60);
        // The first negative offset reveals a host that reports RTL offsets as negative numbers.
        act(() => surface.onScroll!({ nativeEvent: { contentOffset: { x: -260, y: 0 } } } as never));
        offset.setValue(-260);
        expect(header()).toBe(-60);
        expect(surface.snapToOffsets!.map(Math.abs)).toEqual([0, 200]);
        expect(snaps.at(-1)).toBe(surface.snapToOffsets!);
        stop();
    } finally {
        act(() => tree?.unmount());
        driver.mockRestore();
        clock.restore();
    }
});

function stickyJumps(controller = false, onStartReached?: () => void, recycle = true) {
    const clock = installFakeClock();
    const ref = React.createRef<LegendListRef>();
    const headers: number[] = [];
    const writes: number[] = [];
    const events: number[] = [];
    let surface!: ScrollViewProps;
    const Host = React.forwardRef((props: ScrollViewProps, forwarded) => {
        surface = props;
        React.useImperativeHandle(forwarded, () => ({
            getScrollableNode: () => 1,
            scrollTo: ({ y }: { y: number }) => writes.push(y),
        }));
        return <View>{props.children}</View>;
    });
    let tree!: ReactTestRenderer;
    act(() => {
        tree = TestRenderer.create(
            <LegendList
                data={Array.from({ length: 200 }, (_, i) => i)}
                estimatedItemSize={100}
                getFixedItemSize={(item) => (item === 50 ? 500 : item === 80 ? 40 : 100)}
                keyExtractor={String}
                onScroll={(event) => events.push(event.nativeEvent.contentOffset.y)}
                onStartReached={onStartReached}
                onStickyHeaderChange={(header) => headers.push(header.index)}
                recycleItems={recycle}
                ref={ref}
                renderItem={({ item }) => <Text>{String(item)}</Text>}
                renderScrollComponent={(props) => <Host {...props} />}
                stickyHeaderIndices={[0, 50, 80, 150]}
                synchronous={controller ? { getController: () => () => null } : undefined}
            />,
        );
    });
    const layout = (height: number) =>
        act(() => surface.onLayout!({ nativeEvent: { layout: { height, width: 300 } } } as never));
    layout(300);
    act(() => clock.advance(200));
    const jump = (offset: number) => ref.current!.scrollToOffset({ animated: false, offset });
    const move = (offset: number) =>
        act(() => {
            void jump(offset);
        });
    return {
        close: () => {
            act(() => tree.unmount());
            clock.restore();
        },
        drag: (y: number) =>
            act(() => surface.onScrollBeginDrag!({ nativeEvent: { contentOffset: { x: 0, y } } } as never)),
        endDrag: (y: number) =>
            act(() => surface.onScrollEndDrag!({ nativeEvent: { contentOffset: { x: 0, y } } } as never)),
        events,
        frames: () => act(() => clock.advance(32)),
        headers,
        jump,
        layout,
        mounted: () => tree.root.findAllByType(Text).map((node) => Number(node.props.children)),
        move,
        ref,
        scroll: (y: number, height = 20340) =>
            act(() =>
                surface.onScroll!({
                    nativeEvent: { contentOffset: { y }, contentSize: { height }, layoutMeasurement: { height: 300 } },
                } as never),
            ),
        state: () => ref.current!.getState(),
        unmount: () => act(() => tree.unmount()),
        wait: (ms: number) => act(() => clock.advance(ms)),
        writes,
    };
}

test("discovers the skipped sticky predecessor before pinning a short header after a fling", () => {
    const list = stickyJumps();
    try {
        list.scroll(9340);
        expect(list.state().activeStickyIndex).toBe(80);
        expect(list.state().positionAtIndex(90)).toBe(9340);
        expect(list.state().contentLength).toBe(20340);
        expect(list.mounted()).toContain(90);
        expect(list.mounted()).toContain(50);
        expect(list.headers).toEqual([0, 80]);
        expect(list.writes).toEqual([]);
    } finally {
        list.close();
    }
});

test.each([
    ["ios", false],
    ["ios", true],
    ["android", false],
    ["android", true],
] as const)(
    "keeps the source screen painted until %s applies an instant index jump, adapter: %p",
    (platform, adapter) => {
        const os = Platform.OS;
        Object.assign(Platform, { OS: platform });
        const list = stickyJumps(adapter);
        try {
            list.scroll(3000);
            expect(list.mounted()).toEqual(expect.arrayContaining([30, 31, 32]));
            act(() => {
                void list.ref.current!.scrollToIndex({ animated: false, index: 151 });
            });
            // Fabric can draw the newly assigned slots before the scroll command arrives.
            expect(list.writes.at(-1)).toBe(15440);
            expect(list.mounted()).toEqual(expect.arrayContaining([30, 31, 32, 151, 152, 153]));
            list.scroll(15440);
            list.frames();
            expect(list.mounted()).toEqual(expect.arrayContaining([151, 152, 153]));
        } finally {
            list.close();
            Object.assign(Platform, { OS: os });
        }
    },
);

test.each([false, true])(
    "keeps the physical window and the two newest destinations during rapid jumps, adapter: %p",
    (adapter) => {
        const list = stickyJumps(adapter);
        try {
            list.move(10000);
            list.move(16000);
            list.scroll(10000);
            expect(list.headers).toEqual([0, 80, 150]);
            expect(list.state().activeStickyIndex).toBe(150);
            const mounted = list.mounted();
            for (const row of [0, 1, 2, 80, 96, 97, 98, 99, 150, 156, 157, 158, 159]) expect(mounted).toContain(row);
            expect(mounted.length).toBeLessThan(26);
            list.scroll(16000);
            list.frames();
            expect(list.mounted()).not.toContain(0);
            expect(list.writes).toEqual([10000, 16000]);
        } finally {
            list.close();
        }
    },
);

test.each([false, true])("asks for older rows after an instant jump lands near the start, adapter: %p", (adapter) => {
    const onStartReached = mock();
    const list = stickyJumps(adapter, onStartReached);
    try {
        list.scroll(17000);
        list.frames();
        onStartReached.mockClear();
        list.move(100);
        expect(onStartReached).not.toHaveBeenCalled();
        list.scroll(100);
        list.frames();
        expect(onStartReached).toHaveBeenCalledTimes(1);
    } finally {
        list.close();
    }
});

describe.each([false, true])("an instant jump that replaces a glide, adapter: %p", (adapter) => {
    let list: ReturnType<typeof stickyJumps>;
    const onStartReached = mock();
    const glide = (offset: number) => {
        act(() => {
            void list.ref.current!.scrollToOffset({ animated: true, offset });
        });
        list.frames();
    };
    beforeEach(() => {
        list = stickyJumps(adapter, onStartReached);
        list.scroll(17000);
        list.frames();
        glide(5000);
        // The glide starts near its destination, but the list only hears about it after the jump.
        expect(list.writes).toEqual([5900, 5000]);
        onStartReached.mockClear();
    });
    afterEach(() => list.close());

    test("lands while the glide still reports", () => {
        list.move(1000);
        list.scroll(5900);
        list.scroll(5700);
        // The rows under the glide stay on screen, and the destination stays mounted.
        expect(list.mounted()).toEqual(expect.arrayContaining([53, 54, 10, 11, 12]));
        expect(list.state().scroll).toBe(1000);
        list.scroll(1000);
        list.frames();
        expect(list.state().scroll).toBe(1000);
        expect(list.writes.at(-1)).toBe(1000);
    });

    test.each(["offset", "index"])("accepts a clamp to a shorter native end while going to an %s", (kind) => {
        if (kind === "offset") list.move(16000);
        else
            act(() => {
                void list.ref.current!.scrollToIndex({ animated: false, index: 151, viewOffset: -560 });
            });
        expect(list.state().scroll).toBe(16000);
        list.scroll(5900);
        expect(list.state().scroll).toBe(16000);
        const writes = list.writes.length;
        list.scroll(10000, 10300);
        expect(list.state().scroll).toBe(10000);
        expect(list.mounted()).toEqual(expect.arrayContaining([96, 97, 98]));
        list.wait(1200);
        expect(list.state().scroll).toBe(10000);
        expect(list.writes).toHaveLength(writes);
    });

    test("does not mistake a late report from the old end for a clamp", () => {
        list.move(1000);
        list.scroll(5900, 6200);
        expect(list.state().scroll).toBe(1000);
        list.scroll(1000);
        list.frames();
        expect(list.state().scroll).toBe(1000);
    });

    test.each([true, false])("follows native after a jump to the start gets no reply (lands late: %p)", (late) => {
        list.move(0);
        list.scroll(5700);
        expect(list.state().scroll).toBe(0);
        list.wait(150);
        expect(onStartReached).not.toHaveBeenCalled();
        if (late) list.scroll(0);
        else
            for (const y of [5600, 5400]) {
                list.scroll(y);
                expect(list.state().scroll).toBe(y);
            }
        list.wait(1000);
        expect(list.state().scroll).toBe(late ? 0 : 5400);
        expect(onStartReached).toHaveBeenCalledTimes(late ? 1 : 0);
    });

    test("a chained jump keeps the glide's protection only while the glide can report", () => {
        list.move(0);
        list.move(16000);
        list.scroll(5700);
        expect(list.state().scroll).toBe(16000);
        list.scroll(16000);
        list.wait(1000);
        // This jump gets no reply, and the glide is long over when the next one replaces it.
        glide(5000);
        list.move(0);
        list.wait(1000);
        list.move(12000);
        list.scroll(3000);
        expect(list.state().scroll).toBe(3000);
    });

    test("follows native again as soon as the jump arrives", () => {
        list.move(16000);
        list.scroll(16000);
        list.scroll(15500);
        expect(list.state().scroll).toBe(15500);
        list.wait(1000);
        expect(list.state().scroll).toBe(15500);
    });

    test("stops at the physical position when cancelled", () => {
        list.move(16000);
        list.scroll(5700);
        act(() => list.ref.current!.cancelScroll());
        expect(list.state().scroll).toBe(5700);
        list.scroll(5600);
        expect(list.state().scroll).toBe(5600);
    });
});

describe.each([
    ["drag", false],
    ["drag", true],
    ["cancelScroll", false],
    ["cancelScroll", true],
] as const)("a %s before an iOS jump lands, adapter: %p", (stop, adapter) => {
    const start = (...targets: number[]) => {
        const onStartReached = mock();
        // Without recycling, every mounted row is one that the list wants.
        const list = stickyJumps(adapter, onStartReached, false);
        list.scroll(5000);
        list.frames();
        onStartReached.mockClear();
        // A glide has just come within reach of the start.
        act(() => void list.ref.current!.scrollToOffset({ animated: true, offset: 0 }));
        list.scroll(100);
        const settled = mock();
        for (const target of targets) act(() => void list.jump(target).then(settled));
        if (stop === "drag") list.drag(100);
        else act(() => list.ref.current!.cancelScroll());
        return { list, onStartReached, settled };
    };

    test("keeps the native position and covers the landing without loading a page", async () => {
        const { list, onStartReached, settled } = start(3000);
        try {
            await Promise.resolve();
            expect(settled).toHaveBeenCalledTimes(1);
            expect(list.state().scroll).toBe(100);
            expect(list.mounted()).toEqual(expect.arrayContaining([1, 2, 3, 30, 31]));
            expect(onStartReached).not.toHaveBeenCalled();
            // The finger can move the old screen before UIKit runs the command.
            list.scroll(112);
            expect(list.mounted()).toEqual(expect.arrayContaining([1, 2, 3, 30, 31]));
            list.scroll(2980);
            expect(list.state().scroll).toBe(2980);
            list.scroll(2900);
            expect(list.state().scroll).toBe(2900);
            expect(list.mounted()).toEqual(expect.arrayContaining([29, 30]));
            expect(list.mounted()).not.toContain(1);
            list.wait(600);
            expect(list.state().scroll).toBe(2900);
        } finally {
            list.close();
        }
    });

    test("recovers when native drops the jump", () => {
        const { list, onStartReached } = start(3000);
        try {
            expect(onStartReached).not.toHaveBeenCalled();
            list.wait(600);
            expect(list.state().scroll).toBe(100);
            // The reader really is at the start.
            expect(onStartReached).toHaveBeenCalledTimes(1);
            list.scroll(400);
            expect(list.state().scroll).toBe(400);
            expect(list.mounted()).not.toContain(31);
        } finally {
            list.close();
        }
    });

    test("covers superseded jumps and the one that replaced them", () => {
        const { list, onStartReached } = start(3000, 16000, 10000);
        try {
            expect(list.mounted()).toEqual(expect.arrayContaining([1, 2, 30, 31, 97, 98, 156, 157]));
            list.scroll(3000);
            expect(list.mounted()).toEqual(expect.arrayContaining([30, 31, 97, 98, 156, 157]));
            list.scroll(16000);
            expect(list.mounted()).toEqual(expect.arrayContaining([97, 98, 157, 158]));
            list.scroll(9990);
            expect(list.state().scroll).toBe(9990);
            expect(list.mounted()).not.toContain(31);
            expect(onStartReached).not.toHaveBeenCalled();
        } finally {
            list.close();
        }
    });

    test("loads no page after unmounting", () => {
        const { list, onStartReached } = start(3000);
        list.unmount();
        list.wait(600);
        list.close();
        expect(onStartReached).not.toHaveBeenCalled();
    });

    test("a new jump replaces the stopped one", () => {
        const { list } = start(3000);
        try {
            list.move(10000);
            list.scroll(10000);
            list.frames();
            list.wait(600);
            expect(list.state().scroll).toBe(10000);
            expect(list.mounted()).not.toContain(31);
        } finally {
            list.close();
        }
    });
});

describe.each([
    ["drag", false],
    ["drag", true],
    ["cancelScroll", false],
    ["cancelScroll", true],
] as const)("a jump after a %s that native has not caught up with, adapter: %p", (stop, adapter) => {
    let list: ReturnType<typeof stickyJumps>;
    const halt = () => (stop === "drag" ? list.drag(5000) : act(() => list.ref.current!.cancelScroll()));
    // The rows on each 300 pt screen. Row 50 is 500 pt tall, and row 80 is 40 pt.
    const at5000 = [50];
    const at10000 = [97, 98, 99];
    const at16000 = [157, 158, 159];
    const covers = (...rows: number[][]) => expect(list.mounted()).toEqual(expect.arrayContaining(rows.flat()));
    const lands = (offset: number) => {
        list.scroll(offset);
        list.frames();
        expect(list.state().scroll).toBe(offset);
        list.wait(1200);
        expect(list.state().scroll).toBe(offset);
    };
    beforeEach(() => {
        list = stickyJumps(adapter, undefined, false);
        list.scroll(5000);
        list.frames();
    });
    afterEach(() => list.close());

    test("lands after the stopped jump's report", async () => {
        const settled = mock();
        list.move(16000);
        halt();
        act(() => void list.jump(10000).then(settled));
        covers(at5000, at10000, at16000);
        // UIKit runs both commands in order. A finger on the screen moves the first one a little.
        for (const y of stop === "drag" ? [16005, 16012] : [16000]) {
            list.scroll(y);
            await Promise.resolve();
            expect(settled).not.toHaveBeenCalled();
            expect(list.state().scroll).toBe(10000);
            covers(at10000, at16000);
        }
        lands(10000);
        await Promise.resolve();
        expect(settled).toHaveBeenCalledTimes(1);
        expect(list.mounted()).not.toContain(158);
        expect(list.writes).toEqual([16000, 10000]);
    });

    test("remembers every jump that was stopped", () => {
        list.move(16000);
        halt();
        halt();
        list.move(3000);
        // This jump is stopped before React commits it, so native never hears of it.
        act(() => {
            void list.jump(12000);
            list.ref.current!.cancelScroll();
        });
        covers(at16000, [30, 31, 32]);
        list.move(10000);
        for (const y of [16000, 3000]) {
            list.scroll(y);
            expect(list.state().scroll).toBe(10000);
        }
        lands(10000);
    });

    test.each([5000, 5100])("returns to the screen that native is about to leave (%i)", (offset) => {
        list.move(16000);
        halt();
        list.move(offset);
        expect(list.writes).toEqual([16000, offset]);
        list.scroll(16000);
        expect(list.state().scroll).toBe(offset);
        lands(offset);
    });

    test("remembers the first jump after a return to the current screen is stopped too", () => {
        list.move(16000);
        halt();
        list.move(5000);
        halt();
        covers(at5000, at16000);
        list.move(10000);
        list.scroll(16000);
        expect(list.state().scroll).toBe(10000);
        lands(10000);
    });

    test("ignores a stopped jump's report that arrives after the new one lands", () => {
        list.move(16000);
        halt();
        list.move(10000);
        list.scroll(10000);
        list.scroll(16000);
        list.frames();
        expect(list.state().scroll).toBe(10000);
    });

    test("returns to the current screen without stopping the jump first", () => {
        list.move(16000);
        list.move(5000);
        list.frames();
        covers(at5000, at16000);
        list.scroll(16000);
        expect(list.state().scroll).toBe(5000);
        lands(5000);
    });

    test("remembers a stopped jump within the current screen", () => {
        list.move(5200);
        halt();
        list.scroll(5010);
        list.move(10000);
        list.scroll(5200);
        expect(list.state().scroll).toBe(10000);
        lands(10000);
    });

    test("covers the stopped jump while an animated one starts", () => {
        list.move(16000);
        halt();
        act(() => void list.ref.current!.scrollToOffset({ animated: true, offset: 5400 }));
        covers(at5000, at16000);
        list.scroll(16000);
        covers(at16000);
        list.scroll(5400);
        list.wait(1200);
        expect(list.state().scroll).toBe(5400);
        expect(list.mounted()).not.toContain(158);
    });

    test("follows native when neither jump arrives", () => {
        list.move(16000);
        halt();
        list.move(10000);
        list.wait(1200);
        list.scroll(4800);
        expect(list.state().scroll).toBe(4800);
        expect(list.mounted()).not.toContain(158);
    });

    test("still accepts a clamp and a drag", () => {
        list.move(16000);
        halt();
        list.move(12000);
        list.scroll(10000, 10300);
        expect(list.state().scroll).toBe(10000);
        list.wait(1200);
        list.move(16000);
        halt();
        list.move(12000);
        list.scroll(16000);
        list.drag(16000);
        list.scroll(15800);
        expect(list.state().scroll).toBe(15800);
    });

    test("follows a stopped jump that arrives after a jump to the start gave up", () => {
        list.close();
        list = stickyJumps(adapter, mock(), false);
        list.scroll(5000);
        list.frames();
        list.move(16000);
        halt();
        list.move(0);
        list.wait(150);
        list.scroll(16000);
        expect(list.state().scroll).toBe(16000);
    });

    test("does not take a later visit to the stopped offset for a late report", () => {
        list.move(16000);
        halt();
        list.scroll(16000);
        list.scroll(15000);
        list.endDrag(15000);
        list.wait(600);
        list.move(3000);
        list.scroll(16000);
        expect(list.state().scroll).toBe(16000);
    });

    test("mounts only the stopped jump's screen and header, and drops them when time runs out", () => {
        list.move(16000);
        halt();
        covers([150], at16000);
        expect(list.mounted().filter((row) => row > 150)).toEqual([156, ...at16000]);
        list.wait(600);
        expect(list.mounted()).not.toContain(158);
    });
});

test.each(["lands", "expires"])("loads the page at the start as soon as an iOS jump there %s", (end) => {
    const onStartReached = mock();
    const list = stickyJumps(true, onStartReached);
    try {
        list.scroll(5000);
        list.frames();
        onStartReached.mockClear();
        list.move(100);
        if (end === "lands") {
            list.scroll(100);
            list.drag(100);
            // An unacknowledged write is sent once more before the jump expires.
        } else list.wait(1050);
        expect(onStartReached).toHaveBeenCalledTimes(1);
    } finally {
        list.close();
    }
});

test("a glide report that waited while JS was busy cannot end the jump that replaced the glide", () => {
    const clock = installFakeClock();
    const host = setup();
    try {
        host.layout();
        host.scroll(1000);
        act(() => clock.advance(32));
        act(() => void host.list.scrollToOffset({ animated: true, offset: 100 }));
        act(() => clock.advance(32));
        host.scroll(900);
        // Rows that shift under the glide leave it 100 ms to report.
        host.prepend();
        act(() => void host.list.scrollToOffset({ animated: false, offset: 200 }));
        act(() => clock.advance(200));
        host.scroll(700);
        expect(host.list.getState().scroll).toBe(200);
        host.scroll(200);
        act(() => clock.advance(32));
        expect(host.list.getState().scroll).toBe(200);
    } finally {
        host.unmount();
        clock.restore();
    }
});

test.each(["after first", "after second", "during third", "after third"])(
    "keeps the native screen covered when its report arrives %s jump",
    (when) => {
        const list = stickyJumps();
        try {
            list.move(10000);
            if (when === "after first") list.scroll(10000);
            list.move(16000);
            if (when === "after second") list.scroll(10000);
            act(() => {
                void list.jump(6000);
                if (when === "during third") list.scroll(10000);
            });
            if (when === "after third") list.scroll(10000);

            // The 300 pt screen at 10000 intersects rows 96 through 99 until native moves again.
            expect(list.mounted()).toEqual(expect.arrayContaining([96, 97, 98, 99, 156, 157, 158, 159]));
            expect(list.state().scroll).toBe(6000);
            expect(list.writes).toEqual([10000, 16000, 6000]);
            list.scroll(16000);
            expect(list.mounted()).toEqual(expect.arrayContaining([156, 157, 158, 159]));
            list.scroll(6000);
            list.frames();
            expect(list.state().scroll).toBe(6000);
            expect(list.writes).toEqual([10000, 16000, 6000]);
        } finally {
            list.close();
        }
    },
);

test("covers every screen that native can show while a replaced jump and its correction are pending", () => {
    const list = stickyJumps(true, undefined, false);
    const pending = [0, 1, 2, 96, 97, 98, 156, 157, 158, 55, 56, 57];
    try {
        // A jump, its replacement and the replacement's correction for measured rows.
        for (const offset of [10000, 16000, 6000]) list.move(offset);
        expect(list.mounted()).toEqual(expect.arrayContaining(pending));
        // The list can render again before native reports.
        list.layout(310);
        expect(list.mounted()).toEqual(expect.arrayContaining(pending));
    } finally {
        list.close();
    }
});

test("publishes the winning sticky header only once React commits a batch", () => {
    const list = stickyJumps();
    try {
        act(() => {
            void list.jump(10000);
            list.ref.current!.cancelScroll();
        });
        expect(list.headers).toEqual([0]);
        act(() => {
            void list.jump(10000);
            void list.jump(16000);
            expect(list.state().activeStickyIndex).toBe(0);
        });
        expect(list.headers).toEqual([0, 150]);
        expect(list.writes).toEqual([16000]);
    } finally {
        list.close();
    }
});

test.each(["cancel", "clamp", "move"])("accepts the physical position during a pending chain on %s", (action) => {
    const list = stickyJumps();
    try {
        for (const offset of [10000, 16000, 6000, 16000, 6000]) list.move(offset);
        list.scroll(10000);
        list.scroll(6000);
        list.scroll(16000);
        expect(list.state().scroll).toBe(6000);
        expect(list.events).toEqual([10000, 6000, 16000]);
        list.frames();
        list.move(10000);
        list.move(16000);
        if (action === "clamp") list.scroll(10000, 10300);
        else if (action === "move") list.scroll(3000);
        else {
            list.scroll(10000);
            expect(list.state().scroll).toBe(16000);
            act(() => list.ref.current!.cancelScroll());
        }
        expect(list.state().scroll).toBe(action === "move" ? 3000 : 10000);
    } finally {
        list.close();
    }
});

test.each([true, false])(
    "waits for a physical landing to load an older page, even after fallback (%s)",
    async (late) => {
        const clock = installFakeClock();
        let pages = 0;
        const host = setup(() => {
            pages++;
        });
        try {
            host.layout();
            host.scroll(700);
            pages = 0;
            let settled = false;
            act(() => {
                void host.list.scrollToOffset({ animated: false, offset: 0 }).then(() => {
                    settled = true;
                });
            });
            if (late) {
                act(() => clock.advance(128));
                await Promise.resolve();
                expect(settled).toBe(true);
                host.layout();
                host.scroll(700);
            } else host.scroll(400);
            expect(pages).toBe(0);
            host.scroll(0);
            expect(pages).toBe(late ? 1 : 0);
            act(() => clock.advance(128));
            expect(pages).toBe(1);
            host.prepend();
            host.scroll(0);
            host.scroll(500);
            expect(pages).toBe(1);
            host.scroll(0);
            expect(pages).toBe(2);
        } finally {
            host.unmount();
            clock.restore();
        }
    },
);

test("a drag can reach the same edge again after its callback scrolls away", async () => {
    const clock = installFakeClock();
    const reached: boolean[] = [];
    const host = setup(() => {
        if (!enabled) return;
        reached.push(host.list.getState().isStartReached);
        void host.list.scrollToOffset({ animated: false, offset: 400 });
        queueMicrotask(() => reached.push(host.list.getState().isStartReached));
    });
    let enabled = false;
    try {
        host.layout();
        host.dragTo(650);
        enabled = true;
        host.dragTo(0);
        await Promise.resolve();
        expect(reached).toEqual([true, false]);
        host.dragTo(0);
        await Promise.resolve();
        expect(reached).toEqual([true, false, true, false]);
    } finally {
        host.unmount();
        clock.restore();
    }
});

test.each([false, true])("looks up the key after a prepend in the same batch (animated %s)", (animate) => {
    const clock = installFakeClock();
    const host = setup();
    try {
        host.layout();
        act(() => {
            host.prepend();
            void host.list.scrollToKey({ animated: animate, key: "10" });
        });
        act(() => clock.advance(64));
        expect(host.commands.at(-1)?.y).toBe(1000);
    } finally {
        host.unmount();
        clock.restore();
    }
});

test("a missing key settles on the next commit and cannot hijack a later append", async () => {
    const host = setup();
    try {
        host.layout();
        let settled = 0;
        const count = host.commands.length;
        act(() => {
            void host.list.scrollToKey({ animated: false, key: "20" }).then(() => settled++);
        });
        await Promise.resolve();
        expect(settled).toBe(1);
        act(() => host.append());
        expect(host.commands).toHaveLength(count);
    } finally {
        host.unmount();
    }
});

test("resolves a key appended in the same batch and settles a replaced jump once", async () => {
    const clock = installFakeClock();
    const host = setup();
    try {
        host.layout();
        let settled = 0;
        const done = () => {
            settled++;
        };
        act(() => {
            void host.list.scrollToOffset({ animated: false, offset: 500 }).then(done);
            void host.list.scrollToKey({ animated: false, key: "20" }).then(done);
            host.append();
        });
        await Promise.resolve();
        expect(settled).toBe(1);
        act(() => clock.advance(32));
        expect(host.commands.at(-1)?.y).toBe(750);
        host.scroll(750);
        await act(async () => {
            clock.advance(32);
        });
        expect(settled).toBe(2);
        act(() => {
            void host.list.scrollToKey({ animated: false, key: "missing" }).then(done);
        });
        act(() => host.list.cancelScroll());
        await Promise.resolve();
        expect(settled).toBe(3);
    } finally {
        host.unmount();
        clock.restore();
    }
});

for (const [os, adapter] of [
    ["ios", true],
    ["android", true],
    ["ios", false],
] as const) {
    test.each([false, true])(
        `prepares the approach before a long ${os} animation (adapter ${adapter}, reverse %p)`,
        (reverse) => {
            const saved = Platform.OS;
            Object.assign(Platform, { OS: os });
            const clock = installFakeClock();
            const ref = React.createRef<LegendListRef>();
            const commands: { animated: boolean; y: number }[] = [];
            let surface!: ScrollViewProps;
            const Host = React.forwardRef((props: ScrollViewProps, forwarded) => {
                surface = props;
                React.useImperativeHandle(forwarded, () => ({
                    scrollTo: (p: (typeof commands)[number]) => commands.push(p),
                }));
                return <View>{props.children}</View>;
            });
            const Controller = () => null;
            let tree!: ReactTestRenderer;
            const scroll = (y: number) =>
                act(() =>
                    surface.onScroll!({
                        nativeEvent: { contentOffset: { x: 0, y }, contentSize: { height: 20000 } },
                    } as never),
                );
            const rows = () => tree.root.findAllByType(Text).map((node) => Number(node.props.children));
            try {
                act(() => {
                    tree = TestRenderer.create(
                        <LegendList
                            data={Array.from({ length: 200 }, (_, i) => i)}
                            estimatedItemSize={100}
                            getFixedItemSize={() => 100}
                            keyExtractor={String}
                            ref={ref}
                            renderItem={({ index }) => <Text>{index}</Text>}
                            renderScrollComponent={(props) => <Host {...props} />}
                            stickyHeaderIndices={[0, 5, 80, 180, 195]}
                            synchronous={adapter ? { getController: () => Controller } : undefined}
                        />,
                    );
                });
                act(() => surface.onLayout!({ nativeEvent: { layout: { height: 300, width: 300 } } } as never));
                const origin = reverse ? 19700 : 0;
                const goal = reverse ? 0 : 19700;
                const start = reverse ? 900 : 18800;
                scroll(origin);
                commands.length = 0;
                const request = () =>
                    act(() => {
                        void ref.current!.scrollToOffset({ animated: true, offset: goal });
                    });
                request();
                const prepared = rows();
                expect(prepared).toContain(origin / 100);
                expect(prepared).toContain(reverse ? 5 : 180);
                expect(prepared).toContain(start / 100);
                expect(prepared).toContain(start / 100 + 2);
                if (adapter) expect(prepared).not.toContain(start / 100 + 3);
                else {
                    // UIKit moved 121 points on a 600 point screen before JS observed the approach.
                    const visible = start + (reverse ? -61 : 61);
                    for (let i = Math.floor(visible / 100); i < (visible + 300) / 100; i++)
                        expect(prepared).toContain(i);
                }
                expect(prepared).not.toContain(goal / 100);
                expect(prepared.length).toBeLessThan(24);
                expect(ref.current!.getState().activeStickyIndex).toBe(reverse ? 195 : 0);
                expect(commands).toEqual([]);
                act(() => ref.current!.cancelScroll());
                act(() => clock.tick());
                expect(commands).toEqual([]);
                request();
                act(() => clock.tick());
                expect(commands).toEqual([
                    { animated: false, y: start },
                    { animated: true, y: goal },
                ]);
                scroll(start);
                expect(ref.current!.getState().activeStickyIndex).toBe(reverse ? 5 : 180);
                scroll(goal);
                act(() => clock.tick());
                commands.length = 0;
                act(() => {
                    void ref.current!.scrollToOffset({ animated: true, offset: goal + (reverse ? 1200 : -1200) });
                });
                expect(commands).toEqual([{ animated: true, y: goal + (reverse ? 1200 : -1200) }]);
            } finally {
                act(() => tree?.unmount());
                clock.restore();
                Object.assign(Platform, { OS: saved });
            }
        },
    );
}
