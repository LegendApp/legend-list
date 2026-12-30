import { afterEach, beforeEach, describe, expect, it, mock, spyOn } from "bun:test";
import "../setup";

import * as calculateItemsInViewModule from "@/core/calculateItemsInView";
import { batchItemSizeUpdates } from "@/core/updateItemSizes";
import { processContainerLayout } from "@/hooks/useContainerMeasurement";
import { Platform } from "@/platform/Platform";
import { normalizeMaintainVisibleContentPosition } from "@/utils/normalizeMaintainVisibleContentPosition";
import { createMockContext } from "../__mocks__/createMockContext";

const originalPlatform = Platform.OS;
const originalRequestAnimationFrame = globalThis.requestAnimationFrame;

function createContext() {
    const ctx = createMockContext(
        {
            containerItemKey0: "item_0",
            containerItemKey1: "item_1",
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
                maintainVisibleContentPosition: normalizeMaintainVisibleContentPosition(false),
            },
            startBuffered: 0,
        },
    );
    ctx.state.containerItemKeys.set("item_0", 0);
    ctx.state.containerItemKeys.set("item_1", 1);
    return ctx;
}

function createMeasurementState(itemKey: string, lastSize: number) {
    return {
        crossSize: 400,
        didLayout: true,
        horizontal: false,
        itemKey,
        lastSize: { height: lastSize, width: 400 },
    };
}

beforeEach(() => {
    Platform.OS = "web";
});

afterEach(() => {
    Platform.OS = originalPlatform;
    globalThis.requestAnimationFrame = originalRequestAnimationFrame;
});

