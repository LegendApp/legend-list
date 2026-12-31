import { describe, expect, it } from "bun:test";
import { calculateOffsetWithOffsetPosition } from "@/core/calculateOffsetWithOffsetPosition";
import { Signal } from "@/state/Signal";

function createTestContext(overrides: {
    estimatedItemSize: number;
    layoutSize?: number;
    scrollAxisGap: number;
    scrollLength: number;
}) {
    const data = [{ id: "0" }, { id: "1" }, { id: "2" }];
    const values = new Map<any, any>([
        ["headerSize", 0],
        ["footerSize", 0],
        ["totalSize", 0],
        [Signal.alignItemsAtEndPadding, 0],
        [Signal.stylePaddingTop, 0],
        [Signal.stylePaddingBottom, 0],
    ]);
    const state: any = {
        indexedData: { array: data, getLength: () => data.length },
        layout: {
            getSize: () => overrides.layoutSize,
            hasIndex: () => overrides.layoutSize !== undefined,
        },
        props: {
            data,
            estimatedItemSize: overrides.estimatedItemSize,
            horizontal: false,
            stylePaddingBottom: 0,
            stylePaddingTop: 0,
        },
        scrollLength: overrides.scrollLength,
        totalSize: 0,
    };
    return {
        listeners: new Map(),
        scrollAxisGap: overrides.scrollAxisGap,
        state,
        values,
    } as any;
}

describe("calculateOffsetWithOffsetPosition with scrollAxisGap", () => {
    it("does not subtract scrollAxisGap from estimatedItemSize when layoutSize is unavailable", () => {
        const ctx = createTestContext({
            estimatedItemSize: 100,
            layoutSize: undefined,
            scrollAxisGap: 16,
            scrollLength: 500,
        });

        // viewPosition=1 should align a 100px estimated item flush to the bottom: 1000 - (500 - 100) = 600
        expect(calculateOffsetWithOffsetPosition(ctx, 1000, { index: 1, viewPosition: 1 })).toBe(600);
        // viewPosition=0.5 should center it: 1000 - 0.5 * (500 - 100) = 800
        expect(calculateOffsetWithOffsetPosition(ctx, 1000, { index: 1, viewPosition: 0.5 })).toBe(800);
    });

    it("still subtracts scrollAxisGap from a measured layoutSize that includes the gap", () => {
        const ctx = createTestContext({
            estimatedItemSize: 100,
            layoutSize: 116, // 100px item + 16px scrollAxisGap
            scrollAxisGap: 16,
            scrollLength: 500,
        });

        expect(calculateOffsetWithOffsetPosition(ctx, 1000, { index: 1, viewPosition: 1 })).toBe(600);
        expect(calculateOffsetWithOffsetPosition(ctx, 1000, { index: 1, viewPosition: 0.5 })).toBe(800);
    });
});
