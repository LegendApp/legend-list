import { createContainerItemMetadata } from "@/core/containerItemMetadata";
import { getRenderedItem } from "@/utils/getRenderedItem";
import { describe, expect, it, mock } from "bun:test";

describe("getRenderedItem deleted item guard (#526)", () => {
    it("returns null instead of rendering a removed array item after dataChangeEpoch advances", () => {
        const previousData = [
            { id: "item-1", name: "One" },
            { id: "item-2", name: "Two" },
            { id: "item-3", name: "Three" },
        ];
        const nextData = [previousData[0], previousData[2]];
        const renderItem = mock((props: any) => props.item.id);
        const state: any = {
            containerItemMetadata: new Map(),
            dataChangeEpoch: 0,
            indexByKey: new Map(previousData.map((item, index) => [item.id, index])),
            props: {
                data: previousData,
                renderItem,
            },
        };
        const ctx: any = {
            signals: { extraData: { value: null } },
            state,
            values: new Map(),
        };

        state.containerItemMetadata.set(1, createContainerItemMetadata(state, 1, previousData[1], "row"));

        // Item 2 is removed in the next data generation and removed from indexByKey.
        state.dataChangeEpoch = 1;
        state.props.data = nextData;
        state.indexByKey = new Map(nextData.map((item, index) => [item.id, index]));

        const result = getRenderedItem(ctx, "item-2", 1);

        expect(result).toBeNull();
        expect(renderItem).not.toHaveBeenCalled();
    });

    it("still renders a shifted existing array item from its previous assignment snapshot", () => {
        const previousData = [
            { id: "item-1", name: "One" },
            { id: "item-2", name: "Two" },
        ];
        const prepended = { id: "item-0", name: "Zero" };
        const nextData = [prepended, ...previousData];
        const renderItem = mock((props: any) => props.item.id);
        const state: any = {
            containerItemMetadata: new Map(),
            dataChangeEpoch: 0,
            indexByKey: new Map(previousData.map((item, index) => [item.id, index])),
            props: {
                data: previousData,
                renderItem,
            },
        };
        const ctx: any = {
            signals: { extraData: { value: null } },
            state,
            values: new Map(),
        };

        state.containerItemMetadata.set(1, createContainerItemMetadata(state, 1, previousData[1], "row"));

        state.dataChangeEpoch = 1;
        state.props.data = nextData;
        // Shifted item-2 is still present in indexByKey.
        state.indexByKey = new Map(nextData.map((item, index) => [item.id, index]));

        const result = getRenderedItem(ctx, "item-2", 1);

        expect(result).toEqual({
            index: 1,
            item: previousData[1],
            renderedItem: "item-2",
            type: "row",
        });
        expect(renderItem).toHaveBeenCalledTimes(1);
    });
});
