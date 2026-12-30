import { beforeEach, describe, expect, it } from "bun:test";
import "../setup";

import { checkStructuralDataChange } from "../../src/core/checkStructuralDataChange";
import type { InternalState } from "../../src/types.internal";
import { createMockState } from "../__mocks__/createMockState";

describe("checkStructuralDataChange", () => {
    let state: InternalState;
    let previousData: Array<{ id: string; value: string }>;

    beforeEach(() => {
        previousData = [
            { id: "item-1", value: "A" },
            { id: "item-2", value: "B" },
        ];

        state = createMockState({
            idCache: ["item-1", "item-2"],
            props: {
                data: previousData,
                keyExtractor: (item: { id: string }) => item.id,
            },
        });
    });

    it("returns true when previousData is undefined", () => {
        const didChange = checkStructuralDataChange(state, previousData, undefined);

        expect(didChange).toBe(true);
    });

    it("returns true when data lengths differ", () => {
        const newData = [...previousData, { id: "item-3", value: "C" }];

        const didChange = checkStructuralDataChange(state, newData, previousData);

        expect(didChange).toBe(true);
    });

    it("returns true when an item reference changes and itemsAreEqual is not provided", () => {
        const newData = [previousData[0], { id: "item-2", value: "changed" }];

        const didChange = checkStructuralDataChange(state, newData, previousData);

        expect(didChange).toBe(true);
    });

    it("returns false when an item reference changes, the key matches, and itemsAreEqual returns true", () => {
        state.props.itemsAreEqual = (previous, next) => previous.id === next.id;

        const newData = [previousData[0], { id: "item-2", value: "changed" }];

        const didChange = checkStructuralDataChange(state, newData, previousData);

        expect(didChange).toBe(false);
        expect(state.pendingDataComparison).toBeUndefined();
    });

    it("returns true when item keys differ for a changed item", () => {
        const newData = [previousData[0], { id: "renamed-item", value: "B" }];

        const didChange = checkStructuralDataChange(state, newData, previousData);

        expect(didChange).toBe(true);
    });

    it("returns true when keyed items reorder without a length change", () => {
        const newData = [previousData[1], previousData[0]];

        const didChange = checkStructuralDataChange(state, newData, previousData);

        expect(didChange).toBe(true);
    });

    it("returns false when data and keys match the previous render", () => {
        const didChange = checkStructuralDataChange(state, previousData, previousData);

        expect(didChange).toBe(false);
    });

    it("returns false for copied arrays with the same item references when keyExtractor is omitted", () => {
        state.props.keyExtractor = undefined;

        const didChange = checkStructuralDataChange(state, [...previousData], previousData);

        expect(didChange).toBe(false);
    });

    it("returns true when an item reference changes without a keyExtractor", () => {
        state.props.keyExtractor = undefined;

        const newData = [previousData[0], { id: "item-2", value: "changed" }];

        const didChange = checkStructuralDataChange(state, newData, previousData);

        expect(didChange).toBe(true);
    });

    it("checks only materialized identity entries for million-item same-length data", () => {
        const previousLargeData = new Array<{ id: string }>(1_000_000);
        const nextLargeData = new Array<{ id: string }>(1_000_000);
        previousLargeData[500_000] = { id: "materialized" };
        nextLargeData[500_000] = { id: "materialized" };
        let keyExtractorCalls = 0;
        state = createMockState({
            idCache: [],
            props: {
                data: previousLargeData,
                itemsAreEqual: (previous, next) => previous.id === next.id,
                keyExtractor: (item: { id: string }) => {
                    keyExtractorCalls++;
                    return item.id;
                },
            },
        });
        state.idCache[500_000] = "materialized";

        const didChange = checkStructuralDataChange(state, nextLargeData, previousLargeData);

        expect(didChange).toBe(false);
        expect(keyExtractorCalls).toBe(1);
    });
});
