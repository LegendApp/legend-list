import { describe, expect, it } from "bun:test";
import { ArrayDataAdapter, DataSourceAdapter } from "../../src/core/IndexedData";
import { getAlwaysRenderIndices } from "../../src/utils/getAlwaysRenderIndices";

const data = new ArrayDataAdapter(
    Array.from({ length: 5 }, (_, id) => ({ id: `item_${id}` })),
    (item) => item.id,
);

describe("getAlwaysRenderIndices", () => {
    it("looks up pinned keys without scanning or loading an indexed source", () => {
        const reads: number[] = [];
        const source = new DataSourceAdapter({
            getIndex: (key) => (key === "tail" ? 99999 : key === "stale" ? 5 : undefined),
            getItem: () => {
                throw new Error("pinning must not load an item");
            },
            getKey: (index) => {
                reads.push(index);
                return index === 99999 ? "tail" : String(index);
            },
            getLength: () => 100000,
            getRevision: () => 0,
            subscribe: () => () => {},
        });
        expect(getAlwaysRenderIndices({ keys: ["tail", "unknown", "stale", "tail"] }, source)).toEqual([99999]);
        expect(reads.length).toBeLessThanOrEqual(3);
    });

    it("merges overlapping ends, fractional counts and explicit indices", () => {
        expect(
            getAlwaysRenderIndices({ bottom: 2, indices: [2.4, -1, 5, NaN], keys: ["item_1"], top: 2.8 }, data, 1),
        ).toEqual([0, 1, 2, 3, 4]);
        expect(getAlwaysRenderIndices({ bottom: 1.9, indices: [2.7, NaN], top: Infinity }, data, NaN)).toEqual([2, 4]);
    });

    it("includes the anchored end space tail without explicit alwaysRender config", () => {
        expect(getAlwaysRenderIndices(undefined, data, 3)).toEqual([3, 4]);
    });

    it("dedupes and sorts explicit alwaysRender indices with the anchored end space tail", () => {
        const alwaysRender = {
            bottom: 1,
            indices: [0, 3],
            keys: ["item_2"],
        };

        expect(getAlwaysRenderIndices(alwaysRender, data, 3)).toEqual([0, 2, 3, 4]);
    });

    it("ignores out-of-range anchored end space indices", () => {
        expect(getAlwaysRenderIndices(undefined, data, 99)).toEqual([]);
        expect(getAlwaysRenderIndices(undefined, data, -1)).toEqual([]);
    });
});
