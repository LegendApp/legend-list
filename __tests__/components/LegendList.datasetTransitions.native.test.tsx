import { Signal } from "@/state/Signal";
import { expect, it, spyOn } from "bun:test";
import "../setup";

import { cloneElement, createRef, Suspense, startTransition, useLayoutEffect } from "react";
import { Animated } from "react-native";

import * as platformScroll from "../../src/core/doScrollTo";
import * as nativeScroll from "../../src/core/doScrollTo.native";
import { updateItemSizes } from "../../src/core/updateItemSizes";
import type { LooseScrollViewProps } from "../../src/platform/scrollview-types";
import { peek$, useStateContext } from "../../src/state/state";
import type { LegendListRef } from "../../src/types.base";
import TestRenderer, { act, type ReactTestRenderer } from "../helpers/testRenderer";
import { installFakeClock } from "../helpers/webScrollHarness";
import { Empty, mountList } from "./LegendList.showImmediately.cases";

it.each([true, false])(
    "emits one sticky callback after committed layout (measured before fill: %s)",
    async (measured) => {
        const callbacks: string[] = [];
        const list = await mountList("ios", {
            data: [],
            onFirstVisibleItemChanged: () => callbacks.push("first"),
            onLoad: () => callbacks.push("load"),
            onReady: () => callbacks.push("ready"),
            onStickyHeaderChange: ({ index, item }) => callbacks.push(`sticky:${index}:${item}`),
            onViewableItemsChanged: ({ viewableItems }) => {
                if (viewableItems.length) callbacks.push("viewable");
            },
            stickyHeaderIndices: [0],
        });
        const animations = Animated.Value.prototype;
        const originalInterpolate = animations.interpolate;
        try {
            animations.interpolate = ((config: unknown) => config) as typeof originalInterpolate;
            list.mount();
            if (measured) list.layout(150);
            list.rerender({ data: ["r0", "r1", "r2", "r3"] });
            expect(list.ref.current!.getState().activeStickyIndex).toBe(0);
            if (!measured) {
                expect(callbacks).toEqual([]);
                list.layout(150);
            }
            list.tick();
            expect(callbacks).toEqual(["first", "load", "ready", "viewable", "sticky:0:r0"]);
        } finally {
            list.unmount();
            if (originalInterpolate) animations.interpolate = originalInterpolate;
            else Reflect.deleteProperty(animations, "interpolate");
        }
    },
);

for (const measured of [true, false]) {
    it(`preserves bootstrap sticky callback suppression (measured before fill: ${measured})`, async () => {
        const sticky: number[] = [];
        const list = await mountList("ios", {
            data: [],
            initialScrollIndex: 8,
            onStickyHeaderChange: ({ index }) => sticky.push(index),
            stickyHeaderIndices: [0, 4],
        });
        const animations = Animated.Value.prototype;
        const originalInterpolate = animations.interpolate;
        try {
            animations.interpolate = ((config: unknown) => config) as typeof originalInterpolate;
            list.mount();
            if (measured) list.layout(150);
            list.rerender({ data: Array.from({ length: 30 }, (_, i) => `r${i}`) });
            if (!measured) list.layout(150);
            for (let tick = 0; tick < 15; tick++) list.tick();

            expect(list.offset()).toBe(400);
            expect(list.ref.current!.getState().activeStickyIndex).toBe(4);
            expect(sticky).toEqual([]);
        } finally {
            list.unmount();
            if (originalInterpolate) animations.interpolate = originalInterpolate;
            else Reflect.deleteProperty(animations, "interpolate");
        }
    });
}

