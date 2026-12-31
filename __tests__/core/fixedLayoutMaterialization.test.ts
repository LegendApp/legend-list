import { expect, it } from "bun:test";
import {
    materializeFixedLayoutStoreRangeAtOffsets,
    materializeStartSeekPrefix,
    sampleFixedItemSizes,
} from "../../src/core/fixedLayoutMaterialization";
import { createListLayout } from "../../src/core/LayoutStore";
import { PrefixLayoutStore } from "../../src/core/PrefixLayoutStore";
import { RowLayoutStore } from "../../src/core/RowLayoutStore";
import { createMockContext } from "../__mocks__/createMockContext";

it.each([
    { estimatedItemSize: 0.125, expectedReads: 4, expectedSize: 86.125, scrollAxisGap: 0 },
    { estimatedItemSize: 0, expectedReads: 4, expectedSize: 86.125, scrollAxisGap: 0.125 },
    { estimatedItemSize: 0, expectedReads: 4, expectedSize: 86.125, scrollAxisGap: 0 },
    { estimatedItemSize: 100, expectedReads: 3, expectedSize: 100, scrollAxisGap: 0 },
])(
    "bounds start seek with estimate $estimatedItemSize and axis gap $scrollAxisGap",
    ({ estimatedItemSize, expectedReads, expectedSize, scrollAxisGap }) => {
        const length = 2001;
        const scalar = 86.125;
        const store = new PrefixLayoutStore(length, scalar);
        store.setMeasuredSize(0, 40);
        const reads: number[] = [];
        const ctx = createMockContext(
            { readyToRender: true, totalSize: store.getTotalSize() },
            {
                averageSizes: { short: { avg: 42, num: 1 } },
                lastNativeScroll: 500,
                layout: createListLayout(store, estimatedItemSize + scrollAxisGap),
                props: {
                    dataSource: {
                        getItem: (index) => {
                            reads.push(index);
                            return "unseen";
                        },
                        getKey: String,
                        getLength: () => length,
                        getRevision: () => 0,
                        subscribe: () => () => {},
                    },
                    drawDistance: 50,
                    estimatedItemSize,
                    getItemType: (item: string) => item,
                },
                scrollBufferDirection: -1,
                scrollingTo: { animated: false, clampToContentContainerMinSize: true, offset: 0 },
                scrollLength: 300,
            },
        );
        ctx.scrollAxisGap = scrollAxisGap;

        const didChange = materializeStartSeekPrefix(ctx, { itemOffset: 0, targetOffset: 0 });
        expect(reads).toHaveLength(expectedReads);
        expect(didChange).toBe(expectedSize > scalar);
        expect(reads[0]).toBe(1);
        expect(store.getSize(1)).toBe(expectedSize);
        expect(store.getOffset(2)).toBe(40 + expectedSize);
        expect(store.getSize(length - 1)).toBe(scalar);
    },
);

it("refines only unknown rows in the requested window and keeps type estimates out of measurements", () => {
    const length = 100_000;
    const store = new PrefixLayoutStore(length, 100);
    const reads: number[] = [];
    const ctx = createMockContext(
        {},
        {
            averageSizes: { photo: { avg: 200, num: 5 }, text: { avg: 50, num: 12 } },
            layout: createListLayout(store),
            props: {
                dataSource: {
                    getItem: (index) => {
                        reads.push(index);
                        return index === 50004 ? "photo" : "text";
                    },
                    getKey: String,
                    getLength: () => length,
                    getRevision: () => 0,
                    subscribe: () => () => {},
                },
                getItemType: (type: string) => type,
            },
        },
    );
    store.setMeasuredSize(50001, 80);
    store.setCachedSize(50002, 90);
    const prepare = () => materializeFixedLayoutStoreRangeAtOffsets(ctx, 5000000, 5000350, new Map(), true);
    expect(prepare()).toEqual({ didChange: true, range: { end: 50004, start: 50000 } });
    expect(reads).toEqual([50000, 50003, 50004]);
    expect(store.getMeasuredCount()).toBe(1);
    expect(store.getSize(50001)).toBe(80);
    expect(store.getSize(50002)).toBe(90);
    expect(store.getSize(50004)).toBe(200);
    expect(store.getSize(50005)).toBe(100);
    ctx.state.averageSizes.text.avg = 35;
    expect(prepare().didChange).toBe(false);
    expect(store.getSize(50000)).toBe(50);
    expect(reads).toHaveLength(3);
});

it("keeps the scalar fallback for unseen types and replaces grid hints with real measurements", () => {
    const store = new RowLayoutStore({ estimatedSize: 100, length: 4, numColumns: 2 });
    const ctx = createMockContext(
        {},
        {
            averageSizes: { photo: { avg: 200, num: 2 } },
            layout: createListLayout(store),
            props: {
                data: ["photo", "caption", "caption", "photo"],
                getItemType: (item: string) => item,
                numColumns: 2,
            },
        },
    );
    expect(materializeFixedLayoutStoreRangeAtOffsets(ctx, 0, 80, new Map()).didChange).toBe(false);
    expect(materializeFixedLayoutStoreRangeAtOffsets(ctx, 0, 80, new Map(), true).didChange).toBe(true);
    expect(store.getSize(0)).toBe(200);
    expect(store.hasKnownSize(1)).toBe(false);
    expect(store.getSize(1)).toBe(100);
    expect(store.getOffset(2)).toBe(200);
    expect(store.getMeasuredCount()).toBe(0);
    store.setMeasuredSize(0, 160);
    expect(store.getOffset(2)).toBe(160);
    expect(store.getMeasuredCount()).toBe(1);
});

it("returns 0 from sampleFixedItemSizes when the list is empty", () => {
    const store = new PrefixLayoutStore(0, 100);
    const ctx = createMockContext(
        {},
        {
            layout: createListLayout(store),
            props: {
                data: [],
                estimatedItemSize: 100,
                getFixedItemSize: () => 60,
            },
        },
    );

    expect(sampleFixedItemSizes(ctx)).toBe(0);
    expect(store.getEstimatedSize()).toBe(100);
});
