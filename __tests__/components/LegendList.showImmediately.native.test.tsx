import { expect, it, spyOn } from "bun:test";
import "../setup";

import { cloneElement, createRef, Suspense, useLayoutEffect } from "react";
import { Animated } from "react-native";

import * as platformScroll from "../../src/core/doScrollTo";
import { doScrollTo as doNativeScrollTo } from "../../src/core/doScrollTo.native";
import { updateItemSizes } from "../../src/core/updateItemSizes";
import type { LooseScrollViewProps } from "../../src/platform/scrollview-types";
import { listen$, peek$, useStateContext } from "../../src/state/state";
import type { LegendListRef } from "../../src/types.base";
import TestRenderer, { act, type ReactTestRenderer } from "../helpers/testRenderer";
import { installFakeClock } from "../helpers/webScrollHarness";
import { Empty, mountList, positions } from "./LegendList.showImmediately.cases";

it("mounts visible fixed rows at their final positions before Fabric layout", async () => {
    const list = await mountList("ios");
    try {
        list.mount();
        expect(list.firstCommit()).toEqual(positions(0, 3));
        expect(list.state().lastLayout).toBeUndefined();
        expect(list.nativeContentStyle()?.transform).toEqual([{ translateX: 0 }]);
        list.layout(0);
        expect(list.state().lastLayout).toBeUndefined();
        expect(list.rows()).toEqual(list.firstCommit());
        list.layout(150);
        expect(list.rows()).toEqual(list.firstCommit());
        expect(list.scrollWrites).toEqual([]);
    } finally {
        list.unmount();
    }
});

it.each([undefined, false])(
    "waits for Fabric layout with fixed sizes when showImmediately is %s",
    async (showImmediately) => {
        const list = await mountList("ios", { showImmediately });
        try {
            list.mount();
            expect(list.firstCommit()).toEqual([]);
            expect(list.state().hasEstimatedInitialLayout).toBe(false);
            list.layout(150);
            expect(list.rows()).toEqual(positions(0, 3));
            expect(list.scrollWrites).toEqual([]);
        } finally {
            list.unmount();
        }
    },
);

it.each([75, 275])("corrects the Fabric range after measuring %d", async (estimatedHeight) => {
    const list = await mountList("ios", {
        estimatedListSize: { height: estimatedHeight, width: 250 },
        maintainVisibleContentPosition: true,
    });
    try {
        list.mount();
        expect(list.firstCommit()).toEqual(positions(0, Math.floor(estimatedHeight / 50)));
        list.layout(150);
        expect(list.renderedRange()).toEqual([0, 3]);
        const committed = positions(0, Math.max(3, Math.floor(estimatedHeight / 50)));
        expect(list.rows()).toEqual(committed);
        expect(list.scrollWrites).toEqual([]);
    } finally {
        list.unmount();
    }
});

it("uses the window width for a horizontal Fabric list", async () => {
    const list = await mountList("ios", { estimatedListSize: undefined, horizontal: true });
    try {
        list.mount();
        expect(list.firstCommit()).toEqual(positions(0, 7));
        list.layout(150);
        expect(list.renderedRange()).toEqual([0, 3]);
        expect(list.rows()).toEqual(positions(0, 7));
    } finally {
        list.unmount();
    }
});

it("mounts rows around the initial index on the first Fabric commit", async () => {
    const list = await mountList("ios", { initialScrollIndex: 10 });
    try {
        list.mount();
        expect(list.firstCommit()).toEqual(positions(10, 13));
        expect(list.offset()).toBe(500);
        list.layout(150);
        list.tick();
        expect(list.rows()).toEqual(positions(10, 13));
        expect(list.offset()).toBe(500);
    } finally {
        list.unmount();
    }
});

function searchResults(dataKey: string) {
    return { data: Array.from({ length: 100 }, (_, index) => dataKey + index), dataKey };
}

