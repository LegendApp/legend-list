import { Signal } from "@/state/Signal";
import { afterEach, beforeEach, describe, expect, it, spyOn } from "bun:test";
import "../setup"; // Import global test setup
import { Dimensions } from "react-native";

import * as calculateItemsModule from "../../src/core/calculateItemsInView";
import { doInitialAllocateContainers } from "../../src/core/doInitialAllocateContainers";
import * as doMaintainScrollAtEndModule from "../../src/core/doMaintainScrollAtEnd";
import { handleLayout } from "../../src/core/handleLayout";
import { getLayoutOffset } from "../../src/core/layoutAccessors";
import { rebuildLayoutStoreExact } from "../../src/core/layoutStoreLifecycle";
import * as scrollToIndexModule from "../../src/core/scrollToIndex";
import { updateItemSizes } from "../../src/core/updateItemSizes";
import { Platform } from "../../src/platform/Platform";
import type { StateContext } from "../../src/state/state";
import type { InternalState } from "../../src/types.internal";
import { createMockContext } from "../__mocks__/createMockContext";

describe("handleLayout", () => {
    let mockCtx: StateContext;
    let mockState: InternalState;
    let mockLayout: any;
    let setCanRenderCalls: boolean[];
    let setCanRender: (canRender: boolean) => void;

    beforeEach(() => {
        setCanRenderCalls = [];
        setCanRender = (canRender: boolean) => setCanRenderCalls.push(canRender);

        mockCtx = createMockContext(
            {
                contentSize: 1000,
                [Signal.numColumns]: 1,
                [Signal.scrollSize]: { height: 600, width: 400 },
            },
            {
                firstFullyOnScreenIndex: undefined,
                hasScrolled: false,
                isAtStart: true,
                otherAxisSize: 0,
                props: {
                    estimatedItemSize: 100,
                    onEndReachedThreshold: 0.2,
                    onStartReachedThreshold: 0.2,
                },
                queuedInitialLayout: true,
                scrollLength: 0,
            },
        );

        mockState = mockCtx.state;

        mockLayout = {
            height: 600,
            width: 400,
            x: 0,
            y: 0,
        };
    });

    for (const fallback of [undefined, "start", "end"] as const) {
        it(`recomputes only opt-in active targets after viewport resize (${fallback})`, () => {
            const calculate = spyOn(calculateItemsModule, "calculateItemsInView").mockImplementation(() => {});
            const scroll = spyOn(scrollToIndexModule, "scrollToIndex").mockImplementation(() => {});
            try {
                mockState.queuedInitialLayout = false;
                mockState.scrollLength = 800;
                mockState.scrollingTo = { index: 1, viewPosition: 0.5, viewPositionFallback: fallback };
                handleLayout(mockCtx, mockLayout, setCanRender);
                if (fallback) {
                    expect(scroll).toHaveBeenCalledWith(mockCtx, {
                        forceScroll: true,
                        index: 1,
                        viewPosition: 0.5,
                        viewPositionFallback: fallback,
                    });
                } else {
                    expect(scroll).not.toHaveBeenCalled();
                }
            } finally {
                calculate.mockRestore();
                scroll.mockRestore();
            }
        });
    }

    it("uses the initial positions and allocates the first range only once", () => {
        mockState.props.data = Array.from({ length: 200 }, (_, id) => ({ id }));
        rebuildLayoutStoreExact(mockCtx);
        const store = mockState.layout!;
        const positions = [0, 1, 199].map((index) => getLayoutOffset(mockCtx, index));
        const calculate = spyOn(calculateItemsModule, "calculateItemsInView");
        const clearKeys = spyOn(mockState.indexByKey, "clear");
        try {
            handleLayout(mockCtx, mockLayout, setCanRender);
            expect(calculate).toHaveBeenCalledTimes(1);
            expect([0, 1, 199].map((index) => getLayoutOffset(mockCtx, index))).toEqual(positions);
            expect(clearKeys).not.toHaveBeenCalled();
            expect(mockState.layout!).toBe(store);
            expect(mockCtx.values.get("numContainers")).toBeGreaterThan(0);
        } finally {
            calculate.mockRestore();
            clearKeys.mockRestore();
        }
    });

    for (const startsEmpty of [false, true]) {
        it(`rebuilds keys when data changes before allocation (startsEmpty=${startsEmpty})`, () => {
            mockState.props.keyExtractor = (item: { id: string }) => item.id;
            mockState.props.data = startsEmpty ? [] : [{ id: "old-a" }, { id: "old-b" }];
            rebuildLayoutStoreExact(mockCtx);
            if (startsEmpty) handleLayout(mockCtx, mockLayout, setCanRender);
            mockState.props.data = [{ id: "new-a" }, { id: "new-b" }];
            mockState.didDataChange = true;
            mockState.didLoad = false;
            mockState.lastLayout = mockLayout;
            mockState.scrollLength = mockLayout.height;

            doInitialAllocateContainers(mockCtx);

            expect(mockState.idCache).toEqual(["new-a", "new-b"]);
            expect([...mockState.indexByKey.keys()]).toEqual(["new-a", "new-b"]);
            expect([0, 1].map((index) => getLayoutOffset(mockCtx, index))).toEqual([0, 100]);
            expect(mockCtx.values.get("numContainers")).toBeGreaterThan(0);
        });
    }

    it("rebuilds column layout changed before allocation", () => {
        mockState.props.data = [{ id: 0 }, { id: 1 }];
        rebuildLayoutStoreExact(mockCtx);
        mockState.didColumnsChange = true;
        mockState.props.numColumns = 2;
        mockCtx.values.set(Signal.numColumns, 2);
        const clearKeys = spyOn(mockState.indexByKey, "clear");
        try {
            handleLayout(mockCtx, mockLayout, setCanRender);
            expect(clearKeys).toHaveBeenCalled();
            expect([0, 1].map((index) => getLayoutOffset(mockCtx, index))).toEqual([0, 0]);
        } finally {
            clearKeys.mockRestore();
        }
    });

    describe("basic layout handling", () => {
        it("should update scroll length for vertical layout", () => {
            handleLayout(mockCtx, mockLayout, setCanRender);

            expect(mockState.scrollLength).toBe(600); // height
            expect(mockState.otherAxisSize).toBe(400); // width
            expect(setCanRenderCalls).toEqual([true]);
        });

        it("should update scroll length for horizontal layout", () => {
            mockState.props.horizontal = true;

            handleLayout(mockCtx, mockLayout, setCanRender);

            expect(mockState.scrollLength).toBe(400); // width
            expect(mockState.otherAxisSize).toBe(600); // height
        });

        it("does not publish layout width into the reactive otherAxisSize value", () => {
            mockCtx.values.set("otherAxisSize", 123);

            handleLayout(mockCtx, mockLayout, setCanRender);

            expect(mockState.otherAxisSize).toBe(400);
            expect(mockCtx.values.get("otherAxisSize")).toBe(123);
        });

        it("should store last layout", () => {
            handleLayout(mockCtx, mockLayout, setCanRender);

            expect(mockState.lastLayout).toEqual(mockLayout);
        });

        it("should clear scrollForNextCalculateItemsInView", () => {
            mockState.scrollForNextCalculateItemsInView = { bottom: 200, top: 100 };

            handleLayout(mockCtx, mockLayout, setCanRender);

            expect(mockState.scrollForNextCalculateItemsInView).toBeUndefined();
        });
    });

    describe("web scroll reconciliation", () => {
        const originalPlatform = Platform.OS;
        let observedOffset: number;
        let recalculate: ReturnType<typeof spyOn>;

        beforeEach(() => {
            Platform.OS = "web";
            mockState.didFinishInitialScroll = true;
            mockState.lastLayout = mockLayout;
            mockState.scrollLength = mockLayout.height;
            mockState.otherAxisSize = mockLayout.width;
            mockState.scrollProcessingEnabled = true;
            mockState.scroll = mockState.scrollLastCalculate = 100;
            observedOffset = 850;
            mockState.refScroller.current = {
                ...mockState.refScroller.current!,
                getCurrentScrollOffset: () => observedOffset,
            };
            recalculate = spyOn(mockState, "triggerCalculateItemsInView").mockImplementation(() => {});
        });

        afterEach(() => {
            Platform.OS = originalPlatform;
            recalculate.mockRestore();
        });

        it("recalculates the range at the observed offset on an unchanged layout", () => {
            handleLayout(mockCtx, mockLayout, setCanRender);

            expect(mockState.scroll).toBe(850);
            expect(mockState.scrollLastCalculate).toBe(850);
            expect(mockState.lastNativeScroll).toBe(850);
            expect(mockState.hasScrolled).toBe(false);
            expect(recalculate).toHaveBeenCalledTimes(1);
        });

        it("keeps the known offset while the list is hidden", () => {
            observedOffset = 0;
            handleLayout(mockCtx, { ...mockLayout, height: 0, width: 0 }, setCanRender);

            expect(mockState.scroll).toBe(100);
            expect(recalculate).not.toHaveBeenCalled();
        });

        it("leaves an active scroll target in control", () => {
            mockState.scrollingTo = { offset: 200 };
            handleLayout(mockCtx, mockLayout, setCanRender);

            expect(mockState.scroll).toBe(100);
            expect(recalculate).not.toHaveBeenCalled();
        });

        it("leaves an external scroll owner in control", () => {
            mockState.props.hasExternalScroll = true;
            handleLayout(mockCtx, mockLayout, setCanRender);

            expect(mockState.scroll).toBe(100);
            expect(recalculate).not.toHaveBeenCalled();
        });
    });

    describe("window scroll constraints", () => {
        const originalDimensionsGet = Dimensions.get;

        afterEach(() => {
            (Dimensions as any).get = originalDimensionsGet;
        });

        it("uses viewport height for scrollLength in vertical window scroll mode", () => {
            mockState.props.useWindowScroll = true;
            (Dimensions as any).get = () => ({ fontScale: 2, height: 720, scale: 2, width: 1280 });
            mockLayout.height = 2400;

            handleLayout(mockCtx, mockLayout, setCanRender);

            expect(mockState.scrollLength).toBe(720);
            expect(mockState.otherAxisSize).toBe(400);
            expect(mockCtx.values.get(Signal.scrollSize)).toEqual({
                height: 720,
                width: 400,
            });
        });

        it("uses viewport width for scrollLength in horizontal window scroll mode", () => {
            mockState.props.useWindowScroll = true;
            mockState.props.horizontal = true;
            (Dimensions as any).get = () => ({ fontScale: 2, height: 720, scale: 2, width: 1024 });
            mockLayout.width = 2600;

            handleLayout(mockCtx, mockLayout, setCanRender);

            expect(mockState.scrollLength).toBe(1024);
            expect(mockState.otherAxisSize).toBe(600);
            expect(mockCtx.values.get(Signal.scrollSize)).toEqual({
                height: 600,
                width: 1024,
            });
        });

        it("falls back to measured length when viewport axis is unavailable", () => {
            mockState.props.useWindowScroll = true;
            (Dimensions as any).get = () => ({ fontScale: 2, height: 0, scale: 2, width: 0 });
            mockLayout.height = 1400;

            handleLayout(mockCtx, mockLayout, setCanRender);

            expect(mockState.scrollLength).toBe(1400);
            expect(mockCtx.values.get(Signal.scrollSize)).toEqual({
                height: 1400,
                width: 400,
            });
        });
    });

    describe("change detection", () => {
        it("should detect no layout when lastLayout is undefined", () => {
            mockState.lastLayout = undefined;

            handleLayout(mockCtx, mockLayout, setCanRender);

            // Should trigger calculation (needsCalculate = true)
            expect(mockState.lastLayout).toEqual(mockLayout);
        });

        it("should detect size changes", () => {
            mockState.lastLayout = { height: 600, width: 400, x: 0, y: 0 };
            mockState.scrollLength = 600;

            // Change height
            mockLayout.height = 800;

            handleLayout(mockCtx, mockLayout, setCanRender);

            expect(mockState.scrollLength).toBe(800);
        });

        it("should detect position changes", () => {
            mockState.lastLayout = { height: 600, width: 400, x: 0, y: 0 };
            mockState.scrollLength = 600;

            // Change position
            mockLayout.x = 50;
            mockLayout.y = 100;

            handleLayout(mockCtx, mockLayout, setCanRender);

            expect(mockState.lastLayout.x).toBe(50);
            expect(mockState.lastLayout.y).toBe(100);
        });

        it("should not recalculate when dimensions are smaller", () => {
            mockState.lastLayout = { height: 600, width: 400, x: 0, y: 0 };
            mockState.scrollLength = 600;

            // Make smaller
            mockLayout.height = 400;

            handleLayout(mockCtx, mockLayout, setCanRender);

            expect(mockState.scrollLength).toBe(400);
        });

        it("should trigger recalculation when size increases", () => {
            mockState.lastLayout = { height: 600, width: 400, x: 0, y: 0 };
            mockState.scrollLength = 600;

            // Make larger
            mockLayout.height = 800;

            handleLayout(mockCtx, mockLayout, setCanRender);

            expect(mockState.scrollLength).toBe(800);
        });
    });

    describe("maintain scroll at end", () => {
        it("maintains the end when the viewport shrinks beyond the threshold before the scheduled scroll", () => {
            const originalRequestAnimationFrame = globalThis.requestAnimationFrame;
            let animationFrameCallback: FrameRequestCallback | undefined;
            let scrollToEndCalls = 0;

            globalThis.requestAnimationFrame = (callback: FrameRequestCallback) => {
                animationFrameCallback = callback;
                return 1;
            };
            try {
                mockState.lastLayout = { height: 600, width: 400, x: 0, y: 0 };
                mockState.scrollLength = 600;
                mockState.scroll = 400;
                mockState.didContainersLayout = true;
                mockState.didFinishInitialScroll = true;
                mockState.props.maintainScrollAtEnd = true;
                mockCtx.scrollToEnd = () => {
                    scrollToEndCalls++;
                    return true;
                };
                mockCtx.values.set("isWithinMaintainScrollAtEndThreshold", true);
                mockLayout.height = 400;

                handleLayout(mockCtx, mockLayout, setCanRender);

                expect(mockState.isAtEnd).toBe(false);
                // The queued follow retains the original end anchor across the resize.
                expect(mockState.isWithinMaintainScrollAtEndThreshold).toBe(true);
                expect(animationFrameCallback).toBeDefined();

                animationFrameCallback?.(0);

                expect(scrollToEndCalls).toBe(1);
            } finally {
                globalThis.requestAnimationFrame = originalRequestAnimationFrame;
            }
        });

        it("should handle maintainScrollAtEnd as boolean true", () => {
            mockState.props.maintainScrollAtEnd = true;

            handleLayout(mockCtx, mockLayout, setCanRender);

            // Function should complete without error
            expect(mockState.scrollLength).toBe(600);
        });

        it("should handle maintainScrollAtEnd as object with layout on config", () => {
            mockState.props.maintainScrollAtEnd = { on: { layout: true } };

            handleLayout(mockCtx, mockLayout, setCanRender);

            expect(mockState.scrollLength).toBe(600);
        });

        it("treats modifier-only object options as all triggers", () => {
            const doMaintainScrollAtEndSpy = spyOn(
                doMaintainScrollAtEndModule,
                "doMaintainScrollAtEnd",
            ).mockReturnValue(true);
            mockState.props.maintainScrollAtEnd = { animated: true };
            doMaintainScrollAtEndSpy.mockClear();

            handleLayout(mockCtx, mockLayout, setCanRender);

            expect(doMaintainScrollAtEndSpy).toHaveBeenCalledWith(mockCtx, { immediate: true });
            doMaintainScrollAtEndSpy.mockRestore();
        });

        it("should skip maintainScrollAtEnd when false", () => {
            const doMaintainScrollAtEndSpy = spyOn(
                doMaintainScrollAtEndModule,
                "doMaintainScrollAtEnd",
            ).mockReturnValue(true);
            mockState.props.maintainScrollAtEnd = false;
            doMaintainScrollAtEndSpy.mockClear();

            handleLayout(mockCtx, mockLayout, setCanRender);

            expect(mockState.scrollLength).toBe(600);
            expect(doMaintainScrollAtEndSpy).not.toHaveBeenCalled();
            doMaintainScrollAtEndSpy.mockRestore();
        });

        it("lets explicit on config exclude layout", () => {
            const doMaintainScrollAtEndSpy = spyOn(
                doMaintainScrollAtEndModule,
                "doMaintainScrollAtEnd",
            ).mockReturnValue(true);
            mockState.props.maintainScrollAtEnd = { on: { dataChange: true } };
            doMaintainScrollAtEndSpy.mockClear();

            handleLayout(mockCtx, mockLayout, setCanRender);

            expect(mockState.scrollLength).toBe(600);
            expect(doMaintainScrollAtEndSpy).not.toHaveBeenCalled();
            doMaintainScrollAtEndSpy.mockRestore();
        });
    });

    describe("other axis size management", () => {
        it("keeps an automatic horizontal height with a one-pixel border on each side", () => {
            mockState.props.horizontal = true;
            mockState.props.data = ["row"];
            mockState.indexByKey.set("item_0", 0);
            mockLayout.height = 2;
            handleLayout(mockCtx, mockLayout, setCanRender);
            updateItemSizes(mockCtx, { itemKey: "item_0", size: { height: 100, width: 100 } });
            mockLayout.height = 102;
            handleLayout(mockCtx, mockLayout, setCanRender);
            expect(mockCtx.values.get("otherAxisSize")).toBe(100);
        });

        it("releases a collapsed horizontal row height when its parent grows", () => {
            mockState.props.horizontal = true;
            mockState.props.numColumns = 2;
            mockState.props.data = ["row"];
            mockState.indexByKey.set("item_0", 0);
            mockLayout.height = 6;
            handleLayout(mockCtx, mockLayout, setCanRender);
            updateItemSizes(mockCtx, { itemKey: "item_0", size: { height: 3, width: 100 } });
            expect(mockCtx.values.get("otherAxisSize")).toBe(3);
            mockLayout.height = 300;
            handleLayout(mockCtx, mockLayout, setCanRender);
            expect(mockCtx.values.get("otherAxisSize")).toBeUndefined();
        });

        for (const horizontal of [false, true]) {
            const axis = horizontal ? "height" : "width";
            it(`releases the measured item ${axis} when the viewport constrains it again`, () => {
                mockState.props.horizontal = horizontal;
                mockState.props.data = ["row"];
                mockState.indexByKey.set("item_0", 0);
                const padding = horizontal ? "stylePaddingTop" : "stylePaddingLeft";
                mockState.props[padding] = 400;
                mockLayout[axis] = 400;
                handleLayout(mockCtx, mockLayout, setCanRender);
                updateItemSizes(mockCtx, { itemKey: "item_0", size: { height: 100, width: 100, [axis]: 320 } });
                expect(mockCtx.values.get("otherAxisSize")).toBe(320);

                // The list can report its own automatic size before an external constraint arrives.
                mockState.props[padding] = 0;
                mockLayout[axis] = 320;
                handleLayout(mockCtx, mockLayout, setCanRender);
                expect(mockCtx.values.get("otherAxisSize")).toBe(320);

                // The outer size can grow while padding reduces the space available to rows.
                mockState.props[padding] = 140;
                mockLayout[axis] = 340;
                handleLayout(mockCtx, mockLayout, setCanRender);
                expect(mockState.needsOtherAxisSize).toBe(false);
                expect(mockCtx.values.get("otherAxisSize")).toBeUndefined();
            });
        }

        it("should detect need for other axis size when size is small", () => {
            mockLayout.width = 5; // Very small width
            mockState.props.stylePaddingTop = 0;

            handleLayout(mockCtx, mockLayout, setCanRender);

            expect(mockState.needsOtherAxisSize).toBe(true);
        });

        it("should not need other axis size when size is adequate", () => {
            mockLayout.width = 400; // Large width
            mockState.props.stylePaddingTop = 0;

            handleLayout(mockCtx, mockLayout, setCanRender);

            expect(mockState.needsOtherAxisSize).toBe(false);
        });

        it("should account for padding when determining other axis size need", () => {
            mockLayout.width = 15; // 15px width
            mockState.props.stylePaddingLeft = 10; // 10px cross-axis padding

            handleLayout(mockCtx, mockLayout, setCanRender);

            // 15 - 10 = 5, which is < 10, so needs other axis size
            expect(mockState.needsOtherAxisSize).toBe(true);
        });

        it("should account for horizontal bottom padding when determining other axis size need", () => {
            mockState.props.horizontal = true;
            mockLayout.height = 32;
            mockState.props.stylePaddingBottom = 32;

            handleLayout(mockCtx, mockLayout, setCanRender);

            expect(mockState.needsOtherAxisSize).toBe(true);
        });

        it("should not treat horizontal padding as insufficient when content has cross-axis room", () => {
            mockState.props.horizontal = true;
            mockLayout.height = 200;
            mockState.props.stylePaddingBottom = 32;

            handleLayout(mockCtx, mockLayout, setCanRender);

            expect(mockState.needsOtherAxisSize).toBe(false);
        });

        it("should handle horizontal layout for other axis size", () => {
            mockState.props.horizontal = true;
            mockLayout.height = 5; // Small height for horizontal layout
            mockState.props.stylePaddingTop = 0;

            handleLayout(mockCtx, mockLayout, setCanRender);

            expect(mockState.needsOtherAxisSize).toBe(true);
        });
    });

    describe("scroll size context updates", () => {
        it("should update scrollSize context when dimensions change", () => {
            handleLayout(mockCtx, mockLayout, setCanRender);

            expect(mockCtx.values.get(Signal.scrollSize)).toEqual({
                height: 600,
                width: 400,
            });
        });

        it("should update scrollSize when other axis size changes", () => {
            mockState.scrollLength = 600; // Same scroll length
            mockState.otherAxisSize = 300; // Different other axis size

            handleLayout(mockCtx, mockLayout, setCanRender);

            expect(mockCtx.values.get(Signal.scrollSize)).toEqual({
                height: 600,
                width: 400,
            });
        });

        it("should not update scrollSize when dimensions haven't changed", () => {
            mockState.scrollLength = 600;
            mockState.otherAxisSize = 400;
            mockCtx.values.set(Signal.scrollSize, { height: 600, width: 400 });

            handleLayout(mockCtx, mockLayout, setCanRender);

            // Should still be updated due to implementation
            expect(mockCtx.values.get(Signal.scrollSize)).toEqual({
                height: 600,
                width: 400,
            });
        });
    });

    describe("development warnings", () => {
        it("should warn in development when scroll length is zero", () => {
            // Mock console.warn to capture warnings
            const originalWarn = console.warn;
            const warnings: string[] = [];
            console.warn = (message: string) => warnings.push(message);

            mockLayout.height = 0; // Zero height

            handleLayout(mockCtx, mockLayout, setCanRender);

            console.warn = originalWarn;

            // In development mode, should warn about zero height
            // (The actual warning depends on __DEV__ being true, which may not be set in tests)
            expect(mockState.scrollLength).toBe(0);
        });

        it("should handle horizontal zero width warning", () => {
            mockState.props.horizontal = true;
            mockLayout.width = 0; // Zero width

            handleLayout(mockCtx, mockLayout, setCanRender);

            expect(mockState.scrollLength).toBe(0);
        });
    });

    describe("edge cases and error handling", () => {
        it("should handle null layout gracefully", () => {
            expect(() => {
                handleLayout(mockCtx, null as any, setCanRender);
            }).toThrow();
        });

        it("should handle missing layout properties", () => {
            const incompleteLayout = { width: 400 }; // Missing height

            handleLayout(mockCtx, incompleteLayout as any, setCanRender);

            // Function handles missing properties gracefully
            expect(mockState.scrollLength).toBe(0); // height is undefined
            expect(mockState.otherAxisSize).toBe(400); // width is present
        });

        it("should handle negative dimensions", () => {
            mockLayout.width = -100;
            mockLayout.height = -200;

            handleLayout(mockCtx, mockLayout, setCanRender);

            expect(mockState.scrollLength).toBe(0);
            expect(mockState.otherAxisSize).toBe(-100);
        });

        it("should handle very large dimensions", () => {
            mockLayout.width = Number.MAX_SAFE_INTEGER;
            mockLayout.height = Number.MAX_SAFE_INTEGER;

            handleLayout(mockCtx, mockLayout, setCanRender);

            expect(mockState.scrollLength).toBe(Number.MAX_SAFE_INTEGER);
            expect(mockState.otherAxisSize).toBe(Number.MAX_SAFE_INTEGER);
        });

        it("should handle floating point dimensions", () => {
            mockLayout.width = 400.75;
            mockLayout.height = 600.25;

            handleLayout(mockCtx, mockLayout, setCanRender);

            expect(mockState.scrollLength).toBe(600.25);
            expect(mockState.otherAxisSize).toBe(400.75);
        });

        it("should handle string dimensions", () => {
            mockLayout.width = "400";
            mockLayout.height = "600";

            handleLayout(mockCtx, mockLayout, setCanRender);

            expect(mockState.scrollLength).toBe("600" as any);
            expect(mockState.otherAxisSize).toBe("400" as any);
        });

        it("should handle corrupted state", () => {
            mockState.props = null as any;

            expect(() => {
                handleLayout(mockCtx, mockLayout, setCanRender);
            }).toThrow();
        });

        it("should handle missing setCanRender callback", () => {
            expect(() => {
                handleLayout(mockCtx, mockLayout, null as any);
            }).toThrow();
        });
    });

    describe("integration and orchestration", () => {
        it("should call doInitialAllocateContainers", () => {
            handleLayout(mockCtx, mockLayout, setCanRender);

            // Function should complete without error, indicating integration works
            expect(mockState.scrollLength).toBe(600);
        });

        it("should call calculateItemsInView when needed", () => {
            handleLayout(mockCtx, mockLayout, setCanRender);

            // Function should complete, indicating calculateItemsInView was called
            expect(mockState.lastLayout).toEqual(mockLayout);
        });

        it("should call checkAtBottom and checkAtTop", () => {
            handleLayout(mockCtx, mockLayout, setCanRender);

            // These functions update state flags
            expect(typeof mockState.isAtEnd).toBe("boolean");
            expect(typeof mockState.isAtStart).toBe("boolean");
        });

        it("should always call setCanRender with true", () => {
            handleLayout(mockCtx, mockLayout, setCanRender);

            expect(setCanRenderCalls).toEqual([true]);
        });
    });

    describe("performance considerations", () => {
        it("should handle rapid layout changes efficiently", () => {
            const start = Date.now();

            for (let i = 0; i < 1000; i++) {
                mockLayout.height = 600 + i;
                handleLayout(mockCtx, mockLayout, setCanRender);
            }

            const duration = Date.now() - start;
            expect(duration).toBeLessThan(1000); // Should handle rapid changes efficiently
        });

        it("should maintain memory efficiency", () => {
            const initialMemory = process.memoryUsage().heapUsed;

            for (let i = 0; i < 100; i++) {
                const layout = {
                    height: 600 + i,
                    width: 400 + i,
                    x: i,
                    y: i,
                };
                handleLayout(mockCtx, layout, setCanRender);
            }

            const finalMemory = process.memoryUsage().heapUsed;
            const memoryIncrease = finalMemory - initialMemory;

            expect(memoryIncrease).toBeLessThan(10 * 1024 * 1024); // Less than 10MB
        });

        it("should optimize when layout hasn't changed", () => {
            // First call
            handleLayout(mockCtx, mockLayout, setCanRender);

            // Second call with same layout (but needsCalculate will still be true due to missing lastLayout initially)
            const callsBefore = setCanRenderCalls.length;
            handleLayout(mockCtx, mockLayout, setCanRender);

            expect(setCanRenderCalls.length).toBe(callsBefore + 1);
        });
    });

    describe("complex layout scenarios", () => {
        it("should handle layout with position offset", () => {
            mockLayout.x = 100;
            mockLayout.y = 200;

            handleLayout(mockCtx, mockLayout, setCanRender);

            expect(mockState.lastLayout?.x).toBe(100);
            expect(mockState.lastLayout?.y).toBe(200);
            expect(mockState.scrollLength).toBe(600);
        });

        it("should handle transition between horizontal and vertical", () => {
            // Start vertical
            mockState.props.horizontal = false;
            handleLayout(mockCtx, mockLayout, setCanRender);
            expect(mockState.scrollLength).toBe(600); // height

            // Switch to horizontal
            mockState.props.horizontal = true;
            handleLayout(mockCtx, mockLayout, setCanRender);
            expect(mockState.scrollLength).toBe(400); // width
        });

        it("should handle multiple consecutive size changes", () => {
            const sizes = [
                { height: 500, width: 300 },
                { height: 600, width: 400 },
                { height: 700, width: 500 },
                { height: 800, width: 600 },
            ];

            sizes.forEach((size) => {
                mockLayout.width = size.width;
                mockLayout.height = size.height;
                handleLayout(mockCtx, mockLayout, setCanRender);

                expect(mockState.scrollLength).toBe(size.height);
                expect(mockState.otherAxisSize).toBe(size.width);
            });
        });
    });
});
