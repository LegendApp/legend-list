import { expect, it } from "bun:test";
import "../setup";

import { syncLayoutStoreState } from "@/core/layoutStoreLifecycle";
import { seekPastFixedRow } from "./LegendList.fixedSizeSeek.cases";
import { mountList } from "./LegendList.showImmediately.cases";

it.each([1, 2])("keeps a disjoint seek's destination when it resolves a fixed row (%d columns)", (numColumns) =>
    seekPastFixedRow("ios", numColumns),
);

it("aligns a shifted initial index by its fixed size when the target is outside the first viewport", async () => {
    const list = await mountList("ios", {
        data: Array.from({ length: 300 }, (_, index) => String(index)),
        drawDistance: 0,
        estimatedItemSize: 100,
        estimatedListSize: { height: 500, width: 250 },
        getFixedItemSize: (item: string) => (item === "150" ? 300 : 100),
        initialScrollIndex: { index: 150, viewOffset: 1000, viewPosition: 0.5 },
    });
    try {
        list.mount();
        // Row 150 starts at 15,000; 1,000 above it, less half the 200 points it leaves free.
        expect(list.offset()).toBe(13900);
        list.layout(500);
        for (let frame = 0; frame < 8; frame++) list.tick();
        expect(list.offset()).toBe(13900);
    } finally {
        list.unmount();
    }
});

it("holds the only previous row still on screen after a partly overlapping seek", async () => {
    const list = await mountList("ios", {
        data: Array.from({ length: 200 }, (_, index) => String(index)),
        drawDistance: 350,
        estimatedItemSize: 100,
        estimatedListSize: { height: 400, width: 250 },
        getFixedItemSize: (item: string) => (item === "51" ? 200 : 100),
        maintainVisibleContentPosition: true,
        showImmediately: false,
    });
    try {
        list.mount();
        list.layout(400);
        list.measureRows(() => 100);
        for (let frame = 0; frame < 8; frame++) list.tick();
        const state = list.state();
        const store = state.layoutStoreRuntime!.store;
        store.setMeasuredSize(51, 100);
        syncLayoutStoreState(list.context());
        list.emitScroll(5000);
        for (let frame = 0; frame < 4; frame++) list.tick();
        expect(state.idsInView).toEqual(["50", "51", "52", "53"]);
        // Rows 51 and 53 become unresolved, so this pass resolves row 51 above the one survivor, row 53.
        for (const index of [51, 53]) {
            store.clearKnownSize(index);
            state.sizesKnown.delete(String(index));
            state.sizes.delete(String(index));
        }
        const before = store.getOffset(53) - 5350;
        list.emitScroll(5350);
        expect(store.getSize(51)).toBe(200);
        expect(store.getOffset(53) - state.scroll).toBe(before);
    } finally {
        list.unmount();
    }
});

it("keeps a distant initial index shift sparse through the first native commit", async () => {
    let calls = 0;
    const list = await mountList("ios", {
        data: Array.from({ length: 20000 }, (_, index) => String(index)),
        drawDistance: 0,
        estimatedItemSize: 100,
        estimatedListSize: { height: 500, width: 250 },
        getFixedItemSize: () => {
            calls++;
            return 100;
        },
        initialScrollIndex: { index: 10000, viewOffset: 500000 },
    });
    try {
        list.mount();
        expect(list.offset()).toBe(500000);
        expect(calls).toBeLessThan(100);
    } finally {
        list.unmount();
    }
});

// 19a4aafc asks four times for this row; the leading sample covers the end target.
it("asks a one-row end start no more often than before for its fixed size", async () => {
    let calls = 0;
    const list = await mountList("ios", {
        data: ["0"],
        drawDistance: 0,
        estimatedItemSize: 0,
        getFixedItemSize: () => {
            calls++;
            return 0;
        },
        initialScrollAtEnd: true,
    });
    try {
        list.mount();
        list.layout(500);
        for (let frame = 0; frame < 8; frame++) list.tick();
        expect(calls).toBeLessThanOrEqual(4);
    } finally {
        list.unmount();
    }
});

it.each([false, true])(
    "mounts a sized row behind a zero-size span at an end start (alignItemsAtEnd: %s)",
    async (alignItemsAtEnd) => {
        const size = (key: string) => (key === "0" ? undefined : key === "1900" ? 400 : key === "1999" ? 100 : 0);
        const list = await mountList("ios", {
            alignItemsAtEnd,
            data: Array.from({ length: 2000 }, (_, index) => String(index)),
            drawDistance: 0,
            estimatedItemSize: 0,
            estimatedListSize: { height: 500, width: 500 },
            getFixedItemSize: size,
            initialScrollAtEnd: true,
        });
        const sizedRows = (rows: Array<[string, number | undefined]> | undefined) =>
            rows?.filter(([key]) => size(key) !== 0);
        try {
            list.mount();
            expect(sizedRows(list.firstCommit())).toEqual([
                ["1900", 0],
                ["1999", 400],
            ]);
            list.layout(500);
            for (let frame = 0; frame < 8; frame++) list.tick();
            list.measureRows((key) => size(key) ?? 0);
            for (let frame = 0; frame < 8; frame++) list.tick();
            expect(list.offset()).toBe(0);
            expect(list.endPadding()).toBe(0);
            expect(sizedRows(list.rows())).toEqual([
                ["1900", 0],
                ["1999", 400],
            ]);
        } finally {
            list.unmount();
        }
    },
);