it("waits for the latest dataKey's rows to paint before widening the buffer", async () => {
    const list = await mountList("ios", { ...searchResults("a"), drawDistance: 300, showImmediately: false });
    try {
        list.mount();
        list.layout(150);
        list.tick(96);
        list.rerender(searchResults("b"));
        const firstRows = list.rows();
        expect(firstRows.map(([key]) => key)).toEqual(["b0", "b1", "b2", "b3", "b4"]);
        list.tick(99);
        expect(list.rows()).toEqual(firstRows);
        list.tick(1);
        expect(list.rows().length).toBeGreaterThan(firstRows.length);
    } finally {
        list.unmount();
    }
});

it("starts the prewarm delay at measurement even after a jump during replacement", async () => {
    const list = await mountList("ios", {
        ...searchResults("a"),
        drawDistance: 300,
        estimatedItemSize: 50,
        getFixedItemSize: undefined,
        showImmediately: false,
    });
    try {
        list.mount();
        list.layout(150);
        list.measureRows(() => 50);
        list.rerender(searchResults("b"));
        list.emitScroll(500);
        list.tick(80);
        list.measureRows(() => 50);
        const range = list.renderedRange();
        expect(range[0]).toBeGreaterThan(0);
        list.tick(99);
        expect(list.renderedRange()).toEqual(range);
        list.tick(1);
        expect(list.renderedRange()).not.toEqual(range);
    } finally {
        list.unmount();
    }
});

it("allows a larger buffer after a dataKey reset cancels prewarming at a small draw distance", async () => {
    const list = await mountList("ios", { ...searchResults("a"), drawDistance: 300, showImmediately: false });
    try {
        list.mount();
        list.layout(150);
        const results = searchResults("b");
        list.rerender({ ...results, drawDistance: 50 });
        list.tick(100);
        const smallRange = list.renderedRange();
        list.rerender({ ...results, drawDistance: 300 });
        list.emitScroll(50);
        expect(list.renderedRange()[1]).toBeGreaterThan(smallRange[1] + 1);
    } finally {
        list.unmount();
    }
});

it.each([
    { horizontal: false, length: 600, numColumns: 2, size: 250 },
    { horizontal: true, length: 300, numColumns: 1, size: 200 },
])(
    "reserves complete rows through the inclusive prewarm boundary %o",
    async ({ horizontal, length, numColumns, size }) => {
        const list = await mountList("ios", {
            drawDistance: 250,
            estimatedItemSize: size,
            estimatedListSize: horizontal ? { height: 250, width: length } : { height: length, width: 250 },
            getFixedItemSize: () => size,
            horizontal,
            numColumns,
            showImmediately: false,
        });
        try {
            list.mount();
            list.layout(length);
            const pooled = peek$(list.context(), "numContainersPooled");
            expect(list.rows().length).toBeLessThan(6 * numColumns);
            list.tick(100);
            list.tick(16);
            expect(list.rows()).toHaveLength(6 * numColumns);
            expect(peek$(list.context(), "numContainersPooled")).toBe(pooled);
        } finally {
            list.unmount();
        }
    },
);

it.each([
    { drawDistance: 50, estimatedItemSize: undefined, partial: false },
    { drawDistance: 250, estimatedItemSize: undefined, partial: false },
    { drawDistance: 250, estimatedItemSize: undefined, partial: true },
    { drawDistance: 250, estimatedItemSize: 100, partial: false },
])(
    "keeps the reserve when measuring rows with the default estimate %j",
    async ({ drawDistance, estimatedItemSize, partial }) => {
        const list = await mountList("ios", {
            ...searchResults("a"),
            drawDistance,
            estimatedItemSize,
            estimatedListSize: { height: 800, width: 250 },
            getFixedItemSize: partial ? (_item, index) => (index === 0 ? 50 : undefined) : undefined,
            showImmediately: false,
        });
        const warn = spyOn(console, "warn");
        try {
            list.mount();
            list.layout(800);
            const pooled = peek$(list.context(), "numContainersPooled");
            for (let i = 0; i < 3; i++) list.measureRows(() => 50);
            expect(list.rows().length).toBeGreaterThanOrEqual(16);
            list.tick(100);
            list.measureRows(() => 50);
            expect(peek$(list.context(), "numContainersPooled")).toBe(pooled);
            if (drawDistance === 250) {
                expect(list.rows().length).toBeGreaterThan(25);
            }
            expect(warn).not.toHaveBeenCalledWith(expect.stringContaining("estimatedItemSize"), expect.anything());
        } finally {
            warn.mockRestore();
            list.unmount();
        }
    },
);