it.each(["dataset", "columns"])("keeps the committed list when React abandons a %s update", async (change) => {
    const { LegendList } = await import("../../src/components/LegendList?show-immediately");
    const clock = installFakeClock();
    const ref = createRef<LegendListRef>();
    const data = Array.from({ length: 100 }, (_, index) => `a${index}`);
    const viewport = { height: 150, width: 250, x: 0, y: 0 };
    const pending = new Promise<never>(() => {});
    let suspended = false;
    const scrolls: string[] = [];
    let surface: LooseScrollViewProps;
    function Gate() {
        suspended = true;
        throw pending;
    }
    const original = (
        <LegendList
            data={data}
            drawDistance={0}
            estimatedItemSize={50}
            estimatedListSize={viewport}
            getFixedItemSize={() => 50}
            keyExtractor={(item) => item}
            onScroll={() => scrolls.push("original")}
            recycleItems
            ref={ref}
            renderItem={({ item }) => <div data-row={item} />}
            renderScrollComponent={(props) => {
                surface = props;
                return <>{props.children}</>;
            }}
            showImmediately
        />
    );
    const next = cloneElement(original, {
        ...(change === "dataset" ? { data: data.map((item) => `b${item}`) } : { numColumns: 2 }),
        onScroll: () => scrolls.push("proposed"),
    });
    const app = (list: typeof original, suspend = false) => (
        <Suspense fallback={null}>
            {list}
            {suspend && <Gate />}
        </Suspense>
    );
    let renderer: ReactTestRenderer | undefined;
    try {
        act(() => {
            renderer = TestRenderer.create(app(original));
        });
        act(() => surface.onLayout!({ nativeEvent: { layout: viewport } }));
        const mounted = surface!;
        act(() => startTransition(() => renderer!.update(app(next, true))));
        expect(suspended).toBe(true);
        expect(ref.current!.getState().data).toBe(data);
        expect(ref.current!.getState().positionAtIndex(1)).toBe(50);

        // Reuse the exact element so another render cannot repair a leaked update.
        act(() => renderer!.update(app(original)));
        act(() =>
            mounted.onScroll!({
                nativeEvent: {
                    contentOffset: { x: 0, y: 1000 },
                    contentSize: { height: 5000, width: 250 },
                    layoutMeasurement: viewport,
                },
            }),
        );
        expect(scrolls).toEqual(["original"]);
        expect(renderer!.root.findAllByProps({ "data-row": "a20" })).toHaveLength(1);
        act(() => renderer!.update(app(next)));
        expect(ref.current!.getState().data).toBe(next.props.data);
        expect(ref.current!.getState().positionAtIndex(1)).toBe(change === "columns" ? 0 : 50);
    } finally {
        act(() => renderer?.unmount());
        clock.restore();
    }
});

it("does not replay prepared fill notifications when Suspense reveals the same list", async () => {
    const { LegendList } = await import("../../src/components/LegendList?show-immediately");
    const clock = installFakeClock();
    const ref = createRef<LegendListRef>();
    const position: number[] = [];
    const size: number[] = [];
    const viewport = { height: 150, width: 250, x: 0, y: 0 };
    let scrollProps: LooseScrollViewProps;
    const filled = (
        <LegendList
            data={Array.from({ length: 30 }, (_, index) => `r${index}`)}
            drawDistance={0}
            estimatedListSize={viewport}
            getFixedItemSize={() => 50}
            keyExtractor={(item) => item}
            recycleItems={false}
            ref={ref}
            renderItem={({ item }) => <div data-row={item} />}
            renderScrollComponent={(props) => {
                scrollProps = props;
                return <>{props.children}</>;
            }}
            showImmediately
        />
    );
    const empty = cloneElement(filled, { data: [] });
    const pending = new Promise<never>(() => {});
    function Gate() {
        throw pending;
    }
    const app = (list: typeof filled, hide = false) => (
        <Suspense fallback={<div data-fallback />}>
            {list}
            {hide && <Gate />}
        </Suspense>
    );
    let renderer: ReactTestRenderer | undefined;
    const unsubscribes: (() => void)[] = [];
    try {
        act(() => {
            renderer = TestRenderer.create(app(empty));
        });
        act(() => scrollProps.onLayout!({ nativeEvent: { layout: viewport } }));
        const state = ref.current!.getState();
        unsubscribes.push(state.listenToPosition("r1", (value) => position.push(value)));
        unsubscribes.push(state.listen("totalSize", (value) => size.push(value)));
        act(() => renderer!.update(app(filled)));
        expect(position).toEqual([50]);
        expect(size).toEqual([1500]);

        act(() => renderer!.update(app(filled, true)));
        expect(ref.current).toBeNull();
        act(() => renderer!.update(app(filled)));
        expect(ref.current).not.toBeNull();
        expect(position).toEqual([50]);
        expect(size).toEqual([1500]);
    } finally {
        for (const unsubscribe of unsubscribes) unsubscribe();
        act(() => renderer?.unmount());
        clock.restore();
    }
});

