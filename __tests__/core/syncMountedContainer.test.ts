import { Signal } from "@/state/Signal";
import * as slotSignal from "@/state/slotSignals";
import { describe, expect, it } from "bun:test";
import { getContainerSlot } from "../../src/core/containerItemMetadata";
import "../setup";

import { checkStructuralDataChange } from "../../src/core/checkStructuralDataChange";
import { createContainerItemMetadata } from "../../src/core/containerItemMetadata";
import { syncActiveRowLayoutStoreSpans, syncLayoutStoreStructure } from "../../src/core/layoutStoreLifecycle";
import { syncMountedContainer } from "../../src/core/syncMountedContainer";
import { peek$, set$ } from "../../src/state/state";
import { createMockContext } from "../__mocks__/createMockContext";
import { clearLayoutValues, getLayoutValue, setLayoutValue } from "../helpers/layoutStore";

describe("syncMountedContainer", () => {
    it("keeps the assigned source object during geometry sync and replaces it for a new epoch", () => {
        const item = { id: "a" };
        let reads = 0;
        const dataSource = {
            getItem: () => ({ ...item, read: ++reads }),
            getKey: () => item.id,
            getLength: () => 1,
            getRevision: () => 1,
            subscribe: () => () => {},
        };
        const ctx = createMockContext(
            { [slotSignal.data(0)]: item, containerItemKey0: item.id },
            { props: { dataSource } },
        );
        getContainerSlot(ctx.state, 0).item = createContainerItemMetadata(ctx.state, 0, item);
        expect(syncMountedContainer(ctx, 0, 0, { updateLayout: false }).didRefreshData).toBe(false);
        expect(peek$(ctx, slotSignal.data(0))).toBe(item);
        expect(reads).toBe(0);

        ctx.state.dataChangeEpoch++;
        expect(syncMountedContainer(ctx, 0, 0, { updateLayout: false }).didRefreshData).toBe(true);
        expect(peek$(ctx, slotSignal.data(0))).toEqual({ id: "a", read: 1 });
    });

    it("refreshes a row mutated in place during a source reset", () => {
        const row = { id: "a", label: "initial" };
        const dataSource = {
            getItem: () => row,
            getKey: () => row.id,
            getLength: () => 1,
            getRevision: () => 1,
            subscribe: () => () => {},
        };
        const ctx = createMockContext(
            { [slotSignal.data(0)]: row, containerItemKey0: row.id },
            { dataSourceChange: { batches: null }, props: { dataSource } },
        );
        row.label = "changed";
        expect(syncMountedContainer(ctx, 0, 0, { updateLayout: false }).didRefreshData).toBe(true);
        expect(peek$(ctx, slotSignal.dataVersion(0))).toBe(1);

        ctx.state.dataSourceChange = undefined;
        expect(syncMountedContainer(ctx, 0, 0, { updateLayout: false }).didRefreshData).toBe(false);
        expect(peek$(ctx, slotSignal.dataVersion(0))).toBe(1);
    });

    it("reuses cached equality results prepared before a later changed item", () => {
        const previousData = [
            { id: "item-1", label: "Alpha", version: 1 },
            { id: "item-2", label: "Beta", version: 1 },
        ];
        const nextData = [
            { id: "item-1", label: "Alpha", version: 2 },
            { id: "item-2", label: "Beta", version: 2 },
        ];
        let itemsAreEqualCalls = 0;
        const ctx = createMockContext(
            {},
            {
                idCache: ["item-1", "item-2"],
                previousData,
                props: {
                    data: nextData,
                    itemsAreEqual: (_previous, _next, index) => {
                        itemsAreEqualCalls += 1;
                        return index === 0;
                    },
                    keyExtractor: (item?: { id: string }) => item?.id,
                },
            },
        );

        const didChange = checkStructuralDataChange(ctx.state, nextData, previousData);
        set$(ctx, "containerItemKey0", "item-1");
        set$(ctx, slotSignal.data(0), previousData[0]);

        const result = syncMountedContainer(ctx, 0, 0, { updateLayout: false });

        expect(didChange).toBe(true);
        expect(result.didRefreshData).toBe(false);
        expect(itemsAreEqualCalls).toBe(2);
        expect(ctx.state.pendingDataComparison?.byIndex[0]).toBe(1);
        expect(ctx.state.pendingDataComparison?.byIndex[1]).toBe(2);
    });

    it("writes back an untouched fallback comparison so later syncs do not rerun itemsAreEqual", () => {
        const previousData = [
            { id: "item-1", label: "Alpha", version: 1 },
            { id: "item-2", label: "Beta", version: 1 },
        ];
        const nextData = [
            { id: "item-1", label: "Alpha changed", version: 2 },
            { id: "item-2", label: "Beta", version: 2 },
        ];
        let itemsAreEqualCalls = 0;
        const ctx = createMockContext(
            {},
            {
                idCache: ["item-1", "item-2"],
                previousData,
                props: {
                    data: nextData,
                    itemsAreEqual: (_previous, _next, index) => {
                        itemsAreEqualCalls += 1;
                        return index === 1;
                    },
                    keyExtractor: (item?: { id: string }) => item?.id,
                },
            },
        );

        const didChange = checkStructuralDataChange(ctx.state, nextData, previousData);
        set$(ctx, "containerItemKey0", "item-2");
        set$(ctx, slotSignal.data(0), previousData[1]);

        const firstResult = syncMountedContainer(ctx, 0, 1, { updateLayout: false });
        const secondResult = syncMountedContainer(ctx, 0, 1, { updateLayout: false });

        expect(didChange).toBe(true);
        expect(firstResult.didRefreshData).toBe(false);
        expect(secondResult.didRefreshData).toBe(false);
        expect(itemsAreEqualCalls).toBe(2);
        expect(ctx.state.pendingDataComparison?.byIndex[1]).toBe(1);
    });

    it("mirrors horizontal rtl container positions into physical space", () => {
        const ctx = createMockContext(
            {
                totalSize: 1000,
            },
            {
                idCache: ["item-0"],
                positions: [200],
                props: {
                    data: [{ id: "item-0" }],
                    horizontal: true,
                    keyExtractor: (item?: { id: string }) => item?.id,
                    rtl: true,
                },
            },
        );
        setLayoutValue(ctx.state, "positions", "item-0", 200);
        ctx.state.sizes.set("item-0", 50);
        set$(ctx, "containerItemKey0", "item-0");

        const result = syncMountedContainer(ctx, 0, 0);

        expect(result.didChangePosition).toBe(true);
        expect(peek$(ctx, "containerPosition0")).toBe(750);
    });

    it("advances container metadata without invalidating a row whose item identity is unchanged", () => {
        const retainedItem = { id: "retained", label: "Retained" };
        const previousData = [retainedItem, { id: "tail", label: "Tail" }];
        const nextData = [{ id: "prepended", label: "Prepended" }, ...previousData];
        const ctx = createMockContext(
            {},
            {
                dataChangeEpoch: 0,
                idCache: ["retained", "tail"],
                props: {
                    data: previousData,
                    keyExtractor: (item: { id: string }) => item.id,
                },
            },
        );
        getContainerSlot(ctx.state, 0).item = createContainerItemMetadata(ctx.state, 0, retainedItem, "row");
        set$(ctx, "containerItemKey0", "retained");
        set$(ctx, slotSignal.index(0), 0);
        set$(ctx, slotSignal.data(0), retainedItem);

        ctx.state.dataChangeEpoch = 1;
        ctx.state.idCache = ["prepended", "retained", "tail"];
        ctx.state.props.data = nextData;

        const result = syncMountedContainer(ctx, 0, 1, { updateLayout: false });
        const metadata = ctx.state.containerSlots[0]?.item;

        expect(result.didRefreshData).toBe(false);
        expect(peek$(ctx, slotSignal.index(0))).toBe(1);
        expect(peek$(ctx, slotSignal.data(0))).toBe(retainedItem);
        expect(metadata?.dataChangeEpoch).toBe(1);
        expect(metadata?.itemIndex).toBe(1);
        expect(metadata?.itemData).toBe(retainedItem);
        expect(metadata?.data).toBe(nextData);
    });

    it("places mounted containers from prefix layout offsets when positions are sparse", () => {
        const ctx = createMockContext(
            {},
            {
                props: {
                    data: Array.from({ length: 10 }, (_, index) => ({ id: `item-${index}` })),
                    estimatedItemSize: 50,
                },
            },
        );
        clearLayoutValues(ctx.state, "positions");
        syncLayoutStoreStructure(ctx);
        set$(ctx, "containerItemKey0", "item_5");

        const result = syncMountedContainer(ctx, 0, 5);

        expect(result.didChangePosition).toBe(true);
        expect(peek$(ctx, "containerPosition0")).toBe(250);
        expect(getLayoutValue(ctx.state, "positions", 5)).toBeUndefined();
    });

    it("reads row layout column and span from the active store", () => {
        const ctx = createMockContext(
            {
                [Signal.numColumns]: 4,
            },
            {
                props: {
                    data: Array.from({ length: 3 }, (_, index) => ({ id: `item-${index}` })),
                    estimatedItemSize: 50,
                    keyExtractor: (item?: { id: string }) => item?.id,
                    numColumns: 4,
                    overrideItemLayout: (layout, _item, index) => {
                        layout.span = [2, 1, 4][index];
                    },
                },
            },
        );

        clearLayoutValues(ctx.state, "columns");
        clearLayoutValues(ctx.state, "columnSpans");
        syncLayoutStoreStructure(ctx);
        syncActiveRowLayoutStoreSpans(ctx);
        set$(ctx, "containerItemKey0", "item-2");

        const result = syncMountedContainer(ctx, 0, 2);

        expect(result.didChangePosition).toBe(true);
        expect(peek$(ctx, "containerPosition0")).toBe(50);
        expect(peek$(ctx, slotSignal.column(0))).toBe(1);
        expect(peek$(ctx, slotSignal.span(0))).toBe(4);
        expect(getLayoutValue(ctx.state, "columns", 2)).toBeUndefined();
        expect(getLayoutValue(ctx.state, "columnSpans", 2)).toBeUndefined();
    });
});