// At 50 points per row, these windows use 31, 32 and 34 slots including the prewarm endpoint.
it.each([
    { drawDistance: 525, spare: 1 },
    { drawDistance: 550, spare: 0 },
    { drawDistance: 600, spare: 0 },
])("reuses the pool across resets and grows it for shorter rows %j", async ({ drawDistance, spare }) => {
    const list = await mountList("ios", {
        ...searchResults("a"),
        drawDistance,
        estimatedItemSize: 300,
        showImmediately: false,
    });
    const warn = spyOn(console, "warn");
    const prewarm = () => {
        list.tick(100);
        for (let frame = 0; frame < 8; frame++) list.tick();
    };
    try {
        list.mount();
        list.layout(150);
        const pooled = peek$(list.context(), "numContainersPooled");
        prewarm();
        expect(peek$(list.context(), "numContainersPooled")).toBe(pooled);
        const populated = list.rows().length;
        expect(pooled - peek$(list.context(), "numContainers")).toBe(spare);
        list.rerender(searchResults("b"));
        expect(list.rows().length).toBeLessThan(populated);
        prewarm();
        expect(list.rows()).toHaveLength(populated);
        expect(peek$(list.context(), "numContainersPooled")).toBe(pooled);

        list.rerender({ ...searchResults("c"), getFixedItemSize: () => 20 });
        prewarm();
        expect(list.rows().length).toBeGreaterThan(pooled);
        expect(peek$(list.context(), "numContainersPooled")).toBeGreaterThanOrEqual(list.rows().length);
        expect(warn).not.toHaveBeenCalledWith(expect.stringContaining("estimatedItemSize"), expect.anything());
    } finally {
        warn.mockRestore();
        list.unmount();
    }
});

it("renders a disjoint fling viewport and its sticky header before draw-distance prewarm", async () => {
    const list = await mountList("ios", {
        drawDistance: 300,
        showImmediately: false,
        stickyHeaderIndices: [0, 14],
    });
    const animations = Animated.Value.prototype;
    const originalInterpolate = animations.interpolate;
    try {
        animations.interpolate = ((config: unknown) => config) as typeof originalInterpolate;
        list.mount();
        list.layout(150);
        list.tick();
        const ctx = list.context();
        const { state } = ctx;
        expect(list.nativeContentStyle()?.transform).toEqual([{ translateX: 0 }]);
        expect(state.startNoBuffer).toBe(0);
        expect(peek$(ctx, "activeStickyIndex")).toBe(0);
        expect(state.scheduledWork.has("fullDrawDistancePrewarm")).toBe(true);

        list.emitScroll(0, "onScrollBeginDrag");
        list.emitScroll(20, "onScrollEndDrag");
        list.emitScroll(20, "onMomentumScrollBegin");
        list.tick();
        list.emitScroll(775);

        expect([state.startNoBuffer, state.endNoBuffer]).toEqual([15, 18]);
        expect(list.rows().filter(([, top]) => top! >= 750 && top! < 925)).toEqual(positions(15, 18));
        expect(peek$(ctx, "activeStickyIndex")).toBe(14);
        expect(state.didFullDrawDistancePrewarm).toBeFalsy();
        expect(state.scheduledWork.has("fullDrawDistancePrewarm")).toBe(true);
    } finally {
        list.unmount();
        if (originalInterpolate) animations.interpolate = originalInterpolate;
        else Reflect.deleteProperty(animations, "interpolate");
    }
});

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

it.each([true, false])(
    "preserves bootstrap sticky callback suppression (measured before fill: %s)",
    async (measured) => {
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
    },
);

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