for (const keyed of [true, false]) {
    it(`keeps a retained estimated fill visible while rows measure (explicit keys: ${keyed})`, async () => {
        const nextData = ["new-0", "new-1", "new-2", "new-3"];
        const effects: Array<{
            committedData: boolean;
            extraData: unknown;
            knownSize: number | undefined;
            nextPosition: number | undefined;
        }> = [];
        function Row({ item, extraData }: { item: string; extraData: unknown }) {
            const ctx = useStateContext();
            useLayoutEffect(() => {
                if (item === nextData[0]) {
                    effects.push({
                        committedData: ctx.state.props.data === nextData,
                        extraData: peek$(ctx, Signal.extraData),
                        knownSize: ctx.state.sizesKnown.get("0"),
                        nextPosition: list.ref.current?.getState().positionAtIndex(1),
                    });
                }
            }, [ctx, item]);
            return <div data-extra={extraData} data-row={item} />;
        }

        const list = await mountList("ios", {
            data: ["0", "1", "2", "3"],
            estimatedItemSize: 50,
            getFixedItemSize: undefined,
            keyExtractor: keyed ? (item) => item.replace("new-", "") : undefined,
            ListEmptyComponent: Empty,
            maintainVisibleContentPosition: false,
            renderItem: ({ item, extraData }) => <Row extraData={extraData} item={item} />,
        });
        try {
            list.mount();
            list.layout(150);
            list.measureRows(() => 80);
            list.rerender({ data: [], extraData: "empty" });
            list.rerender({ data: nextData, dataKey: "next", extraData: "incoming" });
            expect(effects).toEqual([
                { committedData: true, extraData: "incoming", knownSize: keyed ? 80 : undefined, nextPosition: 80 },
            ]);
            expect(list.nativeContentStyle()?.opacity).toBe(1);

            list.measureRows(() => 60);
            expect(list.ref.current?.getState().positionAtIndex(1)).toBe(60);
            expect(list.nativeContentStyle()?.opacity).toBe(1);
        } finally {
            list.unmount();
        }
    });
}

it("recalculates a retained fill when its first row measures during commit", async () => {
    function Row({ item }: { item: string }) {
        const ctx = useStateContext();
        useLayoutEffect(() => {
            if (item === "new-0") {
                updateItemSizes(ctx, { itemKey: item, size: { height: 125, width: 250 } });
            }
        }, [ctx, item]);
        return <div data-row={item} />;
    }

    const list = await mountList("ios", {
        data: ["old-0", "old-1", "old-2", "old-3"],
        estimatedItemSize: 50,
        getFixedItemSize: undefined,
        ListEmptyComponent: Empty,
        maintainVisibleContentPosition: false,
        renderItem: ({ item }) => <Row item={item} />,
    });
    try {
        list.mount();
        list.layout(150);
        list.rerender({ data: [] });
        list.rerender({ data: ["new-0", "new-1", "new-2", "new-3"] });

        expect(list.ref.current?.getState().positionAtIndex(1)).toBe(125);
        expect(list.renderedRange()).toEqual([0, 1]);
    } finally {
        list.unmount();
    }
});

const rows = Array.from({ length: 30 }, (_, i) => String(i));
type List = Awaited<ReturnType<typeof mountList>>;

function installNativeScrollSurface() {
    spyOn(platformScroll, "doScrollTo").mockImplementation(nativeScroll.doScrollTo);
    spyOn(platformScroll, "prepareScroll").mockImplementation(nativeScroll.prepareScroll);
}

function settle(list: List, measure?: () => void) {
    // Echo each frame's final native command before advancing the fake clock.
    for (let frame = 0; frame < 16; frame++) {
        measure?.();
        const offset = list.scrollWrites.at(-1);
        if (offset !== undefined) {
            list.scrollWrites.length = 0;
            list.emitScroll(offset);
        }
        list.tick();
    }
}