describe("useContainerMeasurement web", () => {
    it("uses the current item's authoritative size after recycling", () => {
        const raf = mock((_callback: FrameRequestCallback) => 1);
        globalThis.requestAnimationFrame = raf;
        const calculateSpy = spyOn(calculateItemsInViewModule, "calculateItemsInView").mockImplementation(() => {});
        const ctx = createContext();
        ctx.state.sizesKnown.set("item_0", 100);
        const state = createMeasurementState("item_0", 220);

        processContainerLayout({
            containerId: 0,
            ctx,
            rectangle: { height: 150, width: 400, x: 0, y: 0 },
            ref: { current: null },
            state,
        });

        expect(raf).not.toHaveBeenCalled();
        expect(ctx.state.sizesKnown.get("item_0")).toBe(150);
        expect(calculateSpy).toHaveBeenCalledTimes(1);
        calculateSpy.mockRestore();
    });

    it("confirms simultaneous shrinks in one frame and one size batch", () => {
        const frameCallbacks: FrameRequestCallback[] = [];
        globalThis.requestAnimationFrame = mock((callback: FrameRequestCallback) => {
            frameCallbacks.push(callback);
            return frameCallbacks.length;
        });
        const calculateSpy = spyOn(calculateItemsInViewModule, "calculateItemsInView").mockImplementation(() => {});
        const ctx = createContext();
        ctx.state.sizesKnown.set("item_0", 200);
        ctx.state.sizesKnown.set("item_1", 220);

        processContainerLayout({
            containerId: 0,
            ctx,
            rectangle: { height: 150, width: 400, x: 0, y: 0 },
            ref: { current: { getBoundingClientRect: () => ({ height: 150, width: 400 }) } as any },
            state: createMeasurementState("item_0", 200),
        });
        processContainerLayout({
            containerId: 1,
            ctx,
            rectangle: { height: 170, width: 400, x: 0, y: 0 },
            ref: { current: { getBoundingClientRect: () => ({ height: 170, width: 400 }) } as any },
            state: createMeasurementState("item_1", 220),
        });

        expect(frameCallbacks).toHaveLength(1);
        expect(ctx.state.sizesKnown.get("item_0")).toBe(200);
        expect(ctx.state.sizesKnown.get("item_1")).toBe(220);

        frameCallbacks[0](0);

        expect(ctx.state.sizesKnown.get("item_0")).toBe(150);
        expect(ctx.state.sizesKnown.get("item_1")).toBe(170);
        expect(calculateSpy).toHaveBeenCalledTimes(1);
        calculateSpy.mockRestore();
    });

    it("drops a shrink confirmation after the container is recycled", () => {
        const frameCallbacks: FrameRequestCallback[] = [];
        globalThis.requestAnimationFrame = mock((callback: FrameRequestCallback) => {
            frameCallbacks.push(callback);
            return frameCallbacks.length;
        });
        const calculateSpy = spyOn(calculateItemsInViewModule, "calculateItemsInView").mockImplementation(() => {});
        const ctx = createContext();
        ctx.state.sizesKnown.set("item_0", 200);
        const state = createMeasurementState("item_0", 200);

        processContainerLayout({
            containerId: 0,
            ctx,
            rectangle: { height: 150, width: 400, x: 0, y: 0 },
            ref: { current: { getBoundingClientRect: () => ({ height: 150, width: 400 }) } as any },
            state,
        });
        state.itemKey = "item_1";
        ctx.values.set("containerItemKey0", "item_1");

        frameCallbacks[0](0);

        expect(ctx.state.sizesKnown.get("item_0")).toBe(200);
        expect(calculateSpy).not.toHaveBeenCalled();
        calculateSpy.mockRestore();
    });

    it("cancels a pending shrink when the container grows before confirmation", () => {
        const frameCallbacks: FrameRequestCallback[] = [];
        globalThis.requestAnimationFrame = mock((callback: FrameRequestCallback) => {
            frameCallbacks.push(callback);
            return frameCallbacks.length;
        });
        const calculateSpy = spyOn(calculateItemsInViewModule, "calculateItemsInView").mockImplementation(() => {});
        const ctx = createContext();
        ctx.state.sizesKnown.set("item_0", 200);
        const state = createMeasurementState("item_0", 200);
        const ref = { current: { getBoundingClientRect: () => ({ height: 230, width: 400 }) } as any };

        processContainerLayout({
            containerId: 0,
            ctx,
            rectangle: { height: 150, width: 400, x: 0, y: 0 },
            ref,
            state,
        });
        processContainerLayout({
            containerId: 0,
            ctx,
            rectangle: { height: 230, width: 400, x: 0, y: 0 },
            ref,
            state,
        });

        expect(frameCallbacks).toHaveLength(1);
        expect(ctx.state.sizesKnown.get("item_0")).toBe(230);
        frameCallbacks[0](0);
        expect(ctx.state.sizesKnown.get("item_0")).toBe(230);
        expect(calculateSpy).toHaveBeenCalledTimes(1);
        calculateSpy.mockRestore();
    });

    it("skips a shrink superseded while confirming another row in the frame", () => {
        const frames: FrameRequestCallback[] = [];
        globalThis.requestAnimationFrame = (callback) => frames.push(callback);
        const calculateSpy = spyOn(calculateItemsInViewModule, "calculateItemsInView").mockImplementation(() => {});
        const ctx = createContext();
        ctx.state.sizesKnown.set("item_0", 200);
        ctx.state.sizesKnown.set("item_1", 200);
        const later = createMeasurementState("item_1", 200);
        const staleRead = mock(() => ({ height: 110, width: 400 }));
        const measureLater = (height: number) =>
            processContainerLayout({
                containerId: 1,
                ctx,
                rectangle: { height, width: 400, x: 0, y: 0 },
                ref: { current: { getBoundingClientRect: staleRead } as any },
                state: later,
            });
        processContainerLayout({
            containerId: 0,
            ctx,
            rectangle: { height: 150, width: 400, x: 0, y: 0 },
            ref: {
                current: {
                    getBoundingClientRect: () => {
                        measureLater(235);
                        return { height: 150, width: 400 };
                    },
                } as any,
            },
            state: createMeasurementState("item_0", 200),
        });
        measureLater(110);
        expect(frames).toHaveLength(1);
        frames[0](0);
        expect(staleRead).not.toHaveBeenCalled();
        expect(ctx.state.sizesKnown.get("item_1")).toBe(235);
        expect(calculateSpy).toHaveBeenCalledTimes(1);
        calculateSpy.mockRestore();
    });

    it("replaces an earlier pending shrink for the same container", () => {
        const frameCallbacks: FrameRequestCallback[] = [];
        globalThis.requestAnimationFrame = mock((callback: FrameRequestCallback) => {
            frameCallbacks.push(callback);
            return frameCallbacks.length;
        });
        const calculateSpy = spyOn(calculateItemsInViewModule, "calculateItemsInView").mockImplementation(() => {});
        const ctx = createContext();
        ctx.state.sizesKnown.set("item_0", 200);
        const state = createMeasurementState("item_0", 200);
        let confirmedHeight = 150;
        const ref = { current: { getBoundingClientRect: () => ({ height: confirmedHeight, width: 400 }) } as any };

        processContainerLayout({
            containerId: 0,
            ctx,
            rectangle: { height: 150, width: 400, x: 0, y: 0 },
            ref,
            state,
        });
        confirmedHeight = 140;
        processContainerLayout({
            containerId: 0,
            ctx,
            rectangle: { height: 140, width: 400, x: 0, y: 0 },
            ref,
            state,
        });

        expect(frameCallbacks).toHaveLength(1);
        frameCallbacks[0](0);
        expect(ctx.state.sizesKnown.get("item_0")).toBe(140);
        expect(calculateSpy).toHaveBeenCalledTimes(1);
        calculateSpy.mockRestore();
    });

    it("applies a shrink immediately when the row was resized on the other axis", () => {
        const raf = mock((_callback: FrameRequestCallback) => 1);
        globalThis.requestAnimationFrame = raf;
        const calculateSpy = spyOn(calculateItemsInViewModule, "calculateItemsInView").mockImplementation(() => {});
        const ctx = createContext();
        ctx.state.sizesKnown.set("item_0", 200);

        // A wider row wraps its text onto fewer lines, so the shorter height is its real size.
        batchItemSizeUpdates(() => {
            processContainerLayout({
                containerId: 0,
                ctx,
                rectangle: { height: 150, width: 500, x: 0, y: 0 },
                ref: { current: null },
                state: createMeasurementState("item_0", 200),
            });
        });

        expect(raf).not.toHaveBeenCalled();
        expect(ctx.state.sizesKnown.get("item_0")).toBe(150);
        calculateSpy.mockRestore();
    });

    it("applies the first shrink after mount when the layout pass read another width", async () => {
        const { measureContainersInLayoutEffect } = await import(
            "../../src/core/measureContainersInLayoutEffect.ts?web-first-shrink"
        );
        const raf = mock((_callback: FrameRequestCallback) => 1);
        globalThis.requestAnimationFrame = raf;
        const calculateSpy = spyOn(calculateItemsInViewModule, "calculateItemsInView").mockImplementation(() => {});
        const ctx = createContext();
        const element = {
            getBoundingClientRect: () => ({ height: 200, width: 400 }),
            offsetHeight: 200,
            offsetWidth: 400,
        };
        const row = { current: element, horizontal: false, itemKey: "item_0", triggerLayout: () => {} } as any;
        ctx.state.props.keyExtractor = (item: any) => item.id;
        ctx.viewRefs.set(0, row);
        measureContainersInLayoutEffect(ctx);
        expect(ctx.state.sizesKnown.get("item_0")).toBe(200);

        const rectangle = { height: 150, width: 500, x: 0, y: 0 };
        batchItemSizeUpdates(() => processContainerLayout({ containerId: 0, ctx, rectangle, ref: row, state: row }));

        expect(raf).not.toHaveBeenCalled();
        expect(ctx.state.sizesKnown.get("item_0")).toBe(150);
        calculateSpy.mockRestore();
    });

    it("applies MVCP-active shrinks immediately in the observer batch", () => {
        const raf = mock((_callback: FrameRequestCallback) => 1);
        globalThis.requestAnimationFrame = raf;
        const calculateSpy = spyOn(calculateItemsInViewModule, "calculateItemsInView").mockImplementation(() => {});
        const ctx = createContext();
        ctx.state.dataChangeNeedsScrollUpdate = true;
        ctx.state.sizesKnown.set("item_0", 200);
        ctx.state.sizesKnown.set("item_1", 220);

        batchItemSizeUpdates(() => {
            processContainerLayout({
                containerId: 0,
                ctx,
                rectangle: { height: 150, width: 400, x: 0, y: 0 },
                ref: { current: null },
                state: createMeasurementState("item_0", 200),
            });
            processContainerLayout({
                containerId: 1,
                ctx,
                rectangle: { height: 170, width: 400, x: 0, y: 0 },
                ref: { current: null },
                state: createMeasurementState("item_1", 220),
            });
        });

        expect(raf).not.toHaveBeenCalled();
        expect(ctx.state.sizesKnown.get("item_0")).toBe(150);
        expect(ctx.state.sizesKnown.get("item_1")).toBe(170);
        expect(calculateSpy).toHaveBeenCalledTimes(1);
        calculateSpy.mockRestore();
    });
});