it("retries a measured initial index with viewOffset before revealing it", async () => {
    spyOn(platformScroll, "doScrollTo").mockImplementation(doNativeScrollTo);
    const list = await mountList("ios", {
        data: Array.from({ length: 10 }, (_, index) => String(index)),
        drawDistance: 300,
        estimatedItemSize: 50,
        getFixedItemSize: undefined,
        initialScrollIndex: { index: 4, viewOffset: 13, viewPosition: 0.5 },
        showImmediately: false,
    });
    try {
        list.mount();
        const seed = list.offset();
        expect(seed).toBe(137);
        list.layout(150);
        expect(list.nativeContentStyle()?.transform).toEqual([{ translateX: -100000 }]);
        expect(list.scrollWrites).toEqual([]);

        const heights = [40, 70, 55, 65, 90, 60, 45, 70, 60, 50];
        list.measureRows((key) => heights[Number(key)]);
        for (let frame = 0; frame < 6 && !list.scrollWrites.length; frame++) list.tick();
        // Row 4 starts at 230. Centering a 90px row in 150px leaves 30px, plus the 13px viewOffset.
        expect(list.scrollWrites).toEqual([187]);
        list.emitScroll(seed);
        list.tick();
        const writesBeforeResize = list.scrollWrites.length;
        list.measureRows((key) => (key === "4" ? 130 : undefined));

        for (let frame = 0; frame < 8 && list.scrollWrites.length === writesBeforeResize; frame++) list.tick();
        expect(list.scrollWrites.slice(writesBeforeResize)).toEqual([207]);
        expect(list.nativeContentStyle()?.transform).toEqual([{ translateX: -100000 }]);
        list.emitScroll(list.offset());
        list.tick();

        expect(list.nativeContentStyle()?.transform).toEqual([{ translateX: 0 }]);
        expect(list.state().scroll).toBe(207);
        expect(list.state().sizesKnown.get("4")).toBe(130);
        const targetTop = list.rows().find(([key]) => key === "4")?.[1];
        expect(targetTop).toBe(230);
        expect(targetTop! - list.offset()).toBe(23);
    } finally {
        list.unmount();
    }
});

it("lets a drag take over from a silent Android initial-scroll retry", async () => {
    spyOn(platformScroll, "doScrollTo").mockImplementation(doNativeScrollTo);
    const list = await mountList("android", {
        drawDistance: 300,
        estimatedItemSize: 50,
        getFixedItemSize: undefined,
        initialScrollIndex: { index: 4, viewOffset: 13, viewPosition: 0.5 },
        showImmediately: false,
    });
    try {
        list.mount();
        list.layout(150);
        list.measureRows((key) => (key === "4" ? 90 : 50));
        for (let frame = 0; frame < 8 && list.scrollWrites.length < 2; frame++) list.tick();
        // The measured destination is 157px. Android nudges by 1px when the dispatch is silent.
        expect(list.scrollWrites).toEqual([157, 156]);
        expect(list.nativeContentStyle()?.transform).toEqual([{ translateX: -100000 }]);

        list.emitScroll(156, "onScrollBeginDrag");
        list.emitScroll(425);
        list.tick();
        list.emitScroll(475, "onScrollEndDrag");
        for (let frame = 0; frame < 8; frame++) list.tick();

        expect(list.scrollWrites).toEqual([157, 156]);
        expect(list.nativeContentStyle()?.transform).toEqual([{ translateX: 0 }]);
        expect(list.state().scroll).toBe(475);
        expect(list.rows().filter(([, top]) => top! > 425 && top! < 625)).toEqual([
            ["8", 440],
            ["9", 490],
            ["10", 540],
            ["11", 590],
        ]);
    } finally {
        list.unmount();
    }
});

it("does not deliver an older trailing onScroll event after throttling is turned off", async () => {
    const received: number[] = [];
    const list = await mountList("ios", {
        onScroll: (event) => received.push(event.nativeEvent.contentOffset.y),
        scrollEventThrottle: 64,
    });
    const now = spyOn(Date, "now").mockReturnValue(1000);
    try {
        list.mount();
        list.layout(150);
        list.emitScroll(50);
        list.emitScroll(100);
        expect(received).toEqual([50]);

        list.rerender({ scrollEventThrottle: 0 });
        list.emitScroll(150);
        for (let frame = 0; frame < 5; frame++) list.tick();

        expect(received).toEqual([50, 150]);
    } finally {
        now.mockRestore();
        list.unmount();
    }
});

