import { beforeEach, describe, expect, it, mock } from "bun:test";
import "../setup";

import type { StateContext } from "../../src/state/state";
import type { InternalState } from "../../src/types.internal";
import { getItemSize, getItemSizeAtIndex, getKnownOrFixedItemSize } from "../../src/utils/getItemSize";
import { createMockContext } from "../__mocks__/createMockContext";

describe("getItemSize", () => {
    let mockCtx: StateContext;
    let mockState: InternalState;

    const callGetItemSize = (key: string, index: number, data: any) => getItemSize(mockCtx, key, index, data);

    beforeEach(() => {
        mockCtx = createMockContext(
            { scrollingTo: undefined },
            {
                averageSizes: { "": { avg: 80, num: 1 } },
                props: {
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

    it("uses an empty string as a valid fixed-size key", () => {
        mockCtx.scrollAxisGap = 1;
        mockState.props.getFixedItemSize = () => 70;
        expect(callGetItemSize("", 0, { id: 0 })).toBe(71);
        expect(mockState.sizesKnown.get("")).toBe(71);
        expect(mockState.fixedItemSizeKeys?.has("")).toBe(true);
    });

    it("returns known measured size without mutating the rendered size cache", () => {
        mockState.sizesKnown.set("item_0", 75);

        const result = callGetItemSize("item_0", 0, { id: 0 });

        expect(result).toBe(75);
        expect(mockState.sizes.has("item_0")).toBe(false);
    });

    it("returns cached rendered size without adding scroll-axis gap", () => {
        mockCtx.scrollAxisGap = 16;
        mockState.sizes.set("item_0", 65);

        const result = callGetItemSize("item_0", 0, { id: 0 });

        expect(result).toBe(65);
    });

    it("prefers a known measurement over a rendered estimate over a cached estimate", () => {
        mockState.sizesKnown.set("item_0", 75);
        mockState.sizes.set("item_0", 90);
        expect(callGetItemSize("item_0", 0, { id: 0 })).toBe(75);
    });

    it("uses authoritative fixed size before a preferred rendered estimate", () => {
        mockState.sizes.set("item_0", 90);
        mockState.props.getFixedItemSize = () => 150;

        const result = callGetItemSize("item_0", 0, { id: 0 });

        expect(result).toBe(150);
        expect(mockState.sizesKnown.get("item_0")).toBe(150);
    });

    it("uses fixed size as authoritative and promotes it to known size", () => {
        mockState.sizes.set("item_0", 90);
        mockState.props.getFixedItemSize = () => 150;

        const result = callGetItemSize("item_0", 0, { id: 0 });

        expect(result).toBe(150);
        expect(mockState.sizesKnown.get("item_0")).toBe(150);
        expect(mockState.sizes.get("item_0")).toBe(150);
    });

    it("clamps an invalid fixed size before adding the scroll-axis gap", () => {
        mockCtx.scrollAxisGap = 10;
        for (const size of [-5, Number.NaN, Number.POSITIVE_INFINITY]) {
            mockState.props.getFixedItemSize = () => size;
            expect(callGetItemSize(String(size), 0, { id: 0 })).toBe(10);
        }
    });

    it("adds scroll-axis gap to fixed item sizes", () => {
        mockCtx.scrollAxisGap = 16;
        mockState.props.horizontal = true;
        mockState.props.getFixedItemSize = () => 50;

        const result = callGetItemSize("item_0", 0, { id: 0 });

        expect(result).toBe(66);
        expect(mockState.sizesKnown.get("item_0")).toBe(66);
        expect(mockState.sizes.get("item_0")).toBe(66);
    });

    it("adds scroll-axis gap to estimated item sizes", () => {
        mockCtx.scrollAxisGap = 12;

        const result = callGetItemSize("item_0", 0, { id: 0 });

        expect(result).toBe(62);
        expect(mockState.sizes.get("item_0")).toBe(62);
    });

    it("does not add gap to already measured known sizes", () => {
        mockCtx.scrollAxisGap = 16;
        mockState.props.horizontal = true;
        mockState.sizesKnown.set("item_0", 66);

        const result = callGetItemSize("item_0", 0, { id: 0 });

        expect(result).toBe(66);
        expect(mockState.sizes.has("item_0")).toBe(false);
    });

    it("falls back to cached rendered size when fixed size returns undefined", () => {
        mockState.sizes.set("item_0", 90);
        mockState.props.getFixedItemSize = () => undefined;

        const result = callGetItemSize("item_0", 0, { id: 0 });

        expect(result).toBe(90);
    });

    it("reuses rendered size while scrolling", () => {
        mockState.sizes.set("item_0", 90);
        mockState.scrollingTo = { index: 0, offset: 0 } as any;

        const result = callGetItemSize("item_0", 0, { id: 0 });

        expect(result).toBe(90);
    });

    it("falls back to static estimatedItemSize when no other size source exists", () => {
        const result = callGetItemSize("item_0", 0, { id: 0 });

        expect(result).toBe(50);
        expect(mockState.sizes.get("item_0")).toBe(50);
    });

    it("handles explicit zero known size", () => {
        mockState.sizesKnown.set("item_0", 0);

        const result = callGetItemSize("item_0", 0, { id: 0 });

        expect(result).toBe(0);
    });
});
