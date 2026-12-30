import { afterEach, beforeEach, describe, expect, it, mock, spyOn } from "bun:test";
import { getContainerSlot } from "../../src/core/containerItemMetadata";
import "../setup";

import * as calculateItemsInViewModule from "../../src/core/calculateItemsInView";
import { createContainerItemMetadata } from "../../src/core/containerItemMetadata";
import { applyDataSourceMutationBatches } from "../../src/core/DataSourceMutationCoordinator";
import { syncLayoutStoreStructure } from "../../src/core/layoutStoreLifecycle";
import { measureContainersInLayoutEffect } from "../../src/core/measureContainersInLayoutEffect.native";
import { getContainerLayoutEffectScope, scheduleContainerLayout } from "../../src/core/scheduleContainerLayout";
import { processContainerLayout } from "../../src/hooks/useContainerMeasurement";
import { Platform } from "../../src/platform/Platform";
import type { StateContext } from "../../src/state/state";
import { createMockContext } from "../__mocks__/createMockContext";

describe("measureContainersInLayoutEffect", () => {
    let ctx: StateContext;
    let previousPlatform: typeof Platform.OS;

    beforeEach(() => {
        previousPlatform = Platform.OS;
        Platform.OS = "ios";
        ctx = createMockContext(
            {
                containerItemKey0: "item_0",
                containerItemKey1: "item_1",
                containerLayoutReady0: false,
                containerLayoutReady1: false,
                otherAxisSize: 400,
                readyToRender: true,
            },
            {
                didContainersLayout: true,
                endBuffered: 1,
                indexByKey: new Map([
                    ["item_0", 0],
                    ["item_1", 1],
                ]),
                props: {
                    data: [{ id: "item_0" }, { id: "item_1" }],
                    estimatedItemSize: 100,
                    // Reveal only runs for lists that opted into hiding.
                    hideItemsUntilMeasured: true,
                },
                sizes: new Map([
                    ["item_0", 100],
                    ["item_1", 100],
                ]),
                sizesKnown: new Map([
                    ["item_0", 100],
                    ["item_1", 100],
                ]),
                startBuffered: 0,
            },
        );
        ctx.state.containerItemKeys.set("item_0", 0);
        ctx.state.containerItemKeys.set("item_1", 1);
    });

    afterEach(() => {
        Platform.OS = previousPlatform;
    });

    it("measures the assigned source object even if a new read would return a distinct object", () => {
        const item = { id: "item_0" };
        let reads = 0;
        ctx.state.props.dataSource = {
            getItem: () => ({ ...item, read: ++reads }),
            getKey: () => item.id,
            getLength: () => 1,
            getRevision: () => 0,
            subscribe: () => () => {},
        };
        ctx.state.props.getFixedItemSize = (value) => (value === item ? 100 : 200);
        const slot = getContainerSlot(ctx.state, 0);
        slot.item = createContainerItemMetadata(ctx.state, 0, item);
        measureContainersInLayoutEffect(ctx, new Set([0]));
        expect(slot.item.itemData).toBe(item);
        expect(slot.item.fixedItemSize).toBe(100);
        expect(reads).toBe(0);
    });

    it("batches drag layouts and discards measurements for recycled slots", async () => {
        Platform.OS = "macos";
        ctx.state.scrollbarDragging = true;
        const layout = (id: number, height: number) =>
            processContainerLayout({
                containerId: id,
                ctx,
                rectangle: { height, width: 400, x: 0, y: 0 },
                ref: { current: null },
                state: { horizontal: false, itemKey: `item_${id}` },
            });
        layout(0, 120);
        layout(1, 150);
        expect(ctx.state.sizesKnown.get("item_0")).toBe(100);
        getContainerSlot(ctx.state, 1).generation++;
        await Promise.resolve();
        expect(ctx.state.sizesKnown.get("item_0")).toBe(120);
        expect(ctx.state.sizesKnown.get("item_1")).toBe(100);
        ctx.state.scrollbarDragging = false;
        layout(0, 140);
        expect(ctx.state.sizesKnown.get("item_0")).toBe(140);
    });

    it("skips already-known fixed source items without native measurement", () => {
        const item = { id: "item_0" };
        ctx.state.props.data = [];
        ctx.state.props.dataSource = {
            getItem: () => item,
            getKey: () => item.id,
            getLength: () => 1,
            getRevision: () => 0,
            subscribe: () => () => {},
        };
        ctx.state.props.getFixedItemSize = () => 100;
        let measured = false;
        ctx.viewRefs.set(0, {
            current: {
                measure: () => {
                    measured = true;
                },
            },
        } as any);
        measureContainersInLayoutEffect(ctx, new Set([0]));
        expect(measured).toBe(false);
        expect(ctx.values.get("containerLayoutReady0")).toBe(true);
    });

    it("collects synchronous Fabric measurements before one recalculation", () => {
        const calculateSpy = spyOn(calculateItemsInViewModule, "calculateItemsInView").mockImplementation(() => {});
        ctx.viewRefs.set(0, {
            current: {
                measure: (callback: any) => callback(0, 0, 400, 150),
            },
        } as any);
        ctx.viewRefs.set(1, {
            current: {
                measure: (callback: any) => callback(0, 0, 400, 220),
            },
        } as any);

        measureContainersInLayoutEffect(ctx);

        expect(ctx.state.sizesKnown.get("item_0")).toBe(150);
        expect(ctx.state.sizesKnown.get("item_1")).toBe(220);
        expect(ctx.values.get("containerLayoutReady0")).toBe(true);
        expect(ctx.values.get("containerLayoutReady1")).toBe(true);
        expect(calculateSpy).toHaveBeenCalledTimes(1);
        calculateSpy.mockRestore();
    });

    it("ignores a NaN Fabric measurement from a container that has no layout yet", () => {
        const calculateSpy = spyOn(calculateItemsInViewModule, "calculateItemsInView").mockImplementation(() => {});
        ctx.state.totalSize = 200;
        ctx.viewRefs.set(0, {
            current: {
                measure: (callback: any) => callback(0, 0, Number.NaN, Number.NaN),
            },
        } as any);
        ctx.viewRefs.set(1, {
            current: {
                measure: (callback: any) => callback(0, 0, 400, 220),
            },
        } as any);

        measureContainersInLayoutEffect(ctx);

        // The container's onLayout reports its real size once it has one.
        expect(ctx.state.sizesKnown.get("item_0")).toBe(100);
        expect(ctx.state.sizesKnown.get("item_1")).toBe(220);
        expect(ctx.state.totalSize).toBe(320);
        expect(ctx.values.get("otherAxisSize")).toBe(400);
        calculateSpy.mockRestore();
    });

    it("measures unloaded source slots without calling the fixed-size callback", () => {
        ctx.state.props.data = [];
        ctx.state.props.dataSource = {
            getItem: () => undefined,
            getKey: () => "item_0",
            getLength: () => 1,
            getRevision: () => 0,
            subscribe: () => () => {},
        };
        let fixedCalls = 0;
        ctx.state.props.getFixedItemSize = () => {
            fixedCalls++;
            return 100;
        };
        let measurements = 0;
        ctx.viewRefs.set(0, {
            current: {
                measure: (callback: any) => {
                    measurements++;
                    callback(0, 0, 400, 120);
                },
            },
        } as any);
        measureContainersInLayoutEffect(ctx, new Set([0]));
        expect(fixedCalls).toBe(0);
        expect(measurements).toBe(1);
        expect(ctx.state.sizesKnown.get("item_0")).toBe(120);
        expect(ctx.values.get("containerLayoutReady0")).toBe(true);
    });

    it("skips per-container reveal bookkeeping when hiding is disabled", () => {
        const calculateSpy = spyOn(calculateItemsInViewModule, "calculateItemsInView").mockImplementation(() => {});
        let hideItemsUntilMeasuredReads = 0;
        Object.defineProperty(ctx.state.props, "hideItemsUntilMeasured", {
            configurable: true,
            get: () => {
                hideItemsUntilMeasuredReads++;
                return false;
            },
        });
        ctx.viewRefs.set(0, {
            current: {
                measure: (callback: any) => callback(0, 0, 400, 150),
            },
        } as any);
        ctx.viewRefs.set(1, {
            current: {
                measure: (callback: any) => callback(0, 0, 400, 220),
            },
        } as any);

        measureContainersInLayoutEffect(ctx);

        expect(hideItemsUntilMeasuredReads).toBe(1);
        expect(ctx.values.get("containerLayoutReady0")).toBe(false);
        expect(ctx.values.get("containerLayoutReady1")).toBe(false);
        expect(ctx.state.sizesKnown.get("item_0")).toBe(150);
        expect(ctx.state.sizesKnown.get("item_1")).toBe(220);
        expect(calculateSpy).toHaveBeenCalledTimes(1);
        calculateSpy.mockRestore();
    });

    it("measures only containers assigned since the previous commit", () => {
        const calculateSpy = spyOn(calculateItemsInViewModule, "calculateItemsInView").mockImplementation(() => {});
        ctx.viewRefs.set(0, {
            current: {
                measure: (callback: any) => callback(0, 0, 400, 150),
            },
        } as any);
        ctx.viewRefs.set(1, {
            current: {
                measure: (callback: any) => callback(0, 0, 400, 220),
            },
        } as any);
        scheduleContainerLayout(ctx, 1);

        measureContainersInLayoutEffect(ctx, getContainerLayoutEffectScope(ctx)!);

        expect(ctx.state.sizesKnown.get("item_0")).toBe(100);
        expect(ctx.state.sizesKnown.get("item_1")).toBe(220);
        expect(ctx.values.get("containerLayoutReady0")).toBe(false);
        expect(ctx.values.get("containerLayoutReady1")).toBe(true);
        expect(calculateSpy).toHaveBeenCalledTimes(1);
        calculateSpy.mockRestore();
    });

    it("also measures mounted containers with pending anchor-reset keys", () => {
        const calculateSpy = spyOn(calculateItemsInViewModule, "calculateItemsInView").mockImplementation(() => {});
        ctx.state.userScrollAnchorReset = { keys: new Set(["item_0"]) };
        ctx.viewRefs.set(0, {
            current: {
                measure: (callback: any) => callback(0, 0, 400, 150),
            },
        } as any);
        ctx.viewRefs.set(1, {
            current: {
                measure: (callback: any) => callback(0, 0, 400, 220),
            },
        } as any);
        scheduleContainerLayout(ctx, 1);

        measureContainersInLayoutEffect(ctx, getContainerLayoutEffectScope(ctx)!);

        expect(ctx.state.sizesKnown.get("item_0")).toBe(150);
        expect(ctx.state.sizesKnown.get("item_1")).toBe(220);
        expect(ctx.state.userScrollAnchorReset?.keys.has("item_0") ?? false).toBe(false);
        expect(calculateSpy).toHaveBeenCalledTimes(1);
        calculateSpy.mockRestore();
    });

    it("skips native measurement for authoritative fixed sizes", () => {
        const calculateSpy = spyOn(calculateItemsInViewModule, "calculateItemsInView").mockImplementation(() => {});
        let fixedMeasureCalls = 0;
        let dynamicMeasureCalls = 0;
        ctx.state.props.getFixedItemSize = (item: { id: string }) => (item.id === "item_0" ? 100 : undefined);
        ctx.viewRefs.set(0, {
            current: {
                measure: () => {
                    fixedMeasureCalls++;
                },
            },
        } as any);
        ctx.viewRefs.set(1, {
            current: {
                measure: (callback: any) => {
                    dynamicMeasureCalls++;
                    callback(0, 0, 400, 220);
                },
            },
        } as any);

        measureContainersInLayoutEffect(ctx);

        expect(fixedMeasureCalls).toBe(0);
        expect(dynamicMeasureCalls).toBe(1);
        expect(ctx.values.get("containerLayoutReady0")).toBe(true);
        expect(ctx.values.get("containerLayoutReady1")).toBe(true);
        expect(ctx.state.sizesKnown.get("item_0")).toBe(100);
        expect(ctx.state.sizesKnown.get("item_1")).toBe(220);
        expect(calculateSpy).toHaveBeenCalledTimes(1);
        calculateSpy.mockRestore();
    });

    it("reuses the allocated item type and fixed size across committed measurement passes", () => {
        let fixedSizeCalls = 0;
        let itemTypeCalls = 0;
        let measureCalls = 0;
        ctx.state.props.getItemType = () => {
            itemTypeCalls++;
            return "fixed";
        };
        ctx.state.props.getFixedItemSize = () => {
            fixedSizeCalls++;
            return 100;
        };
        ctx.viewRefs.set(0, {
            current: {
                measure: () => {
                    measureCalls++;
                },
            },
        } as any);
        const itemData = ctx.state.props.data![0];
        const itemType = ctx.state.props.getItemType(itemData, 0);
        getContainerSlot(ctx.state, 0).item = createContainerItemMetadata(ctx.state, 0, itemData, itemType);

        measureContainersInLayoutEffect(ctx, new Set([0]));
        measureContainersInLayoutEffect(ctx, new Set([0]));

        expect(itemTypeCalls).toBe(1);
        expect(fixedSizeCalls).toBe(1);
        expect(measureCalls).toBe(0);
    });

    it("caches a dynamic fixed-size result without skipping its measurements", () => {
        let fixedSizeCalls = 0;
        let itemTypeCalls = 0;
        let measureCalls = 0;
        ctx.state.props.getItemType = () => {
            itemTypeCalls++;
            return "dynamic";
        };
        ctx.state.props.getFixedItemSize = () => {
            fixedSizeCalls++;
            return undefined;
        };
        ctx.viewRefs.set(0, {
            current: {
                measure: (callback: any) => {
                    measureCalls++;
                    callback(0, 0, 400, 120);
                },
            },
        } as any);
        const itemData = ctx.state.props.data![0];
        const itemType = ctx.state.props.getItemType(itemData, 0);
        getContainerSlot(ctx.state, 0).item = createContainerItemMetadata(ctx.state, 0, itemData, itemType);

        measureContainersInLayoutEffect(ctx, new Set([0]));
        measureContainersInLayoutEffect(ctx, new Set([0]));

        expect(itemTypeCalls).toBe(1);
        expect(fixedSizeCalls).toBe(1);
        expect(measureCalls).toBe(2);
        expect(ctx.state.sizesKnown.get("item_0")).toBe(120);
    });

    it("refreshes container metadata when its callback or data epoch changes", () => {
        let fixedSizeCalls = 0;
        let itemTypeCalls = 0;
        let measureCalls = 0;
        ctx.state.props.getItemType = () => {
            itemTypeCalls++;
            return "fixed";
        };
        ctx.state.props.getFixedItemSize = () => {
            fixedSizeCalls++;
            return 100;
        };
        const itemData = ctx.state.props.data![0];
        const itemType = ctx.state.props.getItemType(itemData, 0);
        getContainerSlot(ctx.state, 0).item = createContainerItemMetadata(ctx.state, 0, itemData, itemType);
        ctx.viewRefs.set(0, {
            current: {
                measure: (callback: any) => {
                    measureCalls++;
                    callback(0, 0, 400, 100);
                },
            },
        } as any);

        measureContainersInLayoutEffect(ctx, new Set([0]));
        ctx.state.props.getFixedItemSize = () => {
            fixedSizeCalls++;
            return 100;
        };
        measureContainersInLayoutEffect(ctx, new Set([0]));
        ctx.state.dataChangeEpoch++;
        measureContainersInLayoutEffect(ctx, new Set([0]));
        ctx.state.props.getFixedItemSize = undefined;
        measureContainersInLayoutEffect(ctx, new Set([0]));

        expect(itemTypeCalls).toBe(2);
        expect(fixedSizeCalls).toBe(3);
        expect(measureCalls).toBe(1);
        expect(ctx.state.containerSlots[0]?.item?.getFixedItemSize).toBeUndefined();
        expect(ctx.state.containerSlots[0]?.item?.fixedItemSize).toBeUndefined();
    });

    it("resolves pending anchor-reset keys when their fixed measurement is skipped", () => {
        ctx.state.props.getFixedItemSize = () => 100;
        ctx.state.userScrollAnchorReset = { keys: new Set(["item_0"]) };
        let measureCalls = 0;
        ctx.viewRefs.set(0, {
            current: {
                measure: () => {
                    measureCalls++;
                },
            },
        } as any);
        scheduleContainerLayout(ctx, 1);

        measureContainersInLayoutEffect(ctx, getContainerLayoutEffectScope(ctx)!);

        expect(measureCalls).toBe(0);
        expect(ctx.state.userScrollAnchorReset).toBeUndefined();
    });

    it("measures fixed items when the cached size is not authoritative", () => {
        ctx.state.props.getFixedItemSize = () => 120;
        let measureCalls = 0;
        ctx.viewRefs.set(0, {
            current: {
                measure: (callback: any) => {
                    measureCalls++;
                    callback(0, 0, 400, 120);
                },
            },
        } as any);

        measureContainersInLayoutEffect(ctx);

        expect(measureCalls).toBe(1);
        expect(ctx.state.sizesKnown.get("item_0")).toBe(120);
    });

    it("measures fixed items when the other axis still needs discovery", () => {
        ctx.state.props.getFixedItemSize = () => 100;
        ctx.state.needsOtherAxisSize = true;
        let measureCalls = 0;
        ctx.viewRefs.set(0, {
            current: {
                measure: (callback: any) => {
                    measureCalls++;
                    callback(0, 0, 450, 100);
                },
            },
        } as any);

        measureContainersInLayoutEffect(ctx);

        expect(measureCalls).toBe(1);
        expect(ctx.values.get("otherAxisSize")).toBe(450);
    });

    it("rejects a late measurement invalidated by a same-key source update", () => {
        let inLayoutEffect = false;
        const calculateSpy = spyOn(calculateItemsInViewModule, "calculateItemsInView").mockImplementation(() => {
            expect(inLayoutEffect).toBe(true);
        });
        const items = ctx.state.props.data;
        const source = {
            getItem: (index: number) => items[index],
            getKey: (index: number) => items[index].id,
            getLength: () => items.length,
            getRevision: () => 1,
            subscribe: () => () => {},
        };
        ctx.state.props.dataSource = source;
        ctx.state.idCache = items.map((item) => item.id);
        syncLayoutStoreStructure(ctx);
        let oldMeasurement: (x: number, y: number, width: number, height: number) => void;
        const triggerLayout = mock();
        ctx.viewRefs.set(0, {
            current: {
                measure: (callback: typeof oldMeasurement) => {
                    oldMeasurement = callback;
                },
            },
            triggerLayout,
        } as any);
        measureContainersInLayoutEffect(ctx, new Set([0]));
        applyDataSourceMutationBatches(ctx, source, [
            {
                length: 2,
                operations: [{ count: 1, index: 0, layout: "invalidate", type: "update" }],
                previousLength: 2,
                previousRevision: 0,
                revision: 1,
            },
        ]);
        oldMeasurement!(0, 0, 400, 120);
        expect(triggerLayout).toHaveBeenCalledTimes(1);
        expect(ctx.state.sizesKnown.has("item_0")).toBe(false);
        expect(ctx.values.get("containerLayoutReady0")).toBe(false);
        expect(calculateSpy).not.toHaveBeenCalled();

        ctx.viewRefs.set(0, {
            current: { measure: (callback: typeof oldMeasurement) => callback(0, 0, 400, 220) },
        } as any);
        inLayoutEffect = true;
        measureContainersInLayoutEffect(ctx, new Set([0]));
        inLayoutEffect = false;
        oldMeasurement!(0, 0, 400, 120);
        expect(ctx.state.sizesKnown.get("item_0")).toBe(220);
        expect(ctx.state.layout!.getSize(0)).toBe(220);
        expect(ctx.values.get("containerLayoutReady0")).toBe(true);
        expect(calculateSpy).toHaveBeenCalledTimes(1);
        calculateSpy.mockRestore();
        ctx.state.scheduledWork.dispose();
    });

    it("rechecks collected measurements when a source update invalidates an earlier result in the same pass", () => {
        const calculateSpy = spyOn(calculateItemsInViewModule, "calculateItemsInView").mockImplementation(() => {});
        const items = ctx.state.props.data;
        const source = {
            getItem: (index: number) => items[index],
            getKey: (index: number) => items[index].id,
            getLength: () => items.length,
            getRevision: () => 1,
            subscribe: () => () => {},
        };
        ctx.state.props.dataSource = source;
        ctx.state.idCache = items.map((item) => item.id);
        syncLayoutStoreStructure(ctx);
        const triggerLayout = mock();
        ctx.viewRefs.set(0, {
            current: { measure: (callback: any) => callback(0, 0, 400, 120) },
            triggerLayout,
        } as any);
        ctx.viewRefs.set(1, {
            current: {
                measure: (callback: any) => {
                    applyDataSourceMutationBatches(ctx, source, [
                        {
                            length: 2,
                            operations: [{ count: 1, index: 0, layout: "invalidate", type: "update" }],
                            previousLength: 2,
                            previousRevision: 0,
                            revision: 1,
                        },
                    ]);
                    callback(0, 0, 400, 230);
                },
            },
        } as any);
        measureContainersInLayoutEffect(ctx);
        expect(triggerLayout).toHaveBeenCalledTimes(1);
        expect(ctx.state.sizesKnown.has("item_0")).toBe(false);
        expect(ctx.values.get("containerLayoutReady0")).toBe(false);
        expect(ctx.state.sizesKnown.get("item_1")).toBe(230);
        expect(ctx.values.get("containerLayoutReady1")).toBe(true);
        expect(calculateSpy).toHaveBeenCalledTimes(1);
        calculateSpy.mockRestore();
        ctx.state.scheduledWork.dispose();
    });

    it("accepts the newest late measurement from consecutive same-key passes", () => {
        const calculateSpy = spyOn(calculateItemsInViewModule, "calculateItemsInView").mockImplementation(() => {});
        const measureCallbacks: Array<(x: number, y: number, width: number, height: number) => void> = [];
        ctx.viewRefs.set(0, {
            current: {
                measure: (callback: (typeof measureCallbacks)[number]) => {
                    measureCallbacks.push(callback);
                },
            },
        } as any);

        measureContainersInLayoutEffect(ctx, new Set([0]));
        measureContainersInLayoutEffect(ctx, new Set([0]));

        expect(measureCallbacks).toHaveLength(2);
        measureCallbacks[1](0, 0, 400, 160);
        measureCallbacks[0](0, 0, 400, 120);

        expect(ctx.state.sizesKnown.get("item_0")).toBe(160);
        expect(calculateSpy).toHaveBeenCalledTimes(1);
        calculateSpy.mockRestore();
    });

    it("accepts the newest late measurement after a container cycles back to the same item key", () => {
        const calculateSpy = spyOn(calculateItemsInViewModule, "calculateItemsInView").mockImplementation(() => {});
        const measureCallbacks: Array<(x: number, y: number, width: number, height: number) => void> = [];
        ctx.viewRefs.set(0, {
            current: {
                measure: (callback: (typeof measureCallbacks)[number]) => {
                    measureCallbacks.push(callback);
                },
            },
        } as any);

        measureContainersInLayoutEffect(ctx, new Set([0]));
        ctx.values.set("containerItemKey0", "item_1");
        getContainerSlot(ctx.state, 0).generation = 1;
        ctx.values.set("containerItemKey0", "item_0");
        getContainerSlot(ctx.state, 0).generation = 2;
        measureContainersInLayoutEffect(ctx, new Set([0]));

        expect(measureCallbacks).toHaveLength(2);
        expect(calculateSpy).not.toHaveBeenCalled();
        measureCallbacks[1](0, 0, 400, 160);
        measureCallbacks[0](0, 0, 400, 120);

        expect(ctx.state.sizesKnown.get("item_0")).toBe(160);
        expect(calculateSpy).toHaveBeenCalledTimes(1);
        calculateSpy.mockRestore();
    });

    it("does not reveal a newer assignment from a stale native measurement callback", () => {
        const measureCallbacks: Array<(x: number, y: number, width: number, height: number) => void> = [];
        ctx.viewRefs.set(0, {
            current: {
                measure: (callback: (typeof measureCallbacks)[number]) => {
                    measureCallbacks.push(callback);
                },
            },
        } as any);

        measureContainersInLayoutEffect(ctx, new Set([0]));
        ctx.values.set("containerItemKey0", "item_1");
        ctx.values.set("containerLayoutReady0", false);
        getContainerSlot(ctx.state, 0).generation++;

        measureCallbacks[0](0, 0, 400, 160);

        expect(ctx.values.get("containerLayoutReady0")).toBe(false);
    });

    it("reveals a container that has no view to measure", () => {
        // No viewRefs entry at all: nothing will ever call back to reveal this row.
        measureContainersInLayoutEffect(ctx, new Set([0]));

        expect(ctx.values.get("containerLayoutReady0")).toBe(true);
    });

    it("reveals a container whose view is detached or cannot measure", () => {
        ctx.viewRefs.set(0, { current: null } as any);
        ctx.viewRefs.set(1, { current: {} } as any);

        measureContainersInLayoutEffect(ctx, new Set([0, 1]));

        expect(ctx.values.get("containerLayoutReady0")).toBe(true);
        expect(ctx.values.get("containerLayoutReady1")).toBe(true);
    });
});