it("keeps recycled rows and their subscribers aligned through a prepend and a row resize", async () => {
    const data = Array.from({ length: 30 }, (_, index) => String(index));
    const list = await mountList("ios", {
        data,
        drawDistance: 100,
        estimatedItemSize: 50,
        getFixedItemSize: (item) => (item === "10" ? undefined : 50),
        maintainVisibleContentPosition: true,
        recycleItems: true,
    });
    const unsubscribe: (() => void)[] = [];
    try {
        list.mount();
        list.layout(150);
        for (let frame = 0; frame < 8; frame++) list.tick();
        const ctx = list.context();
        const firstAssignments = [...ctx.state.containerItemKeys];
        list.emitScroll(550);
        list.measureRows((key) => (key === "10" ? 50 : undefined));
        list.tick();
        expect(
            firstAssignments.some(([key, slot]) => {
                const nextKey = peek$(ctx, `containerItemKey${slot}`);
                return nextKey !== undefined && nextKey !== key;
            }),
        ).toBe(true);

        // Model the native offset shift as the ScrollAdjust spacer moves.
        let nativeOffset = list.offset();
        let previousAdjust = peek$(ctx, "scrollAdjust") ?? 0;
        unsubscribe.push(
            listen$(ctx, "scrollAdjust", (adjust) => {
                nativeOffset += adjust - previousAdjust;
                previousAdjust = adjust;
            }),
        );
        const snapshots: [string | undefined, number | undefined, unknown, number | undefined][] = [];
        for (let slot = 0; slot < peek$(ctx, "numContainersPooled"); slot++) {
            const key = `containerItemKey${slot}` as const;
            const index = `containerItemIndex${slot}` as const;
            const item = `containerItemData${slot}` as const;
            const position = `containerPosition${slot}` as const;
            const observe = () =>
                snapshots.push([peek$(ctx, key), peek$(ctx, index), peek$(ctx, item), peek$(ctx, position)]);
            unsubscribe.push(
                listen$(ctx, key, observe),
                listen$(ctx, index, observe),
                listen$(ctx, item, observe),
                listen$(ctx, position, observe),
            );
        }

        const paged = ["30", "31", "32", ...data];
        const anchorSlot = ctx.state.containerItemKeys.get("11")!;
        const resizedIndex = paged.indexOf("10");
        const checkPage = (growth: number) => {
            expect(list.nativeContentStyle()?.height).toBe(1650 + growth);
            expect(nativeOffset).toBe(700 + growth);
            expect(ctx.state.scroll).toBe(nativeOffset);
            expect(ctx.state.containerItemKeys.get("11")).toBe(anchorSlot);
            expect(list.rows().filter(([, top]) => top! >= nativeOffset && top! < nativeOffset + 150)).toEqual([
                ["11", nativeOffset],
                ["12", nativeOffset + 50],
                ["13", nativeOffset + 100],
            ]);
            expect(snapshots.length).toBeGreaterThan(0);
            for (const [key, index, item, position] of snapshots) {
                if (index === undefined) {
                    expect([key, item]).toEqual([undefined, undefined]);
                } else {
                    const expectedPosition = index * 50 + (index > resizedIndex ? growth : 0);
                    expect([key, item, position]).toEqual([paged[index], paged[index], expectedPosition]);
                }
            }
        };

        expect(list.rows()).toContainEqual(["11", 550]);
        list.rerender({ data: paged });
        checkPage(0);
        list.emitScroll(nativeOffset);
        snapshots.length = 0;

        list.measureRows((key) => (key === "10" ? 90 : undefined));
        checkPage(40);
        list.emitScroll(nativeOffset);
        expect(ctx.state.scroll).toBe(740);
        expect(ctx.state.sizesKnown.get("10")).toBe(90);
    } finally {
        for (const stop of unsubscribe) stop();
        list.unmount();
    }
});

