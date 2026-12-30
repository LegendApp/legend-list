import { beforeEach, describe, expect, it, mock } from "bun:test";
import "../setup";

import type { StateContext } from "../../src/state/state";
import type { InternalState } from "../../src/types.internal";
import { getItemSizeAtIndex, getKnownOrFixedItemSize } from "../../src/utils/getItemSize";
import { createMockContext } from "../__mocks__/createMockContext";

describe("getItemSize", () => {
    let mockCtx: StateContext;
    let mockState: InternalState;

    beforeEach(() => {
        mockCtx = createMockContext(
            { scrollingTo: undefined },
            {
                averageSizes: { "": { avg: 80, num: 1 } },
                props: {
                    data: [{ id: 0 }],
                    estimatedItemSize: 50,
                },
            },
        );
        mockState = mockCtx.state;
    });

    it("looks up authoritative sizes without reading the source again", () => {
        const getItem = mock((index: number) => ({ index }));
        mockState.props.dataSource = {
            getItem,
            getKey: (index) => String(index),
            getLength: () => 4,
            getRevision: () => 0,
            subscribe: () => () => {},
        };

        mockState.sizesKnown.set("0", 0);
        expect(getKnownOrFixedItemSize(mockCtx, 0)).toBe(0);
        expect(getKnownOrFixedItemSize(mockCtx, 1)).toBeUndefined();
        expect(getItemSizeAtIndex(mockCtx, 1)).toBe(50);
        expect(getItem).not.toHaveBeenCalled();

        mockState.props.getFixedItemSize = (item) => 74 + item.index;
        expect(getItemSizeAtIndex(mockCtx, 1)).toBe(75);
        expect(getKnownOrFixedItemSize(mockCtx, 1)).toBe(75);
        expect(getItemSizeAtIndex(mockCtx, 1)).toBe(75);
        expect(getItem.mock.calls).toEqual([[1]]);
    });

    it("leaves the scroll target size unresolved without a measurement or an estimate", () => {
        mockState.props.estimatedItemSize = undefined;
        expect(getItemSizeAtIndex(mockCtx, 0)).toBeUndefined();
        expect(mockState.sizes.size).toBe(0);
    });

    it("uses an empty string as a valid fixed-size key", () => {
        mockCtx.scrollAxisGap = 1;
        mockState.props.getFixedItemSize = () => 70;
        mockState.props.keyExtractor = () => "";
        expect(getItemSizeAtIndex(mockCtx, 0)).toBe(71);
        expect(mockState.sizesKnown.get("")).toBe(71);
        expect(mockState.fixedItemSizeKeys?.has("")).toBe(true);
    });

    it("returns known measured size without mutating the estimate cache", () => {
        mockState.sizesKnown.set("item_0", 75);

        const result = getItemSizeAtIndex(mockCtx, 0);

        expect(result).toBe(75);
        expect(mockState.sizes.has("item_0")).toBe(false);
    });

    it("returns retained estimate without adding scroll-axis gap", () => {
        mockCtx.scrollAxisGap = 16;
        mockState.sizes.set("item_0", 65);

        const result = getItemSizeAtIndex(mockCtx, 0);

        expect(result).toBe(65);
    });

    it("prefers a known measurement over a retained estimate", () => {
        mockState.sizesKnown.set("item_0", 75);
        mockState.sizes.set("item_0", 90);
        expect(getItemSizeAtIndex(mockCtx, 0)).toBe(75);
    });

    it("uses authoritative fixed size before a retained estimate", () => {
        mockState.sizes.set("item_0", 90);
        mockState.props.getFixedItemSize = () => 150;

        const result = getItemSizeAtIndex(mockCtx, 0);

        expect(result).toBe(150);
        expect(mockState.sizesKnown.get("item_0")).toBe(150);
        expect(mockState.sizes.has("item_0")).toBe(false);
    });

    it("uses fixed size as authoritative and promotes it to known size", () => {
        mockState.sizes.set("item_0", 90);
        mockState.props.getFixedItemSize = () => 150;

        const result = getItemSizeAtIndex(mockCtx, 0);

        expect(result).toBe(150);
        expect(mockState.sizesKnown.get("item_0")).toBe(150);
        mockState.props.getFixedItemSize = mock(() => 200);
        expect(getItemSizeAtIndex(mockCtx, 0)).toBe(150);
        expect(mockState.props.getFixedItemSize).not.toHaveBeenCalled();
    });

    it("clamps an invalid fixed size before adding the scroll-axis gap", () => {
        mockCtx.scrollAxisGap = 10;
        for (const size of [-5, Number.NaN, Number.POSITIVE_INFINITY]) {
            mockState.props.getFixedItemSize = () => size;
            mockState.props.keyExtractor = () => String(size);
            expect(getItemSizeAtIndex(mockCtx, 0)).toBe(10);
        }
    });

    it("adds scroll-axis gap to fixed item sizes", () => {
        mockCtx.scrollAxisGap = 16;
        mockState.props.horizontal = true;
        mockState.props.getFixedItemSize = () => 50;

        const result = getItemSizeAtIndex(mockCtx, 0);

        expect(result).toBe(66);
        expect(mockState.sizesKnown.get("item_0")).toBe(66);
        expect(mockState.sizes.size).toBe(0);
    });

    it("adds scroll-axis gap to estimated item sizes", () => {
        mockCtx.scrollAxisGap = 12;

        const result = getItemSizeAtIndex(mockCtx, 0);

        expect(result).toBe(62);
        expect(mockState.sizes.size).toBe(0);
    });

    it("does not add gap to already measured known sizes", () => {
        mockCtx.scrollAxisGap = 16;
        mockState.props.horizontal = true;
        mockState.sizesKnown.set("item_0", 66);

        const result = getItemSizeAtIndex(mockCtx, 0);

        expect(result).toBe(66);
        expect(mockState.sizes.has("item_0")).toBe(false);
    });

    it("falls back to retained estimate when fixed size returns undefined", () => {
        mockState.sizes.set("item_0", 90);
        mockState.props.getFixedItemSize = () => undefined;

        const result = getItemSizeAtIndex(mockCtx, 0);

        expect(result).toBe(90);
    });

    it("reuses a retained estimate while scrolling", () => {
        mockState.sizes.set("item_0", 90);
        mockState.scrollingTo = { index: 0, offset: 0 } as any;

        const result = getItemSizeAtIndex(mockCtx, 0);

        expect(result).toBe(90);
    });

    it("falls back to static estimatedItemSize when no other size source exists", () => {
        const result = getItemSizeAtIndex(mockCtx, 0);

        expect(result).toBe(50);
        expect(mockState.sizes.size).toBe(0);
        mockState.props.estimatedItemSize = 80;
        expect(getItemSizeAtIndex(mockCtx, 0)).toBe(80);
    });

    it("handles explicit zero known size", () => {
        mockState.sizesKnown.set("item_0", 0);

        const result = getItemSizeAtIndex(mockCtx, 0);

        expect(result).toBe(0);
    });
});
