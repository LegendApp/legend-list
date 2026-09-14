import { afterEach, beforeEach, describe, expect, it, spyOn } from "bun:test";
import "../setup"; // Import global test setup

import * as calculateItemsInViewModule from "../../src/core/calculateItemsInView";
import { doInitialAllocateContainers } from "../../src/core/doInitialAllocateContainers";
import type { StateContext } from "../../src/state/state";
import type { InternalState } from "../../src/types.internal";
import { createMockContext } from "../__mocks__/createMockContext";

describe("doInitialAllocateContainers", () => {
    let mockCtx: StateContext;
    let mockState: InternalState;
    let originalRAF: any;
    let rafCallbacks: ((time: number) => void)[];
    beforeEach(() => {
        mockCtx = createMockContext(
            {},
            {
                hasScrolled: false,
                props: {
                    data: [
                        { id: 0, text: "Item 0" },
                        { id: 1, text: "Item 1" },
                        { id: 2, text: "Item 2" },
                        { id: 3, text: "Item 3" },
                        { id: 4, text: "Item 4" },
                    ],
                    drawDistance: 50,
                    estimatedItemSize: 100,
                    keyExtractor: (item: any) => `item-${item.id}`,
                },
                scrollLength: 500,
            },
        );
        mockState = mockCtx.state;

        // Mock requestAnimationFrame
        originalRAF = globalThis.requestAnimationFrame;
        rafCallbacks = [];
        globalThis.requestAnimationFrame = (callback: (time: number) => void) => {
            rafCallbacks.push(callback);
            return rafCallbacks.length;
        };
    });

    afterEach(() => {
        // Restore original functions
        globalThis.requestAnimationFrame = originalRAF;
    });

    describe("basic functionality", () => {
        it("should allocate containers when conditions are met", () => {
            const result = doInitialAllocateContainers(mockCtx);

            expect(result).toBe(true);
            expect(mockCtx.values.get("numContainers")).toBeGreaterThan(0);
        });

        it("should return undefined when scrollLength is 0", () => {
            mockState.scrollLength = 0;

            const result = doInitialAllocateContainers(mockCtx);

            expect(result).toBeUndefined();
            expect(mockCtx.values.get("numContainers")).toBeUndefined();
        });

        it("should return undefined when data is empty", () => {
            mockState.props.data = [];

            const result = doInitialAllocateContainers(mockCtx);

            expect(result).toBeUndefined();
            expect(mockCtx.values.get("numContainers")).toBeUndefined();
        });

        it("should return undefined when containers already allocated", () => {
            mockCtx.values.set("numContainers", 10);

            const result = doInitialAllocateContainers(mockCtx);

            expect(result).toBeUndefined();
        });

        it("should allocate when numContainers is 0 (falsy)", () => {
            mockCtx.values.set("numContainers", 0);

            const result = doInitialAllocateContainers(mockCtx);

            // 0 is falsy, so it should trigger allocation
            expect(result).toBe(true);
            expect(mockCtx.values.get("numContainers")).toBeGreaterThan(0);
        });
    });

    describe("container calculation", () => {
        it("should calculate correct number of containers with estimatedItemSize", () => {
            mockState.props.estimatedItemSize = 100;
            mockState.scrollLength = 500;
            mockState.props.drawDistance = 50;
            mockState.props.numColumns = 1;

            doInitialAllocateContainers(mockCtx);

            // Expected: ceil((500 + 50*2) / 100) * 1 = 6 containers
            expect(mockCtx.values.get("numContainers")).toBe(6);
        });

        it("should use getFixedItemSize when available", () => {
            const getFixedItemSize = (_item: any, _index: number) => 150;
            mockState.props.getFixedItemSize = getFixedItemSize;
            mockState.scrollLength = 600;
            mockState.props.drawDistance = 100;

            doInitialAllocateContainers(mockCtx);

            // Expected: ceil((600 + 50*2) / 150) * 1 = 5 containers
            expect(mockCtx.values.get("numContainers")).toBe(5);
        });

        it("should handle getFixedItemSize returning undefined", () => {
            const getFixedItemSize = (_item: any, _index: number) => undefined;
            mockState.props.getFixedItemSize = getFixedItemSize;
            mockState.scrollLength = 600;
            mockState.props.drawDistance = 100;

            doInitialAllocateContainers(mockCtx);

            // Expected: ceil((600 + 50*2) / 100) * 1 = 7 containers
            expect(mockCtx.values.get("numContainers")).toBe(7);
        });

        it("should handle multi-column layouts", () => {
            mockState.props.numColumns = 2;
            mockState.props.estimatedItemSize = 100;
            mockState.scrollLength = 500;
            mockState.props.drawDistance = 50;

            doInitialAllocateContainers(mockCtx);

            // Expected: ceil((500 + 50*2) / 100) * 2 = 12 containers
            expect(mockCtx.values.get("numContainers")).toBe(12);
        });

        it("should handle fractional container calculations", () => {
            mockState.props.estimatedItemSize = 75;
            mockState.scrollLength = 500;
            mockState.props.drawDistance = 25;

            doInitialAllocateContainers(mockCtx);

            // Expected: ceil((500 + 25*2) / 75) * 1 = 8 containers
            expect(mockCtx.values.get("numContainers")).toBe(8);
        });

        it("should apply Extra multiplier correctly", () => {
            mockState.props.estimatedItemSize = 100;
            mockState.scrollLength = 400;
            mockState.props.drawDistance = 0;

            doInitialAllocateContainers(mockCtx);

            // Expected: ceil(400 / 100) * 1 = 4 containers
            expect(mockCtx.values.get("numContainers")).toBe(4);
        });

        it("caps drawDistance before the list is ready to render", () => {
            mockState.props.estimatedItemSize = 100;
            mockState.scrollLength = 500;
            mockState.props.drawDistance = 1_000;

            doInitialAllocateContainers(mockCtx);

            // Expected: ceil((500 + 50*2) / 100) * 1 = 6 containers
            expect(mockCtx.values.get("numContainers")).toBe(6);
        });

        it("uses the configured drawDistance after the list is ready to render", () => {
            mockCtx.values.set("readyToRender", true);
            mockState.props.estimatedItemSize = 100;
            mockState.scrollLength = 500;
            mockState.props.drawDistance = 1_000;

            doInitialAllocateContainers(mockCtx);

            // Expected: ceil((500 + 1000*2) / 100) * 1 = 25 containers
            expect(mockCtx.values.get("numContainers")).toBe(25);
        });

        it("samples distinct indices when estimating average size", () => {
            const data = [
                { id: 0, size: 100, text: "Item 0" },
                { id: 1, size: 200, text: "Item 1" },
                { id: 2, size: 300, text: "Item 2" },
            ];

            mockState.props.data = data;
            mockState.scrollLength = 600;
            mockState.props.drawDistance = 0;
            let callCount = 0;
            mockState.props.getFixedItemSize = (item: (typeof data)[number], _index: number) => {
                callCount++;
                return item.size;
            };

            doInitialAllocateContainers(mockCtx);

            // Average size is (100 + 200 + 300) / 3 = 200 so we need 3 containers
            expect(mockCtx.values.get("numContainers")).toBe(3);
            expect(callCount).toBe(data.length);
        });
    });

    describe("container initialization", () => {
        it("should set container positions to out of view", () => {
            doInitialAllocateContainers(mockCtx);

            const numContainers = mockCtx.values.get("numContainers");
            for (let i = 0; i < numContainers; i++) {
                expect(mockCtx.values.get(`containerPosition${i}`)).toBe(-10000000); // POSITION_OUT_OF_VIEW
            }
        });

        it("should set container columns to -1", () => {
            doInitialAllocateContainers(mockCtx);

            const numContainers = mockCtx.values.get("numContainers");
            for (let i = 0; i < numContainers; i++) {
                expect(mockCtx.values.get(`containerColumn${i}`)).toBe(-1);
            }
        });

        it("should set numContainersPooled to an integer at least as large as numContainers", () => {
            doInitialAllocateContainers(mockCtx);

            const numContainers = mockCtx.values.get("numContainers");
            const numPooled = mockCtx.values.get("numContainersPooled");

            expect(Number.isInteger(numPooled)).toBe(true);
            expect(numPooled).toBeGreaterThanOrEqual(numContainers);
        });

        it("uses the full draw distance for slots but only the capped distance for active rows", () => {
            mockState.props.data = Array.from({ length: 100 }, (_, id) => ({ id }));
            mockState.props.drawDistance = 1_000;
            mockState.props.estimatedItemSize = 72;
            mockState.scrollLength = 600;

            doInitialAllocateContainers(mockCtx);

            expect(mockCtx.values.get("numContainers")).toBe(10);
            expect(mockCtx.values.get("numContainersPooled")).toBe(45);
        });

        it("includes columns and row gaps in both window estimates", () => {
            mockState.props.data = Array.from({ length: 100 }, (_, id) => ({ id }));
            mockState.props.drawDistance = 1_200;
            mockState.props.estimatedItemSize = 90;
            mockState.props.numColumns = 2;
            mockState.scrollLength = 600;
            mockCtx.scrollAxisGap = 10;

            doInitialAllocateContainers(mockCtx);

            expect(mockCtx.values.get("numContainers")).toBe(14);
            expect(mockCtx.values.get("numContainersPooled")).toBe(72);
        });

        it("caps initial spare containers for large active windows", () => {
            mockState.props.data = Array.from({ length: 1_000 }, (_, id) => ({ id }));
            mockState.props.estimatedItemSize = 100;
            mockState.props.drawDistance = 0;
            mockState.scrollLength = 8_000;

            doInitialAllocateContainers(mockCtx);

            expect(mockCtx.values.get("numContainers")).toBe(80);
            expect(mockCtx.values.get("numContainersPooled")).toBe(144);
        });
    });

    describe("calculateItemsInView integration", () => {
        it("runs initial allocation as an initial layout pass instead of a data-change pass", () => {
            mockState.lastLayout = { height: 500, width: 300, x: 0, y: 0 };
            const calculateItemsInViewSpy = spyOn(
                calculateItemsInViewModule,
                "calculateItemsInView",
            ).mockImplementation(() => undefined);

            try {
                doInitialAllocateContainers(mockCtx);

                expect(calculateItemsInViewSpy).toHaveBeenCalledWith(mockCtx, {
                    initialLayout: true,
                });
                expect(calculateItemsInViewSpy.mock.calls[0][1]).not.toHaveProperty("dataChanged");
            } finally {
                calculateItemsInViewSpy.mockRestore();
            }
        });

        it("defers initial-scroll allocation as an initial layout pass instead of a data-change pass", () => {
            mockState.initialScroll = { index: 2, viewOffset: 0 };
            mockState.lastLayout = { height: 500, width: 300, x: 0, y: 0 };
            const calculateItemsInViewSpy = spyOn(
                calculateItemsInViewModule,
                "calculateItemsInView",
            ).mockImplementation(() => undefined);

            try {
                doInitialAllocateContainers(mockCtx);

                expect(calculateItemsInViewSpy).not.toHaveBeenCalled();
                expect(rafCallbacks).toHaveLength(1);

                rafCallbacks[0](Date.now());

                expect(calculateItemsInViewSpy).toHaveBeenCalledWith(mockCtx, {
                    initialLayout: true,
                });
                expect(calculateItemsInViewSpy.mock.calls[0][1]).not.toHaveProperty("dataChanged");
            } finally {
                calculateItemsInViewSpy.mockRestore();
            }
        });

        it("should handle different initialScroll configurations", () => {
            // Test with no initialScroll
            mockState.initialScroll = undefined;
            doInitialAllocateContainers(mockCtx);
            expect(mockCtx.values.get("numContainers")).toBeGreaterThan(0);

            // Reset for next test
            mockCtx.values.delete("numContainers");

            // Test with initialScroll set
            mockState.initialScroll = { index: 10, viewOffset: 100 };
            doInitialAllocateContainers(mockCtx);
            expect(mockCtx.values.get("numContainers")).toBeGreaterThan(0);

            // Note: calculateItemsInView behavior depends on IsNewArchitecture
            // which we cannot easily mock, so we just verify allocation succeeds
        });

        it("should handle initialScroll = 0 as falsy", () => {
            mockState.initialScroll = { index: 0, viewOffset: 0 };

            doInitialAllocateContainers(mockCtx);

            expect(mockCtx.values.get("numContainers")).toBeGreaterThan(0);
        });
    });

    describe("edge cases and error handling", () => {
        it("should handle very small estimated item sizes", () => {
            mockState.props.estimatedItemSize = 1;
            mockState.scrollLength = 1000;

            doInitialAllocateContainers(mockCtx);

            const numContainers = mockCtx.values.get("numContainers");
            expect(numContainers).toBeGreaterThan(0);
            expect(numContainers).toBeLessThan(10000); // Reasonable upper bound
        });

        it("should handle very large estimated item sizes", () => {
            mockState.props.estimatedItemSize = 10000;
            mockState.scrollLength = 500;

            doInitialAllocateContainers(mockCtx);

            const numContainers = mockCtx.values.get("numContainers");
            expect(numContainers).toBe(1); // Should still allocate at least 1
        });

        it("should handle zero scroll buffer", () => {
            mockState.props.drawDistance = 0;

            expect(() => {
                doInitialAllocateContainers(mockCtx);
            }).not.toThrow();

            expect(mockCtx.values.get("numContainers")).toBeGreaterThan(0);
        });

        it("should handle both undefined estimated item sizes", () => {
            mockState.props.estimatedItemSize = undefined as any;

            expect(() => {
                doInitialAllocateContainers(mockCtx);
            }).not.toThrow();

            // Should handle gracefully - may or may not allocate containers
        });

        it("should handle negative scroll length", () => {
            mockState.scrollLength = -100;

            const result = doInitialAllocateContainers(mockCtx);

            expect(result).toBeUndefined();
        });

        it("should handle zero scroll length", () => {
            mockState.scrollLength = 0;

            const result = doInitialAllocateContainers(mockCtx);

            expect(result).toBeUndefined();
        });

        it("should handle very large number of columns", () => {
            mockState.props.numColumns = 100;
            mockState.props.estimatedItemSize = 50;
            mockState.scrollLength = 500;

            doInitialAllocateContainers(mockCtx);

            const numContainers = mockCtx.values.get("numContainers");
            expect(numContainers).toBeGreaterThan(0);
        });
    });

    describe("performance considerations", () => {
        it("should handle large datasets efficiently", () => {
            const largeData = Array.from({ length: 10000 }, (_, i) => ({ id: i, text: `Item ${i}` }));
            mockState.props.data = largeData;

            const start = performance.now();
            doInitialAllocateContainers(mockCtx);
            const duration = performance.now() - start;

            expect(duration).toBeLessThan(10); // Should be fast
            expect(mockCtx.values.get("numContainers")).toBeGreaterThan(0);
        });

        it("should not over-allocate containers for normal use cases", () => {
            mockState.scrollLength = 1000;
            mockState.props.estimatedItemSize = 50;
            mockState.props.drawDistance = 100;

            doInitialAllocateContainers(mockCtx);

            const numContainers = mockCtx.values.get("numContainers");
            // Should be reasonable - not more than 100 containers for this case
            expect(numContainers).toBeLessThan(100);
            expect(numContainers).toBeGreaterThan(10);
        });

        it("should handle repeated calls gracefully", () => {
            // First call should allocate
            const result1 = doInitialAllocateContainers(mockCtx);
            expect(result1).toBe(true);

            // Subsequent calls should not re-allocate
            const result2 = doInitialAllocateContainers(mockCtx);
            expect(result2).toBeUndefined();

            const result3 = doInitialAllocateContainers(mockCtx);
            expect(result3).toBeUndefined();
        });
    });

    describe("integration scenarios", () => {
        it("should work with dynamic fixed item size function", () => {
            let callCount = 0;
            mockState.props.getFixedItemSize = (item: any, _index: number) => {
                callCount++;
                return item.id === 0 ? 200 : 100; // First item is larger
            };

            doInitialAllocateContainers(mockCtx);

            expect(callCount).toBe(mockState.props.data.length);
            expect(mockCtx.values.get("numContainers")).toBe(5);
        });

        it("should handle RAF scheduling for initialScroll", () => {
            mockState.initialScroll = { index: 50, viewOffset: 500 };

            doInitialAllocateContainers(mockCtx);

            expect(mockCtx.values.get("numContainers")).toBeGreaterThan(0);

            // RAF behavior depends on IsNewArchitecture
            // We verify that the function completes without errors
        });

        it("should properly initialize containers", () => {
            doInitialAllocateContainers(mockCtx);

            const numContainers = mockCtx.values.get("numContainers");
            expect(numContainers).toBeGreaterThan(0);

            // Verify all containers are properly initialized
            for (let i = 0; i < numContainers; i++) {
                expect(mockCtx.values.get(`containerPosition${i}`)).toBe(-10000000);
                expect(mockCtx.values.get(`containerColumn${i}`)).toBe(-1);
            }
        });
    });

    describe("boundary conditions", () => {
        it("should handle minimum viable configuration", () => {
            mockState.scrollLength = 1;
            mockState.props.estimatedItemSize = 1;
            mockState.props.drawDistance = 0;
            mockState.props.numColumns = 1;
            mockState.props.data = [{ id: 0 }];

            doInitialAllocateContainers(mockCtx);

            expect(mockCtx.values.get("numContainers")).toBeGreaterThan(0);
        });

        it("should handle maximum reasonable configuration", () => {
            mockState.scrollLength = 10000;
            mockState.props.estimatedItemSize = 1000;
            mockState.props.drawDistance = 1000;
            mockState.props.numColumns = 5;

            doInitialAllocateContainers(mockCtx);

            const numContainers = mockCtx.values.get("numContainers");
            expect(numContainers).toBeGreaterThan(0);
            expect(numContainers).toBeLessThan(1000); // Reasonable upper bound
        });

        it("should handle floating point calculations correctly", () => {
            mockState.scrollLength = 333;
            mockState.props.estimatedItemSize = 77;
            mockState.props.drawDistance = 33;

            doInitialAllocateContainers(mockCtx);

            const numContainers = mockCtx.values.get("numContainers");
            expect(Number.isInteger(numContainers)).toBe(true);
            expect(numContainers).toBeGreaterThan(0);
        });
    });
});

it("bounds initial allocation for an all-zero fixed-size sample", () => {
    const ctx = createMockContext(
        {},
        {
            props: {
                data: Array.from({ length: 1000 }, (_, index) => index),
                estimatedItemSize: 100,
                getFixedItemSize: () => 0,
            },
            scrollLength: 500,
        },
    );
    let writes = 0;
    const set = ctx.values.set.bind(ctx.values);
    const spy = spyOn(ctx.values, "set").mockImplementation((key, value) => {
        if (++writes > 100) throw new Error("unbounded allocation");
        return set(key, value);
    });
    try {
        expect(doInitialAllocateContainers(ctx)).toBe(true);
        expect(ctx.values.get("numContainers")).toBe(6);
    } finally {
        spy.mockRestore();
        ctx.state.scheduledWork.dispose();
    }
});