it("keeps a surviving row anchored when a reversed fling loses its first fully visible row", async () => {
    const data = Array.from({ length: 30 }, (_, index) => String(index));
    const list = await mountList("ios", {
        data,
        drawDistance: 300,
        estimatedItemSize: 50,
        getFixedItemSize: (item) => (item === "10" ? undefined : 50),
        maintainVisibleContentPosition: true,
        recycleItems: true,
        showImmediately: false,
    });
    try {
        list.mount();
        list.layout(150);
        list.tick();
        list.emitScroll(1100);
        list.emitScroll(575);
        const ctx = list.context();
        expect(ctx.state.didFullDrawDistancePrewarm).toBeFalsy();
        expect(list.rows()).toContainEqual(["12", 600]);
        expect(list.rows()).toContainEqual(["13", 650]);

        list.rerender({ data: ["older-a", "older-b", ...data.filter((item) => item !== "12")] });
        expect(list.rows()).toContainEqual(["13", 700]);
        // Moving the native adjustment spacer shifts the surface from 575px to 625px.
        expect(peek$(ctx, "scrollAdjust")).toBe(50);
        list.emitScroll(625);

        list.measureRows((key) => (key === "10" ? 85 : undefined));
        expect(peek$(ctx, "scrollAdjust")).toBe(85);
        list.emitScroll(660);
        for (let frame = 0; frame < 12; frame++) list.tick();

        expect(list.nativeContentStyle()?.height).toBe(1585);
        expect(list.state().scroll).toBe(660);
        expect(list.rows()).toContainEqual(["8", 500]);
        expect(list.rows()).toContainEqual(["13", 735]);
        expect(list.rows().some(([key]) => key === "12")).toBe(false);
        expect(list.scrollWrites).toEqual([]);
    } finally {
        list.unmount();
    }
});

it("lands an absolute scroll when a preceding data shrink is still waiting for the native clamp", async () => {
    spyOn(platformScroll, "doScrollTo").mockImplementation(doNativeScrollTo);
    const data = Array.from({ length: 30 }, (_, index) => String(index));
    const visible: string[] = [];
    const list = await mountList("ios", {
        data,
        maintainVisibleContentPosition: true,
        onFirstVisibleItemChanged: ({ item }) => visible.push(item),
        recycleItems: true,
    });
    try {
        list.mount();
        list.layout(150);
        list.tick();
        list.emitScroll(1200);
        list.rerender({ data: data.slice(5) });
        expect(list.nativeContentStyle()?.height).toBe(1250);
        // The trim displaced the anchor by 250px. The list applies 150px and waits for the clamp.
        const ctx = list.context();
        expect(peek$(ctx, "scrollAdjust")).toBe(-150);
        expect(list.scrollWrites).toEqual([]);

        visible.length = 0;
        const handle = list.ref.current!;
        let landing!: Promise<void>;
        act(() => {
            landing = handle.scrollToOffset({ animated: false, offset: 500 });
        });
        for (let frame = 0; frame < 10 && !list.scrollWrites.length; frame++) list.tick();
        expect(list.scrollWrites).toEqual([500]);
        expect(visible).toEqual(["15"]);
        list.emitScroll(500);
        list.tick();

        expect(peek$(ctx, "scrollAdjust")).toBe(-150);
        expect(handle.getState().scroll).toBe(500);
        expect(list.rows().filter(([, top]) => top! >= 500 && top! < 650)).toEqual([
            ["15", 500],
            ["16", 550],
            ["17", 600],
        ]);
        await landing;
    } finally {
        list.unmount();
    }
});