it("retains measured rows above a refilled index target with recycling", async () => {
    installNativeScrollSurface();
    const list = await mountList("ios", {
        data: rows,
        estimatedItemSize: 50,
        getFixedItemSize: undefined,
        recycleItems: true,
    });
    const measure = () => list.measureRows((key) => (key === "7" ? 200 : 50));
    try {
        list.mount();
        list.layout(150);
        settle(list, measure);
        for (const offset of [150, 300, 400, 500, 650, 800]) {
            list.emitScroll(offset);
            settle(list, measure);
        }
        expect(list.ref.current!.getState().positionAtIndex(10)).toBe(650);
        list.rerender({ data: [] });
        list.emitScroll(0);
        list.tick();
        list.tick();
        list.rerender({ data: rows, initialScrollIndex: 10 });
        settle(list, measure);
        expect(list.ref.current!.getState().positionAtIndex(10)).toBe(650);
        expect(list.offset()).toBe(650);
    } finally {
        list.unmount();
    }
});

for (const showImmediately of [false, true]) {
    for (const mode of ["mount", "fill", "replace"] as const) {
        it(`uses uniform fixed sizes on ${mode} (showImmediately: ${showImmediately})`, async () => {
            const next = rows.map((key) => `new-${key}`);
            const list = await mountList("ios", {
                data: mode === "mount" ? next : mode === "fill" ? [] : rows,
                drawDistance: undefined,
                getFixedItemSize: () => 50,
                showImmediately,
            });
            try {
                list.mount();
                list.layout(150);
                settle(list);
                if (mode !== "mount") {
                    list.rerender({ data: next, dataKey: mode === "replace" ? "other" : undefined });
                    settle(list);
                }
                expect(list.nativeContentStyle()?.height).toBe(1500);
                expect(list.ref.current!.getState().contentLength).toBe(1500);
            } finally {
                list.unmount();
            }
        });
    }

    for (const mutate of [true, false]) {
        it(`replays the index after an empty version (in place: ${mutate}, showImmediately: ${showImmediately})`, async () => {
            installNativeScrollSurface();
            const data = rows.slice();
            const list = await mountList("ios", {
                data,
                dataVersion: 0,
                estimatedItemSize: 50,
                initialScrollIndex: 8,
                showImmediately,
            });
            try {
                list.mount();
                list.layout(150);
                settle(list);
                expect(list.offset()).toBe(400);
                list.emitScroll(400);
                if (mutate) data.length = 0;
                list.rerender({ data: mutate ? data : [], dataVersion: 1 });
                list.emitScroll(0);
                settle(list);
                if (mutate) data.push(...rows);
                list.rerender({ data: mutate ? data : rows.slice(), dataVersion: 2 });
                settle(list);
                expect(list.ref.current!.getState().scroll).toBe(400);
                expect(list.offset()).toBe(400);
            } finally {
                list.unmount();
            }
        });
    }
}

it("keeps estimated rows visible when another page arrives before measurement", async () => {
    const list = await mountList("ios", {
        data: [],
        estimatedItemSize: 50,
        getFixedItemSize: undefined,
        recycleItems: true,
        showImmediately: true,
    });
    try {
        list.mount();
        list.layout(150);
        list.rerender({ data: rows });
        list.tick();
        list.tick();
        const first = list.nativeContentStyle()?.opacity;
        list.rerender({ data: [...rows, "30"] });
        list.tick();
        list.tick();
        const second = list.nativeContentStyle()?.opacity;
        settle(list, () => list.measureRows(() => 50));
        expect([first, second, list.nativeContentStyle()?.opacity]).toEqual([1, 1, 1]);
    } finally {
        list.unmount();
    }
});

