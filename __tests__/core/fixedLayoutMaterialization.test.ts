import { expect, it } from "bun:test";
import { materializeStartSeekPrefix } from "../../src/core/fixedLayoutMaterialization";
import { LayoutStoreRuntime } from "../../src/core/LayoutStoreRuntime";
import { PrefixLayoutStore } from "../../src/core/PrefixLayoutStore";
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
                layoutStoreRuntime: new LayoutStoreRuntime(store, estimatedItemSize + scrollAxisGap),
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