it("delivers each edge after crossing back from the middle by the last pixel", async () => {
    const calls: Array<["start" | "end", number]> = [];
    const list = await mountList("ios", {
        maintainVisibleContentPosition: false,
        onEndReached: ({ distanceFromEnd }) => calls.push(["end", distanceFromEnd]),
        onEndReachedThreshold: 0.1,
        onStartReached: ({ distanceFromStart }) => calls.push(["start", distanceFromStart]),
        onStartReachedThreshold: 0.1,
    });
    try {
        list.mount();
        list.layout(150);
        list.tick();
        expect(calls).toEqual([["start", 0]]);

        for (const offset of [550, 800, 1334]) list.emitScroll(offset);
        expect(calls).toEqual([["start", 0]]);
        list.emitScroll(1335);
        expect(calls).toEqual([
            ["start", 0],
            ["end", 15],
        ]);

        // A short reversal leaves the hysteresis window and can rearm the same edge.
        for (const offset of [1320, 1334, 1335, 1336, 550, 16]) list.emitScroll(offset);
        expect(calls).toEqual([
            ["start", 0],
            ["end", 15],
            ["end", 15],
        ]);
        list.emitScroll(15);
        expect(calls).toEqual([
            ["start", 0],
            ["end", 15],
            ["end", 15],
            ["start", 15],
        ]);
    } finally {
        list.unmount();
    }
});

it("mounts an empty component, then allocates arriving data before Fabric layout", async () => {
    const list = await mountList("ios", { data: [], ListEmptyComponent: Empty });
    try {
        list.mount();
        expect(list.firstCommit()).toEqual([]);
        expect(JSON.stringify(list.tree())).toContain('"data-empty":true');
        expect(list.state().containerItemKeys.size).toBe(0);
        list.rerender({ data: ["50", "51", "52"] });
        expect(list.rows()).toEqual(positions(0, 2, 50));
        list.layout(150);
        expect(list.rows()).toEqual(positions(0, 2, 50));
    } finally {
        list.unmount();
    }
});

it.each([true, false])(
    "keeps a retained estimated fill visible while rows measure (explicit keys: %s)",
    async (keyed) => {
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
                        extraData: peek$(ctx, "extraData"),
                        knownSize: ctx.state.sizesKnown.get("0"),
                        nextPosition: ctx.state.positions[1],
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
            expect(list.nativeContentStyle()?.transform).toEqual([{ translateX: 0 }]);

            list.measureRows(() => 60);
            expect(list.ref.current?.getState().positionAtIndex(1)).toBe(60);
            expect(list.nativeContentStyle()?.transform).toEqual([{ translateX: 0 }]);
        } finally {
            list.unmount();
        }
    },
);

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

it("replaces provisional Fabric rows before layout without preserving a stale anchor", async () => {
    const list = await mountList("ios", { maintainVisibleContentPosition: true });
    try {
        list.mount();
        expect(list.firstCommit()).toEqual(positions(0, 3));
        list.rerender({ data: ["100", "101", "102"] });
        expect(list.rows()).toEqual(positions(0, 2, 100));
        list.layout(250);
        expect(list.rows()).toEqual(positions(0, 2, 100));
        expect(list.scrollWrites).toEqual([]);
    } finally {
        list.unmount();
    }
});

it("keeps legacy allocation unchanged with the opt-in", async () => {
    const list = await mountList("ios", {}, true);
    try {
        list.mount();
        expect(list.firstCommit()).toEqual(positions(0, 3));
        list.layout(150);
        expect(list.rows()).toEqual(positions(0, 3));
    } finally {
        list.unmount();
    }
});

it("shows the estimated short-list end padding and corrects it with real layout", async () => {
    const list = await mountList("ios", { alignItemsAtEnd: true, data: ["0", "1"] });
    try {
        list.mount();
        expect(list.firstCommit()).toEqual(positions(0, 1));
        expect(list.endPadding()).toBe(50);
        list.layout(100);
        expect(list.endPadding()).toBe(0);
        expect(list.rows()).toEqual(positions(0, 1));
        expect(list.scrollWrites).toEqual([]);
    } finally {
        list.unmount();
    }
});

it("mounts tail rows before Fabric layout and corrects the end target", async () => {
    const list = await mountList("ios", { initialScrollAtEnd: true });
    try {
        list.mount();
        expect(list.firstCommit()).toEqual(positions(27, 29));
        expect(list.offset()).toBe(1350);
        list.layout(250);
        for (let frame = 0; frame < 6; frame++) list.tick();
        expect(list.rows()).toEqual(positions(25, 29));
        expect(list.offset()).toBe(1250);
    } finally {
        list.unmount();
    }
});