it("bounds key lookups when refilling a large array after measuring a previous page", async () => {
    let reads = 0;
    const list = await mountList("ios", {
        data: rows,
        estimatedItemSize: 50,
        getFixedItemSize: undefined,
        keyExtractor: (item) => {
            reads++;
            return item;
        },
        maintainVisibleContentPosition: false,
    });
    try {
        list.mount();
        list.layout(150);
        list.measureRows(() => 80);
        list.rerender({ data: [] });
        reads = 0;
        list.rerender({ data: Array.from({ length: 100_000 }, (_, index) => String(index)) });
        expect(list.ref.current!.getState().positionAtIndex(1)).toBe(80);
        expect(reads).toBeLessThan(100);
    } finally {
        list.unmount();
    }
});

it.each([true, false])("bounds key and fixed-size lookups on replacement (reused keys: %s)", async (reuseKeys) => {
    let keys = 0;
    let reads = 0;
    const list = await mountList("ios", {
        data: rows,
        getFixedItemSize: (item) => {
            reads++;
            return item.startsWith("new-") ? 75 : 50;
        },
        keyExtractor: (item) => {
            keys++;
            return reuseKeys ? item.replace("new-", "") : item;
        },
    });
    try {
        list.mount();
        list.layout(150);
        settle(list);
        keys = reads = 0;
        list.rerender({
            data: Array.from({ length: 10_000 }, (_, index) => `new-${index}`),
            dataKey: "next",
            extraData: reuseKeys ? "changed" : undefined,
        });
        settle(list);
        const state = list.ref.current!.getState();
        expect(state.positionAtIndex(1)).toBe(75);
        expect(state.contentLength).toBe(750_000);
        expect(keys).toBeLessThan(100);
        expect(reads).toBeLessThan(100);
    } finally {
        list.unmount();
    }
});

it("samples the new geometry when the first fill also changes columns", async () => {
    const list = await mountList("ios", { data: [], getFixedItemSize: () => 50 });
    try {
        list.mount();
        list.layout(150);
        list.rerender({ data: rows, numColumns: 2 });
        settle(list);
        const state = list.ref.current!.getState();
        expect(state.positionAtIndex(2)).toBe(50);
        expect(state.contentLength).toBe(750);
    } finally {
        list.unmount();
    }
});

it("uses incoming fixed sizes over a retained dynamic measurement with the same key", async () => {
    const list = await mountList("ios", {
        data: rows,
        estimatedItemSize: 50,
        getFixedItemSize: undefined,
    });
    try {
        list.mount();
        list.layout(150);
        list.measureRows(() => 80);
        list.rerender({ data: rows, dataKey: "other", getFixedItemSize: () => 75 });
        settle(list);
        const state = list.ref.current!.getState();
        expect(state.positionAtIndex(1)).toBe(75);
        expect(state.contentLength).toBe(2250);
    } finally {
        list.unmount();
    }
});

it("restores full-width rows after switching to a grid and back without rerendering unchanged content", async () => {
    const { LegendList } = await import("../../src/components/LegendList?show-immediately");
    const data = ["a", "b", "c", "d"];
    let renders = 0;
    const element = (
        <LegendList
            data={data}
            estimatedListSize={{ height: 400, width: 320 }}
            getFixedItemSize={() => 50}
            keyExtractor={(item) => item}
            recycleItems
            renderItem={({ item }) => {
                renders++;
                return <div data-row={item} />;
            }}
            renderScrollComponent={(props) => <>{props.children}</>}
            showImmediately
        />
    );
    let renderer!: ReactTestRenderer;
    const rowStyle = () => {
        let node = renderer.root.findByProps({ "data-row": "b" }).parent;
        while (node && !node.props.refView) node = node.parent;
        return node?.props.style;
    };
    try {
        act(() => {
            renderer = TestRenderer.create(element);
        });
        expect(rowStyle()).toMatchObject({ left: 0, right: 0 });
        const initial = renders;
        act(() => renderer.update(cloneElement(element, { numColumns: 2 })));
        expect(rowStyle()).toMatchObject({ left: "50%", width: "50%" });
        act(() => renderer.update(element));
        expect(rowStyle()).toMatchObject({ left: 0, right: 0 });
        expect(rowStyle().width).toBeUndefined();
        expect(renders).toBe(initial);
    } finally {
        act(() => renderer?.unmount());
    }
});
