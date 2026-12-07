import { expect, it } from "bun:test";
import "../setup";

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
