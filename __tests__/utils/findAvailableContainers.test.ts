import { beforeEach, describe, expect, it, spyOn } from "bun:test";
import "../setup"; // Import global test setup

import { Platform } from "@/platform/Platform";
import type { StateContext } from "../../src/state/state";
import type { InternalState } from "../../src/types.internal";
import { findAvailableContainers } from "../../src/utils/findAvailableContainers";
import { createMockContext } from "../__mocks__/createMockContext";

describe("findAvailableContainers", () => {
    let mockState: InternalState;
    let ctx: StateContext;

    const neededItems = (count: number) => Array.from({ length: count }, (_, index) => index);
    const containerIndices = (allocations: ReturnType<typeof findAvailableContainers>) =>
        allocations.map((allocation) => allocation.containerIndex);
    const setContainerItemType = (containerIndex: number, itemType: string) => {
        mockState.containerItemMetadata.set(containerIndex, {
            data: [],
            dataChangeEpoch: 0,
            getFixedItemSize: undefined,
            getItemType: undefined,
            itemData: undefined,
            itemIndex: -1,
            itemType,
        });
    };

    beforeEach(() => {
        ctx = createMockContext();
        mockState = {
            containerItemGenerations: [],
            containerItemMetadata: new Map(),
            indexByKey: new Map(),
            props: {
                data: [],
                stickyHeaderIndicesSet: new Set(),
            },
            stickyContainerPool: new Set(),
        } as unknown as InternalState;
        ctx.state = mockState;
    });

    it("resolves types once from current data and preserves type normalization", () => {
        ctx.values.set("numContainers", 4);
        const data = [{ type: undefined }, { type: 0 }, { type: "photo" }, { type: "" }];
        mockState.props.data = data;
        const calls: Array<[unknown, number]> = [];
        mockState.props.getItemType = (item, index) => {
            calls.push([item, index]);
            return item.type;
        };

        const requests = [2, 0, 3, 1];
        const allocations = findAvailableContainers(ctx, requests, 0, 3, []);

        expect(calls).toEqual(requests.map((index) => [data[index], index]));
        expect(allocations.map((allocation) => allocation.itemType)).toEqual(["photo", "", "", "0"]);

        mockState.props.getItemType = undefined;
        expect(findAvailableContainers(ctx, [0], 0, 3, [])[0].itemType).toBeUndefined();
    });

    describe("directional assignment", () => {
        for (const reverse of [false, true]) {
            it(`keeps untyped sticky and normal pools separate (${reverse})`, () => {
                ctx.values.set("numContainers", 5);
                mockState.props.stickyHeaderIndicesSet = new Set([9, 13]);
                mockState.stickyContainerPool = new Set([1, 3]);
                const requests = [9, 10, 11, 12, 13];

                const allocations = findAvailableContainers(ctx, requests, 10, 12, [], undefined, reverse);

                expect(allocations.map((allocation) => allocation.itemIndex)).toEqual(requests);
                const bySlot = [...allocations].sort((a, b) => a.containerIndex - b.containerIndex);
                expect(bySlot.map((allocation) => allocation.itemIndex)).toEqual(
                    reverse ? [12, 13, 11, 9, 10] : [10, 9, 11, 13, 12],
                );
            });

            it(`keeps mixed type groups distinct and preserves caller order (${reverse})`, () => {
                const slotTypes = ["other", "", "z", "a", "z", "", "a", "other", "z", "a"];
                ctx.values.set("numContainers", slotTypes.length);
                for (let slot = 0; slot < slotTypes.length; slot++) {
                    setContainerItemType(slot, slotTypes[slot]);
                }
                const requests = [23, 20, 29, 21, 27, 25, 24, 22, 28, 26];
                const originalRequests = [...requests];
                const types = new Map([
                    [20, "other"],
                    [28, "other"],
                    [21, ""],
                    [25, ""],
                    [22, "a"],
                    [24, "a"],
                    [26, "a"],
                    [23, "z"],
                    [27, "z"],
                    [29, "z"],
                ]);

                mockState.props.getItemType = (_item, index) => types.get(index);
                const allocations = findAvailableContainers(ctx, requests, 23, 27, [], undefined, reverse);

                expect(requests).toEqual(originalRequests);
                expect(allocations.map((allocation) => allocation.itemIndex)).toEqual(originalRequests);
                const bySlot = [...allocations].sort((a, b) => a.containerIndex - b.containerIndex);
                expect(bySlot.map((allocation) => allocation.itemIndex)).toEqual(
                    reverse ? [28, 25, 27, 26, 23, 21, 24, 20, 29, 22] : [20, 25, 23, 24, 27, 21, 26, 28, 29, 22],
                );
                expect(bySlot.map((allocation) => allocation.itemType)).toEqual(slotTypes);
            });

            it(`pairs selected slots in ${reverse ? "descending" : "ascending"} item order`, () => {
                ctx.values.set("numContainers", 5);
                // Distance selection is 3, 1, 4; slot 0 stays protected and slot 2 is active.
                for (const [slot, index] of [0, 2, 11, -10, 3].entries()) {
                    ctx.values.set(`containerItemKey${slot}`, `old-${slot}`);
                    mockState.indexByKey.set(`old-${slot}`, index);
                }
                const pendingRemoval: number[] = [];
                const allocations = findAvailableContainers(
                    ctx,
                    [10, 11, 12],
                    10,
                    12,
                    pendingRemoval,
                    new Set(["old-0"]),
                    reverse,
                );
                expect(containerIndices(allocations)).toEqual(reverse ? [4, 3, 1] : [1, 3, 4]);
                expect(allocations.map((allocation) => allocation.itemIndex)).toEqual([10, 11, 12]);
            });

            it(`keeps buffered requests ahead of distant pins (${reverse})`, () => {
                ctx.values.set("numContainers", 5);
                const allocations = findAvailableContainers(
                    ctx,
                    [100, 101, 102, 0, 200],
                    100,
                    102,
                    [],
                    undefined,
                    reverse,
                );
                const inRenderOrder = allocations.sort((a, b) => a.containerIndex - b.containerIndex);
                expect(inRenderOrder.map((allocation) => allocation.itemIndex)).toEqual(
                    reverse ? [102, 101, 100, 200, 0] : [100, 101, 102, 0, 200],
                );
            });

            it(`orders mixed reused and grown slots while preserving type and sticky ownership (${reverse})`, () => {
                ctx.values.set("numContainers", 5);
                mockState.props.stickyHeaderIndicesSet = new Set([9, 13]);
                mockState.stickyContainerPool = new Set([0, 4]);
                for (const [slot, type] of ["header", "photo", "text", "photo", "header"].entries()) {
                    setContainerItemType(slot, type);
                }
                const types = new Map([
                    [9, "header"],
                    [10, "photo"],
                    [11, "text"],
                    [12, "photo"],
                    [13, "header"],
                    [14, "photo"],
                ]);
                const pendingRemoval = [1, 3];
                mockState.props.getItemType = (_item, index) => types.get(index);
                const allocations = findAvailableContainers(
                    ctx,
                    [9, 10, 11, 12, 13, 14],
                    9,
                    14,
                    pendingRemoval,
                    undefined,
                    reverse,
                );
                const bySlot = [...allocations].sort((a, b) => a.containerIndex - b.containerIndex);
                expect(bySlot.filter((a) => a.itemType === "photo").map((a) => a.itemIndex)).toEqual(
                    reverse ? [14, 12, 10] : [10, 12, 14],
                );
                expect(bySlot.filter((a) => a.itemType === "header").map((a) => a.itemIndex)).toEqual(
                    reverse ? [13, 9] : [9, 13],
                );
                for (const allocation of allocations) {
                    expect(mockState.stickyContainerPool.has(allocation.containerIndex)).toBe(
                        allocation.itemType === "header",
                    );
                    if (allocation.containerIndex < 5) {
                        expect(mockState.containerItemMetadata.get(allocation.containerIndex)?.itemType).toBe(
                            allocation.itemType,
                        );
                    }
                }
                expect(pendingRemoval).toEqual([]);
                expect(new Set(containerIndices(allocations)).size).toBe(6);
            });
        }
    });

    for (const typed of [false, true]) {
        it(`reuses a warm same-type offscreen row before an empty slot (typed=${typed})`, () => {
            ctx.values.set("numContainers", 3);
            ctx.values.set("containerItemKey0", "item0");
            ctx.values.set("containerItemKey1", "item2");
            mockState.indexByKey.set("item0", 0);
            mockState.indexByKey.set("item2", 2);
            mockState.props.recycleItems = true;
            if (typed) {
                mockState.props.getItemType = () => "row";
                setContainerItemType(0, "row");
                setContainerItemType(1, "row");
            }
            const result = findAvailableContainers(ctx, [4], 1, 4, []);
            expect(result[0].containerIndex).toBe(0);
        });
    }

    it("keeps nearby offscreen rows mounted when recycling is disabled", () => {
        ctx.values.set("numContainers", 3);
        ctx.values.set("containerItemKey0", "item0");
        ctx.values.set("containerItemKey1", "item2");
        mockState.indexByKey.set("item0", 0);
        mockState.indexByKey.set("item2", 2);
        mockState.props.recycleItems = false;

        const result = findAvailableContainers(ctx, [4], 1, 4, []);

        expect(result[0].containerIndex).toBe(2);
    });

    describe("when there are unallocated containers", () => {
        it("should return unallocated containers first", () => {
            // Setup container data via context
            ctx.values.set("numContainers", 5);
            ctx.values.set("containerItemKey0", undefined);
            ctx.values.set("containerItemKey1", undefined);
            ctx.values.set("containerItemKey2", undefined);
            ctx.values.set("containerItemKey3", "item3");
            ctx.values.set("containerItemKey4", "item4");

            const result = containerIndices(findAvailableContainers(ctx, neededItems(2), 0, 10, []));

            expect(result).toEqual([0, 1]);
        });

        it("should use pending removal containers as unallocated", () => {
            ctx.values.set("numContainers", 3);
            ctx.values.set("containerItemKey0", "item0");
            ctx.values.set("containerItemKey1", "item1");
            ctx.values.set("containerItemKey2", "item2");

            const pendingRemoval = [1];
            const result = containerIndices(findAvailableContainers(ctx, neededItems(1), 0, 10, pendingRemoval));

            expect(result).toEqual([1]);
            expect(pendingRemoval).toEqual([]); // Should be modified in place
        });

        it("should leave unused pending removals untouched", () => {
            ctx.values.set("numContainers", 3);
            ctx.values.set("containerItemKey0", "item0");
            ctx.values.set("containerItemKey1", "item1");
            ctx.values.set("containerItemKey2", "item2");

            const pendingRemoval = [1, 2];
            const result = containerIndices(findAvailableContainers(ctx, neededItems(1), 0, 10, pendingRemoval));

            expect(result).toEqual([1]);
            expect(pendingRemoval).toEqual([2]);
        });

        it("does not reuse a selected pending-removal container again as out of view", () => {
            ctx.values.set("numContainers", 2);
            ctx.values.set("numContainersPooled", 5);
            ctx.values.set("containerItemKey0", "item0");
            ctx.values.set("containerItemKey1", "item1");

            mockState.indexByKey.set("item0", 0);
            mockState.indexByKey.set("item1", 15);

            const pendingRemoval = [0];
            const result = containerIndices(findAvailableContainers(ctx, neededItems(2), 10, 20, pendingRemoval));

            expect(result).toEqual([0, 2]);
            expect(pendingRemoval).toEqual([]);
        });
    });

    describe("when containers are out of view", () => {
        it("should return containers that are before the buffered range", () => {
            ctx.values.set("numContainers", 3);
            ctx.values.set("containerItemKey0", "item0");
            ctx.values.set("containerItemKey1", "item1");
            ctx.values.set("containerItemKey2", "item15");

            mockState.indexByKey.set("item0", 0);
            mockState.indexByKey.set("item1", 1);
            mockState.indexByKey.set("item15", 15);

            // Buffered range is 5-10, so items 0 and 1 are out of view (before), item15 is out of view (after)
            const result = containerIndices(findAvailableContainers(ctx, neededItems(2), 5, 10, []));

            // Should return containers 0 and 2 (items furthest from buffered range)
            expect(result.sort()).toEqual([0, 2]);
        });

        it("should prioritize containers furthest from the buffered range", () => {
            ctx.values.set("numContainers", 4);
            ctx.values.set("containerItemKey0", "item0"); // distance: 5
            ctx.values.set("containerItemKey1", "item1"); // distance: 4
            ctx.values.set("containerItemKey2", "item15"); // distance: 5
            ctx.values.set("containerItemKey3", "item20"); // distance: 10

            mockState.indexByKey.set("item0", 0);
            mockState.indexByKey.set("item1", 1);
            mockState.indexByKey.set("item15", 15);
            mockState.indexByKey.set("item20", 20);

            // Buffered range is 5-10, need only 2 containers
            const result = containerIndices(findAvailableContainers(ctx, neededItems(2), 5, 10, []));

            // Should return containers with furthest distances (item20: distance 10, then item0 or item15: distance 5)
            expect(result.length).toBe(2);
            expect(result).toContain(3); // item20 (distance 10)
        });

        it("should not reuse protected out-of-view containers", () => {
            ctx.values.set("numContainers", 3);
            ctx.values.set("numContainersPooled", 5);
            ctx.values.set("containerItemKey0", "item0");
            ctx.values.set("containerItemKey1", "item1");
            ctx.values.set("containerItemKey2", "item20");

            mockState.indexByKey.set("item0", 0);
            mockState.indexByKey.set("item1", 1);
            mockState.indexByKey.set("item20", 20);

            const result = findAvailableContainers(ctx, neededItems(2), 5, 10, [], new Set(["item0", "item1"]));
            const resultIndices = containerIndices(result);

            expect(resultIndices).not.toContain(0);
            expect(resultIndices).not.toContain(1);
            expect(resultIndices).toEqual([2, 3]);
        });
        it("keeps a focused web row mounted until its item is removed", () => {
            Platform.OS = "web";
            ctx.values.set("numContainers", 3);
            // An empty string is a valid key, so the focused row uses one.
            for (const [containerIndex, key] of ["item0", "item1", ""].entries()) {
                ctx.values.set(`containerItemKey${containerIndex}`, key);
                mockState.indexByKey.set(key, key ? Number(key.slice(4)) : 20);
            }
            const focused = {};
            const outside = {};
            const root = { activeElement: focused as unknown };
            const parentNode = { contains: (node: unknown) => node === focused };
            for (const containerIndex of [0, 1, 2]) {
                ctx.viewRefs.set(containerIndex, {
                    current: {
                        contains: (node: unknown) => containerIndex === 2 && node === focused,
                        getRootNode: () => root,
                        parentNode,
                    },
                } as unknown as StateContext["viewRefs"] extends Map<number, infer Ref> ? Ref : never);
            }
            const reused = (pendingRemoval: number[] = []) =>
                containerIndices(findAvailableContainers(ctx, [5], 5, 10, pendingRemoval));

            // The focused row is the farthest candidate, so it is reused once it is no longer protected.
            expect(reused()).toEqual([0]);
            expect(reused([2])).toEqual([2]);

            root.activeElement = outside;
            expect(reused()).toEqual([2]);

            // Native refs are not DOM elements, so the lookup must not run there.
            Platform.OS = "ios";
            root.activeElement = focused;
            for (const containerIndex of [0, 1, 2]) {
                ctx.viewRefs.set(containerIndex, { current: {} } as never);
            }
            expect(reused()).toEqual([2]);
        });
    });

    describe("when creating new containers", () => {
        for (const recycleItems of [false, true]) {
            it(`uses a free normal slot for the first sticky item (recycling: ${recycleItems})`, () => {
                ctx.values.set("numContainers", 3);
                ctx.values.set("numContainersPooled", 3);
                ctx.values.set("containerItemKey0", "active");
                mockState.indexByKey.set("active", 0);
                mockState.props.recycleItems = recycleItems;
                mockState.props.stickyHeaderIndicesSet = new Set([2]);

                const warn = spyOn(console, "warn").mockImplementation(() => {});
                try {
                    const allocations = findAvailableContainers(ctx, [1, 2], 0, 2, []);

                    expect(warn).not.toHaveBeenCalled();
                    expect(containerIndices(allocations)).toEqual([1, 2]);
                    expect(mockState.stickyContainerPool).toEqual(new Set([2]));
                } finally {
                    warn.mockRestore();
                }
            });
        }

        it("keeps a previously assigned empty normal slot out of the sticky pool", () => {
            ctx.values.set("numContainers", 1);
            ctx.values.set("numContainersPooled", 2);
            mockState.containerItemGenerations[0] = 1;
            mockState.props.stickyHeaderIndicesSet = new Set([2]);

            const allocations = findAvailableContainers(ctx, [2], 0, 2, []);

            expect(containerIndices(allocations)).toEqual([1]);
            expect(mockState.stickyContainerPool).toEqual(new Set([1]));
        });

        it("should create new containers when needed", () => {
            ctx.values.set("numContainers", 2);
            ctx.values.set("numContainersPooled", 10); // Prevent warning in __DEV__
            ctx.values.set("containerItemKey0", "item5");
            ctx.values.set("containerItemKey1", "item6");

            mockState.indexByKey.set("item5", 5);
            mockState.indexByKey.set("item6", 6);

            // Buffered range is 4-8, both items are in view, need 3 containers total
            // Since no containers are available from existing pool, should create 3 new ones
            const result = containerIndices(findAvailableContainers(ctx, neededItems(3), 4, 8, []));

            expect(result).toEqual([2, 3, 4]); // Creates new container indices 2, 3, 4
        });

        it("should not duplicate new container indices after allocating a new sticky container", () => {
            ctx.values.set("numContainers", 2);
            ctx.values.set("numContainersPooled", 10);
            ctx.values.set("containerItemKey0", "item0");
            ctx.values.set("containerItemKey1", "item1");

            mockState.indexByKey.set("item0", 0);
            mockState.indexByKey.set("item1", 1);
            mockState.props.stickyHeaderIndicesSet = new Set([5]);

            const result = containerIndices(findAvailableContainers(ctx, [5, 6, 7], 0, 10, []));

            expect(result).toEqual([2, 3, 4]);
            expect(new Set(result).size).toBe(result.length);
            expect(mockState.stickyContainerPool.has(2)).toBe(true);
        });

        it("keeps sticky allocation paired with the sticky item type", () => {
            ctx.values.set("numContainers", 2);
            ctx.values.set("containerItemKey0", undefined);
            ctx.values.set("containerItemKey1", undefined);

            mockState.props.stickyHeaderIndicesSet = new Set([5]);
            mockState.stickyContainerPool = new Set([0]);
            setContainerItemType(0, "header");
            setContainerItemType(1, "row");

            const itemTypes = new Map([
                [2, "row"],
                [5, "header"],
            ]);
            mockState.props.getItemType = (_item, index) => itemTypes.get(index);
            const result = findAvailableContainers(ctx, [2, 5], 0, 10, []);

            expect(result).toEqual([
                { containerIndex: 1, itemIndex: 2, itemType: "row" },
                { containerIndex: 0, itemIndex: 5, itemType: "header" },
            ]);
        });

        it("creates a new sticky container when sticky pool types do not match", () => {
            ctx.values.set("numContainers", 2);
            ctx.values.set("numContainersPooled", 5);
            ctx.values.set("containerItemKey0", undefined);
            ctx.values.set("containerItemKey1", undefined);

            mockState.props.stickyHeaderIndicesSet = new Set([5]);
            mockState.stickyContainerPool = new Set([0]);
            setContainerItemType(0, "section");
            setContainerItemType(1, "row");

            mockState.props.getItemType = () => "header";
            const result = findAvailableContainers(ctx, [5], 0, 10, []);

            expect(result).toEqual([{ containerIndex: 2, itemIndex: 5, itemType: "header" }]);
            expect(mockState.stickyContainerPool.has(0)).toBe(true);
            expect(mockState.stickyContainerPool.has(2)).toBe(true);
        });

        it("keeps allocation results in needed item order with mixed sticky items", () => {
            ctx.values.set("numContainers", 3);
            ctx.values.set("containerItemKey0", undefined);
            ctx.values.set("containerItemKey1", undefined);
            ctx.values.set("containerItemKey2", undefined);

            mockState.props.stickyHeaderIndicesSet = new Set([5]);
            mockState.stickyContainerPool = new Set([1]);

            const result = findAvailableContainers(ctx, [2, 5, 6], 0, 10, []);

            expect(result.map((allocation) => allocation.itemIndex)).toEqual([2, 5, 6]);
            expect(result.map((allocation) => allocation.containerIndex)).toEqual([0, 1, 2]);
        });

        it("retypes an inactive container before using spare capacity", () => {
            ctx.values.set("numContainers", 2);
            ctx.values.set("numContainersPooled", 3);
            ctx.values.set("containerItemKey0", "item0");
            ctx.values.set("containerItemKey1", "item20");

            mockState.indexByKey.set("item0", 0);
            mockState.indexByKey.set("item20", 20);
            setContainerItemType(0, "header");
            setContainerItemType(1, "footer");

            mockState.props.getItemType = () => "row";
            const result = findAvailableContainers(ctx, [10], 8, 12, []);

            expect(result).toEqual([{ containerIndex: 0, itemIndex: 10, itemType: "row" }]);
        });

        it("retypes the farthest inactive container", () => {
            ctx.values.set("numContainers", 3);
            ctx.values.set("containerItemKey0", "item0");
            ctx.values.set("containerItemKey1", "item10");
            ctx.values.set("containerItemKey2", "item20");

            mockState.indexByKey.set("item0", 0);
            mockState.indexByKey.set("item10", 10);
            mockState.indexByKey.set("item20", 20);
            setContainerItemType(0, "header");
            setContainerItemType(1, "footer");
            setContainerItemType(2, "footer");

            mockState.props.getItemType = () => "row";
            const result = findAvailableContainers(ctx, [11], 8, 12, []);

            expect(result).toEqual([{ containerIndex: 0, itemIndex: 11, itemType: "row" }]);
        });

        it("retypes a pending-removal container before an assigned inactive container", () => {
            ctx.values.set("numContainers", 2);
            ctx.values.set("containerItemKey0", "item0");
            ctx.values.set("containerItemKey1", "removed-item");

            mockState.indexByKey.set("item0", 0);
            mockState.indexByKey.set("removed-item", 10);
            setContainerItemType(0, "header");
            setContainerItemType(1, "footer");

            const pendingRemoval = [1];
            mockState.props.getItemType = () => "row";
            const result = findAvailableContainers(ctx, [11], 8, 12, pendingRemoval);

            expect(result).toEqual([{ containerIndex: 1, itemIndex: 11, itemType: "row" }]);
            expect(pendingRemoval).toEqual([]);
        });

        it("does not retype active or protected containers", () => {
            ctx.values.set("numContainers", 3);
            ctx.values.set("containerItemKey0", "protected-item");
            ctx.values.set("containerItemKey1", "active-item");
            ctx.values.set("containerItemKey2", "item20");

            mockState.indexByKey.set("protected-item", 0);
            mockState.indexByKey.set("active-item", 10);
            mockState.indexByKey.set("item20", 20);
            setContainerItemType(0, "header");
            setContainerItemType(1, "footer");
            setContainerItemType(2, "footer");

            mockState.props.getItemType = () => "row";
            const result = findAvailableContainers(ctx, [11], 8, 12, [], new Set(["protected-item"]));

            expect(result).toEqual([{ containerIndex: 2, itemIndex: 11, itemType: "row" }]);
        });

        it("grows when every existing container is active", () => {
            ctx.values.set("numContainers", 2);
            ctx.values.set("containerItemKey0", "item10");
            ctx.values.set("containerItemKey1", "item11");

            mockState.indexByKey.set("item10", 10);
            mockState.indexByKey.set("item11", 11);
            setContainerItemType(0, "header");
            setContainerItemType(1, "footer");

            mockState.props.getItemType = () => "row";
            const result = findAvailableContainers(ctx, [12], 8, 12, []);

            expect(result).toEqual([{ containerIndex: 2, itemIndex: 12, itemType: "row" }]);
        });

        it("reuses existing containers across sequential long-tail item types", () => {
            ctx.values.set("numContainers", 3);

            for (let containerIndex = 0; containerIndex < 3; containerIndex++) {
                const key = `seed-${containerIndex}`;
                ctx.values.set(`containerItemKey${containerIndex}`, key);
                mockState.indexByKey.set(key, -10 + containerIndex);
                setContainerItemType(containerIndex, `seed-type-${containerIndex}`);
            }

            for (let itemIndex = 0; itemIndex < 20; itemIndex++) {
                const itemType = `type-${itemIndex}`;
                mockState.props.getItemType = () => itemType;
                const result = findAvailableContainers(ctx, [itemIndex], itemIndex, itemIndex, []);
                const allocation = result[0];
                const oldKey = ctx.values.get(`containerItemKey${allocation.containerIndex}`);
                const nextKey = `item-${itemIndex}`;

                expect(allocation.containerIndex).toBeLessThan(3);
                mockState.indexByKey.delete(oldKey);
                mockState.indexByKey.set(nextKey, itemIndex);
                setContainerItemType(allocation.containerIndex, itemType);
                ctx.values.set(`containerItemKey${allocation.containerIndex}`, nextKey);
            }
        });

        it("does not retype a container needed by a later item in the same batch", () => {
            ctx.values.set("numContainers", 2);
            ctx.values.set("containerItemKey0", "footer-item");
            ctx.values.set("containerItemKey1", "header-item");

            mockState.indexByKey.set("footer-item", 0);
            mockState.indexByKey.set("header-item", 20);
            setContainerItemType(0, "footer");
            setContainerItemType(1, "header");

            const itemTypes = new Map([
                [10, "row"],
                [11, "footer"],
            ]);
            mockState.props.getItemType = (_item, index) => itemTypes.get(index);
            const result = findAvailableContainers(ctx, [10, 11], 8, 12, []);

            expect(result).toEqual([
                { containerIndex: 1, itemIndex: 10, itemType: "row" },
                { containerIndex: 0, itemIndex: 11, itemType: "footer" },
            ]);
        });
    });

    describe("mixed scenarios", () => {
        it("should combine unallocated, out-of-view, and new containers", () => {
            ctx.values.set("numContainers", 3);
            ctx.values.set("numContainersPooled", 10);
            ctx.values.set("containerItemKey0", undefined); // unallocated
            ctx.values.set("containerItemKey1", "item0"); // out of view (before)
            ctx.values.set("containerItemKey2", "item15"); // out of view (after)

            mockState.indexByKey.set("item0", 0);
            mockState.indexByKey.set("item15", 15);

            const result = containerIndices(findAvailableContainers(ctx, neededItems(5), 5, 10, []));

            // Should get: unallocated (0), out of view (1, 2), new containers (3, 4)
            expect(result).toEqual([0, 1, 2, 3, 4]);
        });

        it.each([
            { animated: true, expected: [0, 3, 4] },
            { animated: false, expected: [0, 1, 2] },
        ])(
            "avoids assigned container reuse only during active layout animation (animated=$animated)",
            ({ animated, expected }) => {
                ctx.values.set("numContainers", 3);
                ctx.values.set("numContainersPooled", 10);
                ctx.values.set("containerItemKey0", undefined); // unallocated
                ctx.values.set("containerItemKey1", "item0"); // out of view (before)
                ctx.values.set("containerItemKey2", "item15"); // out of view (after)

                mockState.indexByKey.set("item0", 0);
                mockState.indexByKey.set("item15", 15);
                mockState.props.recycleItems = true;
                mockState.props.positionComponentInternal = () => null;
                mockState.props.hasItemLayoutAnimationInternal = animated;

                const result = containerIndices(findAvailableContainers(ctx, neededItems(3), 5, 10, []));

                expect(result).toEqual(expected);
            },
        );
    });

    describe("edge cases", () => {
        it("should handle empty container pool", () => {
            ctx.values.set("numContainers", 0);
            ctx.values.set("numContainersPooled", 10);

            const result = containerIndices(findAvailableContainers(ctx, neededItems(2), 0, 10, []));

            expect(result).toEqual([0, 1]);
        });

        it("should handle zero containers needed", () => {
            ctx.values.set("numContainers", 5);
            ctx.values.set("containerItemKey0", undefined);

            const result = containerIndices(findAvailableContainers(ctx, [], 0, 10, []));

            // The real function doesn't allocate when numNeeded=0
            expect(result).toEqual([]);
        });

        it("should handle invalid buffered range (start > end)", () => {
            ctx.values.set("numContainers", 1);
            ctx.values.set("containerItemKey0", "item5");

            mockState.indexByKey.set("item5", 5);

            // Invalid range: start > end
            const result = containerIndices(findAvailableContainers(ctx, neededItems(1), 10, 5, []));

            // Should still work, treating all containers as out of view
            expect(result).toEqual([0]);
        });

        it("should handle large numNeeded efficiently", () => {
            ctx.values.set("numContainers", 2);
            ctx.values.set("numContainersPooled", 2000);

            const start = Date.now();
            const result = containerIndices(findAvailableContainers(ctx, neededItems(1000), 0, 10, []));
            const duration = Date.now() - start;

            // Should create many new containers efficiently
            expect(result.length).toBe(1000);
            expect(result[0]).toBe(0);
            expect(result[1]).toBe(1);
            expect(result[999]).toBe(999);
            expect(duration).toBeLessThan(100); // Should complete quickly
        });
    });

    describe("catastrophic failure scenarios", () => {
        it("should handle inconsistent indexByKey data", () => {
            ctx.values.set("numContainers", 2);
            ctx.values.set("numContainersPooled", 10);
            ctx.values.set("containerItemKey0", "item0");
            ctx.values.set("containerItemKey1", "item1");

            // indexByKey has keys that don't exist in containerData
            mockState.indexByKey.set("item0", 15); // Put item0 out of view (beyond range 0-8)
            mockState.indexByKey.set("nonexistent", 10);
            // Missing item1 in indexByKey

            const result = containerIndices(findAvailableContainers(ctx, neededItems(2), 0, 8, []));

            // Container 0 is now out of view, container 1 has no indexByKey entry so is skipped
            // Function should return out of view container 0 + new container 2
            expect(result.length).toBe(2);
            expect(result).toEqual([0, 2]);
        });

        it("should handle corrupted pendingRemoval with duplicates", () => {
            ctx.values.set("numContainers", 2);
            ctx.values.set("containerItemKey0", "item0");
            ctx.values.set("containerItemKey1", "item1");

            const pendingRemoval = [0, 0, 1, 1, 0]; // duplicates
            const result = containerIndices(findAvailableContainers(ctx, neededItems(2), 0, 10, pendingRemoval));

            expect(result).toEqual([0, 1]);
            expect(pendingRemoval).toEqual([]);
        });

        it("should handle missing container keys gracefully", () => {
            ctx.values.set("numContainers", 3);
            // Don't set containerItemKey values - they'll be undefined

            const result = containerIndices(findAvailableContainers(ctx, neededItems(2), 0, 10, []));

            // Should treat all as unallocated and return first 2
            expect(result).toEqual([0, 1]);
        });

        it("should handle extreme distance values", () => {
            ctx.values.set("numContainers", 1);
            ctx.values.set("containerItemKey0", "item0");

            mockState.indexByKey.set("item0", Number.MAX_SAFE_INTEGER);

            const result = containerIndices(findAvailableContainers(ctx, neededItems(1), 0, 10, []));

            // Should handle extremely large distance without overflow
            expect(result).toEqual([0]);
        });
    });

    describe("performance benchmarks", () => {
        it("should handle large container pools efficiently", () => {
            mockState.props.recycleItems = true;
            const numContainers = 1000;
            ctx.values.set("numContainers", numContainers);

            // Make some containers allocated and out of view
            for (let i = 0; i < 100; i++) {
                ctx.values.set(`containerItemKey${i}`, `item${i}`);
                mockState.indexByKey.set(`item${i}`, i + 1000); // Far out of view
            }

            const start = Date.now();
            const result = containerIndices(findAvailableContainers(ctx, neededItems(50), 0, 10, []));
            const duration = Date.now() - start;

            // Reuse the 50 farthest warm containers before activating empty slots
            expect(result.length).toBe(50);
            expect(result[0]).toBe(50);
            expect(result[49]).toBe(99);
            expect(duration).toBeLessThan(50); // Should complete quickly
        });

        it("should prioritize by distance correctly with many containers", () => {
            ctx.values.set("numContainers", 100);

            // Create containers with varying distances
            for (let i = 0; i < 100; i++) {
                ctx.values.set(`containerItemKey${i}`, `item${i}`);
                mockState.indexByKey.set(`item${i}`, i * 10); // Distances: 0, 10, 20, ...
            }

            const result = containerIndices(findAvailableContainers(ctx, neededItems(5), 500, 510, []));

            // Should pick containers furthest from range 500-510
            expect(result.length).toBe(5);
            // The furthest containers should be at indices with largest distances
            expect(
                result.some((idx) => {
                    const itemKey = ctx.values.get(`containerItemKey${idx}`);
                    const itemIndex = mockState.indexByKey.get(itemKey!);
                    return itemIndex! >= 900; // Very far from 500-510 range
                }),
            ).toBe(true);
        });
    });
});
