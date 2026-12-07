import { afterEach, beforeEach, describe, expect, it, mock, spyOn } from "bun:test";
import "../setup"; // Import global test setup

import { calculateItemsInView } from "@/core/calculateItemsInView";
import * as doScrollToModule from "@/core/doScrollTo";
import { resolveInitialScrollOffset } from "@/core/initialScroll";
import { syncLayoutStoreState, syncLayoutStoreStructure } from "@/core/layoutStoreLifecycle";
import { Platform } from "@/platform/Platform";
import { scrollToIndex } from "../../src/core/scrollToIndex";
import { getContentSize } from "../../src/state/getContentSize";
import type { StateContext } from "../../src/state/state";
import type { InternalState } from "../../src/types.internal";
import { createMockContext } from "../__mocks__/createMockContext";
import { getLayoutValue, setLayoutValue } from "../helpers/layoutStore";

describe("scrollToIndex", () => {
    let mockCtx: StateContext;
    let mockState: InternalState;
    let mockScrollCalls: any[] = [];
    let doScrollToSpy: ReturnType<typeof spyOn>;
    const getScrollingTo = () => mockCtx.state.scrollingTo;

    beforeEach(() => {
        mockScrollCalls = [];
        doScrollToSpy = spyOn(doScrollToModule, "doScrollTo").mockImplementation((ctx, params) => {
            ctx.state.refScroller.current?.scrollTo?.({
                animated: !!params.animated,
                x: params.horizontal ? params.offset : 0,
                y: params.horizontal ? 0 : params.offset,
            });

            if (!params.animated) {
                ctx.state.scroll = params.offset;
            }
        });

        mockCtx = createMockContext(
            {
                headerSize: 0,
                stylePaddingTop: 0,
            },
            {
                props: {
                    data: Array.from({ length: 10 }, (_, i) => ({ id: i })),
                    estimatedItemSize: 100,
                },
                refScroller: {
                    current: {
                        scrollTo: (params: any) => mockScrollCalls.push(params),
                    } as any,
                },
                scrollLength: 1000, // Required by calculateOffsetWithOffsetPosition
                totalSize: 2000,
            },
        );
        mockState = mockCtx.state;

        // Setup default positions for items
        for (let i = 0; i < 10; i++) {
            const itemId = `item_${i}`;
            mockState.idCache[i] = itemId;
            setLayoutValue(mockState, "positions", itemId, i * 100); // Each item is 100px tall
        }
    });

    afterEach(() => {
        doScrollToSpy.mockRestore();
    });

    describe("index boundary handling", () => {
        it("should clamp index to valid range when index is too high", () => {
            scrollToIndex(mockCtx, { index: 15 }); // Beyond data length

            expect(mockScrollCalls.length).toBe(1);
            // Should scroll to last item (index 9)
            expect(getScrollingTo()?.index).toBe(9);
        });

        it("should clamp index to valid range when index is negative", () => {
            scrollToIndex(mockCtx, { index: -5 });

            expect(mockScrollCalls.length).toBe(1);
            // Should scroll to first item (index 0)
            expect(getScrollingTo()?.index).toBe(0);
        });

        it("should handle index 0 correctly", () => {
            scrollToIndex(mockCtx, { index: 0 });

            expect(mockScrollCalls.length).toBe(1);
            expect(getScrollingTo()?.index).toBe(0);
            expect(mockScrollCalls[0].y).toBe(0); // Should be at top
        });

        it("should handle last valid index correctly", () => {
            scrollToIndex(mockCtx, { index: 9 }); // Last item

            expect(mockScrollCalls.length).toBe(1);
            expect(getScrollingTo()?.index).toBe(9);
        });

        it("should handle empty data array", () => {
            mockState.props.data = [];

            scrollToIndex(mockCtx, { index: 0 });

            expect(mockScrollCalls.length).toBe(1);
            expect(getScrollingTo()?.index).toBe(-1); // Clamped to -1 for empty array
        });
    });

    describe("offset calculations", () => {
        it("should calculate basic offset without viewOffset", () => {
            scrollToIndex(mockCtx, { index: 3 });

            expect(mockScrollCalls.length).toBe(1);
            expect(mockScrollCalls[0].y).toBe(300); // Item 3 at position 300
            expect(mockScrollCalls[0].x).toBe(0); // Vertical scrolling
        });

        it("should apply viewOffset to the calculated position", () => {
            scrollToIndex(mockCtx, { index: 3, viewOffset: 50 });

            expect(mockScrollCalls.length).toBe(1);
            // position - viewOffset = 300 - 50 = 250
            expect(mockScrollCalls[0].y).toBe(250);
        });

        it("should handle negative viewOffset", () => {
            scrollToIndex(mockCtx, { index: 3, viewOffset: -50 });

            expect(mockScrollCalls.length).toBe(1);
            // position - viewOffset = 300 - (-50) = 350
            expect(mockScrollCalls[0].y).toBe(350);
        });

        it("should include padding and header in offset calculation", () => {
            mockCtx.values.set("stylePaddingTop", 20);
            mockCtx.values.set("headerSize", 30);

            scrollToIndex(mockCtx, { index: 3 });

            expect(mockScrollCalls.length).toBe(1);
            expect(mockScrollCalls[0].y).toBe(350); // 300 + 20 + 30
        });

        it("should use estimated layout when explicit position data is missing", () => {
            setLayoutValue(mockState, "positions", 3, undefined);

            scrollToIndex(mockCtx, { index: 3 });

            expect(mockScrollCalls.length).toBe(1);
            expect(mockScrollCalls[0].y).toBe(300);
        });

        const createMixedFixedSizeContext = (fixedSizeIndexes: number[]) =>
            createMockContext(
                { headerSize: 108, stylePaddingTop: 48 },
                {
                    props: {
                        data: Array.from({ length: 500 }, (_, index) => ({
                            id: String(index),
                            type: index % 3 === 0 ? "separator" : "item",
                        })),
                        drawDistance: 1000,
                        estimatedItemSize: 200,
                        getFixedItemSize: (item, index) => {
                            fixedSizeIndexes.push(index);
                            return item.type === "separator" ? 52 : 400;
                        },
                        keyExtractor: (item) => item.id,
                        recycleItems: true,
                    },
                    refScroller: mockState.refScroller,
                    scrollLength: 600,
                },
            );

        it("lands exactly on the mixed fixed-size Initial Scroll Index fixture", () => {
            const fixedSizeIndexes: number[] = [];
            const ctx = createMixedFixedSizeContext(fixedSizeIndexes);
            syncLayoutStoreStructure(ctx);
            scrollToIndex(ctx, { animated: false, index: 50, viewPosition: 0 });
            expect(mockScrollCalls.at(-1).y).toBe(14_240);
            expect(ctx.state.layoutStoreRuntime!.store.getOffset(50)).toBe(14_084);
            expect(Math.max(...fixedSizeIndexes)).toBeLessThan(60);
            expect(ctx.state.idCache[0]).toBeUndefined();
            ctx.state.scheduledWork.dispose();
        });

        it("resolves an initial index from its window without walking the prefix", () => {
            const fixedSizeIndexes: number[] = [];
            const ctx = createMixedFixedSizeContext(fixedSizeIndexes);
            const store = syncLayoutStoreStructure(ctx)!;
            const target = { index: 50, kind: "index" as const, viewPosition: 0 };
            const offset = resolveInitialScrollOffset(ctx, target);
            // The target is at the viewport start after the header and padding.
            expect(offset).toBe(store.getOffset(50) + 156);
            // Only the leading-row estimate sample and the target's window ask for sizes.
            expect(fixedSizeIndexes.filter((index) => index >= 20 && index < 45)).toEqual([]);
            expect(Math.max(...fixedSizeIndexes)).toBeLessThan(60);
            expect(resolveInitialScrollOffset(ctx, target)).toBe(offset);
            expect(ctx.state.idCache[0]).toBeUndefined();
            ctx.state.scheduledWork.dispose();
        });

        const startUp = (
            count: number,
            estimatedItemSize: number,
            size: (index: number) => number | undefined,
            target: { index: number; kind: "end" | "index"; viewOffset?: number },
            snapToIndices?: number[],
        ) => {
            let calls = 0;
            const ctx = createMockContext(
                {},
                {
                    props: {
                        data: Array.from({ length: count }, (_, index) => index),
                        drawDistance: 0,
                        estimatedItemSize,
                        getFixedItemSize: (index: number) => {
                            calls++;
                            return size(index);
                        },
                        snapToIndices,
                    },
                    scrollLength: 500,
                },
            );
            const store = syncLayoutStoreStructure(ctx)!;
            syncLayoutStoreState(ctx);
            let reads = 0;
            const getOffset = store.getOffset.bind(store);
            store.getOffset = (index) => {
                reads++;
                return getOffset(index);
            };
            const offset = resolveInitialScrollOffset(ctx, target);
            ctx.state.scheduledWork.dispose();
            return { calls, offset, reads };
        };

        it.each([500_000, -500_000])(
            "resolves an index shifted by %d at its destination, not across the gap",
            (shift) => {
                const result = startUp(20_000, 100, () => 100, { index: 10_000, kind: "index", viewOffset: shift });
                expect(result.offset).toBe(1_000_000 - shift);
                expect(result.calls).toBeLessThan(60);
            },
        );

        // Rows that add no size cannot fill the window, so these walk as far as the prefix walk on
        // 19a4aafc, one callback per row. Rows the leading sample already asked, including the target
        // of a short list, are not asked again.
        it.each(
            [1, 10, 20, 20_000].flatMap((count) => [
                ["undefined", count, () => undefined] as const,
                ["zero", count, () => 0] as const,
            ]),
        )(
            "walks an end start whose rows add no size no further than the prefix (%s, %i rows, estimate 0)",
            (_name, count, size) => {
                const result = startUp(count, 0, size, { index: count - 1, kind: "end" });
                expect(result.offset).toBe(0);
                expect(result.calls).toBeLessThanOrEqual(count);
            },
        );

        it.each([2000, 20_000])("walks a zero-size suffix to the rows that fill the end (%i rows)", (count) => {
            const result = startUp(count, 100, (index) => (index < 20 ? 100 : 0), { index: count - 1, kind: "end" });
            expect(result.offset).toBe(1500);
            // The prefix walk on 19a4aafc makes one callback per row.
            expect(result.calls).toBeLessThanOrEqual(count);
        });

        it("publishes snap offsets once per pass while resolving the end window", () => {
            const count = 2000;
            const result = startUp(
                count,
                100,
                (index) => (index === 0 ? undefined : 50),
                {
                    index: count - 1,
                    kind: "end",
                },
                Array.from({ length: count }, (_, index) => index),
            );
            expect(result.reads).toBeLessThan(3 * count);
        });

        it.each([0, 0.1])("resolves an end start from its window with estimate %s", (estimatedItemSize) => {
            let calls = 0;
            const ctx = createMockContext(
                {},
                {
                    props: {
                        data: Array.from({ length: 2000 }, (_, index) => index),
                        drawDistance: 50,
                        estimatedItemSize,
                        getFixedItemSize: (index: number) => {
                            calls++;
                            return index === 0 ? undefined : 100;
                        },
                    },
                    scrollLength: 500,
                },
            );
            const store = syncLayoutStoreStructure(ctx)!;
            syncLayoutStoreState(ctx);
            // A collapsed estimate must not pull every row into the window.
            const offset = resolveInitialScrollOffset(ctx, { index: 1999, kind: "end" });
            expect(calls).toBeLessThan(40);
            expect(store.getTotalSize() - offset).toBe(500);
            ctx.state.scheduledWork.dispose();
        });

        it("aligns a shifted initial index by the size of a target outside its window", () => {
            const ctx = createMockContext(
                {},
                {
                    props: {
                        data: Array.from({ length: 300 }, (_, index) => index),
                        drawDistance: 0,
                        estimatedItemSize: 100,
                        getFixedItemSize: (index: number) => (index === 150 ? 300 : 100),
                    },
                    scrollLength: 500,
                },
            );
            const store = syncLayoutStoreStructure(ctx)!;
            syncLayoutStoreState(ctx);
            const offset = resolveInitialScrollOffset(ctx, {
                index: 150,
                kind: "index",
                viewOffset: 1000,
                viewPosition: 0.5,
            });
            expect(store.getSize(150)).toBe(300);
            expect(offset).toBe(store.getOffset(150) - 1000 - (500 - 300) / 2);
            ctx.state.scheduledWork.dispose();
        });

        it("resolves only the required prefix and destination viewport in a million-item list", () => {
            const fixedSizeIndexes: number[] = [];
            const ctx = createMockContext(
                {},
                {
                    props: {
                        data: Array.from({ length: 1_000_000 }, (_, index) => index),
                        estimatedItemSize: 100,
                        getFixedItemSize: (_item, index) => {
                            fixedSizeIndexes.push(index);
                            return 10;
                        },
                    },
                    refScroller: mockState.refScroller,
                    scrollLength: 1000,
                },
            );
            syncLayoutStoreStructure(ctx);

            scrollToIndex(ctx, { animated: false, index: 900_000, viewPosition: 0 });

            expect(ctx.state.scrollingTo?.offset).toBe(9_000_000);
            expect(fixedSizeIndexes).toContain(0);
            expect(fixedSizeIndexes.every((index) => index < 900_200)).toBe(true);
            expect(fixedSizeIndexes.length).toBeLessThan(900_200);
            expect(ctx.state.layoutStoreRuntime?.store.getMeasuredCount()).toBeLessThan(900_200);
            expect(ctx.state.idCache[899_999]).toBeUndefined();
            expect(Object.keys(ctx.state.idCache)).toHaveLength(1);
            ctx.state.scheduledWork.dispose();
        });

        for (const loaded of [false, true]) {
            it(`keeps million-row source navigation sparse (loaded target: ${loaded})`, () => {
                const getItem = mock((index: number) => (loaded && index === 900_000 ? { index } : undefined));
                const getFixedItemSize = mock((item: { index: number }) => {
                    expect(item.index).toBe(900_000);
                    return 40;
                });
                const getItemType = mock((item: { index: number }) => {
                    expect(item.index).toBe(900_000);
                    return "row";
                });
                const ctx = createMockContext(
                    {},
                    {
                        props: {
                            data: [],
                            dataSource: {
                                getItem,
                                getKey: (index) => String(index),
                                getLength: () => 1_000_000,
                                getRevision: () => 0,
                                subscribe: () => () => {},
                            },
                            estimatedItemSize: 100,
                            getFixedItemSize,
                            getItemType,
                        },
                        refScroller: mockState.refScroller,
                        scrollLength: 1000,
                    },
                );
                syncLayoutStoreStructure(ctx);
                syncLayoutStoreState(ctx);
                const target = { index: 900_000, kind: "index" as const };
                expect(resolveInitialScrollOffset(ctx, target)).toBe(90_000_000);
                scrollToIndex(ctx, { ...target, animated: false });
                expect(mockScrollCalls.at(-1).y).toBe(90_000_000);
                expect(getItem.mock.calls.length).toBeLessThan(30);
                expect(getFixedItemSize.mock.calls.length).toBeLessThanOrEqual(2);
                expect(getItemType.mock.calls.length).toBe(getFixedItemSize.mock.calls.length);
                if (!loaded) expect(getFixedItemSize).not.toHaveBeenCalled();
                expect(ctx.state.layoutStoreRuntime!.store.getMeasuredCount()).toBe(loaded ? 1 : 0);
                expect(Object.keys(ctx.state.idCache)).toHaveLength(1);
                ctx.state.scheduledWork.dispose();
            });
        }

        it.each([
            { animated: false, sticky: false, viewPosition: 0 },
            { animated: false, sticky: true, viewPosition: 0 },
            { animated: true, sticky: true, viewPosition: 0.5 },
            { animated: false, drawDistance: 0, sticky: true, viewPosition: 0.5 },
        ])(
            "dispatches the prepared sparse target (animated $animated, sticky $sticky, position $viewPosition)",
            ({ animated, drawDistance = 300, sticky, viewPosition }) => {
                const index = 900_000;
                const length = 1_000_000;
                const scrollLength = 600;
                const startScroll = (length - 10) * 100;
                const fixedIndex = index - 1;
                const newlyExposedFixedIndex = viewPosition === 0.5 ? index - 4 : undefined;
                const stickyIndex = index - 30;
                const getItem = mock((rowIndex: number) => ({ rowIndex }));
                const stickyIndices = sticky ? [stickyIndex] : [];
                const ctx = createMockContext(
                    { numColumns: 1, numContainers: 24, readyToRender: true },
                    {
                        didContainersLayout: true,
                        didFinishInitialScroll: true,
                        props: {
                            data: [],
                            dataSource: {
                                getItem,
                                getKey: (rowIndex) => String(rowIndex),
                                getLength: () => length,
                                getRevision: () => 0,
                                subscribe: () => () => {},
                            },
                            drawDistance,
                            estimatedItemSize: 100,
                            getFixedItemSize: ({ rowIndex }) =>
                                rowIndex === fixedIndex ||
                                rowIndex === newlyExposedFixedIndex ||
                                (sticky && rowIndex === stickyIndex)
                                    ? 40
                                    : undefined,
                            stickyHeaderIndicesArr: stickyIndices,
                            stickyHeaderIndicesSet: new Set(stickyIndices),
                        },
                        refScroller: mockState.refScroller,
                        scroll: startScroll,
                        scrollLength,
                        scrollPending: startScroll,
                    },
                );
                const store = syncLayoutStoreStructure(ctx)!;
                syncLayoutStoreState(ctx);
                ctx.state.triggerCalculateItemsInView = (params) => calculateItemsInView(ctx, params);

                scrollToIndex(ctx, { animated, index, viewPosition });

                // Range preparation can visit both the origin and the target viewport.
                expect(getItem.mock.calls.length).toBeLessThan(160);
                expect(getItem.mock.calls.every(([rowIndex]) => rowIndex >= index - 60)).toBe(true);

                const expectedTop = index * 100 - (sticky ? 120 : 60) - (newlyExposedFixedIndex === undefined ? 0 : 60);
                const expectedOffset = expectedTop - viewPosition * (scrollLength - 100);
                expect(mockScrollCalls).toHaveLength(1);
                expect(mockScrollCalls[0].y).toBe(expectedOffset);
                expect(store.getOffset(index)).toBe(expectedTop);
                expect(ctx.state.scrollingTo?.targetOffset).toBe(expectedOffset);
                expect(ctx.state.scroll).toBe(animated ? startScroll : expectedOffset);
                expect(ctx.state.scrollPending).toBe(animated ? startScroll : expectedOffset);
                const range = store.findIndexRangeAtOffsets(expectedOffset, expectedOffset + scrollLength - 1)!;
                for (let rowIndex = range.start; rowIndex <= range.end; rowIndex++) {
                    expect(ctx.state.containerItemKeys.has(String(rowIndex))).toBe(true);
                }
                ctx.state.scheduledWork.dispose();
            },
        );

        for (const numColumns of [1, 2]) {
            it(`resolves an initial index without callbacks for its prefix (${numColumns} columns)`, () => {
                const getFixedItemSize = mock((_item, index) => (index === 8999 ? undefined : 140));
                const ctx = createMockContext(
                    {},
                    {
                        props: {
                            data: Array.from({ length: 10_000 }, (_, index) => index),
                            estimatedItemSize: 100,
                            getFixedItemSize,
                            numColumns,
                        },
                        scrollLength: 600,
                    },
                );
                const store = syncLayoutStoreStructure(ctx)!;
                const target = { index: 9000, kind: "index" as const };
                const offset = resolveInitialScrollOffset(ctx, target);
                expect(offset).toBe(store.getOffset(9000));
                // Startup work follows the target's window: a leading-row sample plus the rows around 9000.
                const calls = getFixedItemSize.mock.calls.map(([, index]) => index as number);
                expect(calls.filter((index) => index >= 20 && index < 8990)).toEqual([]);
                expect(calls.length).toBeLessThan(80);
                for (let pass = 0; pass < 10; pass++) {
                    expect(resolveInitialScrollOffset(ctx, target)).toBe(offset);
                }
                expect(Object.keys(ctx.state.idCache)).toHaveLength(0);
                ctx.state.scheduledWork.dispose();
            });
        }
    });

    describe("bounds handling", () => {
        it("should extend max offset for negative viewOffset", () => {
            mockState.scrollLength = 100;
            mockCtx.values.set("totalSize", 1000);
            const desiredOffset = (getLayoutValue(mockState, "positions", 9) ?? 0) - -150;

            scrollToIndex(mockCtx, { index: 9, viewOffset: -150, viewPosition: 0 });

            expect(mockScrollCalls.length).toBe(1);
            const contentSize = getContentSize(mockCtx);
            const baseMaxOffset = Math.max(0, contentSize - mockState.scrollLength);
            const extendedMaxOffset = baseMaxOffset + 150;
            expect(mockScrollCalls[0].y).toBe(desiredOffset);
            expect(mockScrollCalls[0].y).toBeGreaterThan(baseMaxOffset);
            expect(mockScrollCalls[0].y).toBeLessThanOrEqual(extendedMaxOffset);
        });
    });

    describe("viewPosition handling", () => {
        it("should default viewPosition to 1 for last item when not specified", () => {
            scrollToIndex(mockCtx, { index: 9 }); // Last item

            expect(getScrollingTo()?.viewPosition).toBe(1);
        });

        it("should use provided viewPosition for last item", () => {
            scrollToIndex(mockCtx, { index: 9, viewPosition: 0.5 });

            expect(getScrollingTo()?.viewPosition).toBe(0.5);
        });

        it("should default viewPosition to 0 for non-last items", () => {
            scrollToIndex(mockCtx, { index: 3 });

            expect(getScrollingTo()?.viewPosition).toBe(0);
        });

        it("should use provided viewPosition for non-last items", () => {
            scrollToIndex(mockCtx, { index: 3, viewPosition: 0.7 });

            expect(getScrollingTo()?.viewPosition).toBe(0.7);
        });
    });

    describe("animation handling", () => {
        it("should use animated=true by default", () => {
            scrollToIndex(mockCtx, { index: 3 });

            expect(mockScrollCalls[0].animated).toBe(true);
        });

        it("should respect animated=false", () => {
            scrollToIndex(mockCtx, { animated: false, index: 3 });

            expect(mockScrollCalls[0].animated).toBe(false);
        });

        it("should respect animated=true explicitly", () => {
            scrollToIndex(mockCtx, { animated: true, index: 3 });

            expect(mockScrollCalls[0].animated).toBe(true);
        });
    });

    describe("horizontal scrolling", () => {
        beforeEach(() => {
            mockState.props.horizontal = true;
        });

        it("should scroll horizontally when horizontal=true", () => {
            scrollToIndex(mockCtx, { index: 3 });

            expect(mockScrollCalls[0].x).toBe(300); // Horizontal position
            expect(mockScrollCalls[0].y).toBe(0); // No vertical scroll
        });

        it("should apply viewOffset horizontally", () => {
            scrollToIndex(mockCtx, { index: 3, viewOffset: 50 });

            expect(mockScrollCalls[0].x).toBe(250); // position - viewOffset = 300 - 50 = 250
            expect(mockScrollCalls[0].y).toBe(0);
        });

        it("uses logical start padding for horizontal alignment", () => {
            mockState.props.stylePaddingLeft = 12;
            mockState.props.stylePaddingRight = 20;
            mockState.scrollLength = 200;

            scrollToIndex(mockCtx, { index: 3, viewPosition: 1 });

            expect(mockScrollCalls[0].x).toBe(212);
            expect(mockScrollCalls[0].y).toBe(0);

            mockScrollCalls = [];
            mockState.props.rtl = true;
            mockState.props.stylePaddingRight = 20;

            scrollToIndex(mockCtx, { index: 3, viewPosition: 1 });

            expect(mockScrollCalls[0].x).toBe(220);
            expect(mockScrollCalls[0].y).toBe(0);
        });

        it("excludes the following gap from item alignment", () => {
            mockState.scrollLength = 200;
            mockState.sizesKnown.set("item_3", 108);
            mockCtx.scrollAxisGap = 8;

            scrollToIndex(mockCtx, { index: 3, viewPosition: 1 });

            expect(mockScrollCalls[0].x).toBe(200);
            expect(mockScrollCalls[0].y).toBe(0);
        });
    });

    describe("state management", () => {
        it("should clear scrollForNextCalculateItemsInView", () => {
            mockState.scrollForNextCalculateItemsInView = { bottom: 200, top: 100 };

            scrollToIndex(mockCtx, { index: 3 });

            expect(mockState.scrollForNextCalculateItemsInView).toBeUndefined();
        });

        it("should set scrollingTo state", () => {
            scrollToIndex(mockCtx, { animated: false, index: 3, viewOffset: 50 });

            expect(getScrollingTo()).toMatchObject({
                animated: false,
                index: 3,
                itemSize: 100,
                offset: 300,
                viewOffset: 50,
                viewPosition: 0,
            });
        });

        it("should clear scroll history", () => {
            mockState.scrollHistory = [
                { scroll: 100, time: Date.now() },
                { scroll: 200, time: Date.now() },
            ];

            scrollToIndex(mockCtx, { index: 3 });

            expect(mockState.scrollHistory.length).toBe(0);
        });

        it("should set scrollPending", () => {
            scrollToIndex(mockCtx, { index: 3 });

            expect(typeof mockState.scrollPending).toBe("number");
            expect(mockState.scrollPending).toBeGreaterThanOrEqual(0);
        });

        it("arms the Android initial-scroll watchdog even for forced initial scrolls", () => {
            const previousPlatform = Platform.OS;
            Platform.OS = "android";

            try {
                mockState.hasScrolled = true;
                mockState.initialScroll = { index: 3, kind: "index" };
                scrollToIndex(mockCtx, {
                    animated: false,
                    forceScroll: true,
                    index: 3,
                    isInitialScroll: true,
                });

                expect(mockState.hasScrolled).toBe(false);
                expect(mockState.initialScroll?.completion?.watchdog).toEqual({
                    targetOffset: 300,
                });
            } finally {
                Platform.OS = previousPlatform;
            }
        });

        it("should update scroll position for non-animated scrolls", async () => {
            scrollToIndex(mockCtx, { animated: false, index: 3 });

            expect(typeof mockState.scroll).toBe("number");
            expect(mockState.scroll).toBeGreaterThanOrEqual(0);
        });
    });

    describe("edge cases and error handling", () => {
        it("should handle missing refScroller gracefully", () => {
            mockState.refScroller = { current: null };

            expect(() => {
                scrollToIndex(mockCtx, { index: 3 });
            }).not.toThrow();

            // Should still update state even if scroll fails
            expect(getScrollingTo()?.index).toBe(3);
        });

        it("should handle large index values", () => {
            const largeIndex = Number.MAX_SAFE_INTEGER;

            scrollToIndex(mockCtx, { index: largeIndex });

            // Should clamp to last valid index
            expect(getScrollingTo()?.index).toBe(9);
        });

        it("should handle floating point index values", () => {
            scrollToIndex(mockCtx, { index: 3.7 });

            // Should use the index as-is (will be clamped during calculation)
            expect(getScrollingTo()?.index).toBe(3.7);
        });

        it("should handle very large viewOffset values", () => {
            scrollToIndex(mockCtx, { index: 3, viewOffset: Number.MAX_SAFE_INTEGER });

            expect(mockScrollCalls.length).toBe(1);
            // Should handle the calculation without overflow
            expect(typeof mockScrollCalls[0].y).toBe("number");
        });

        it("should handle NaN index", () => {
            scrollToIndex(mockCtx, { index: NaN });

            // NaN comparisons should handle gracefully
            expect(mockScrollCalls.length).toBe(1);
        });

        it("should handle Infinity index", () => {
            scrollToIndex(mockCtx, { index: Number.POSITIVE_INFINITY });

            // Should clamp to last valid index
            expect(getScrollingTo()?.index).toBe(9);
        });
    });

    describe("performance and complex scenarios", () => {
        it("should handle rapid consecutive scrollToIndex calls", () => {
            const start = Date.now();

            for (let i = 0; i < 100; i++) {
                scrollToIndex(mockCtx, { index: i % 10 });
            }

            const duration = Date.now() - start;
            expect(duration).toBeLessThan(50); // Should be very fast
            expect(mockScrollCalls.length).toBe(100);
        });

        it("should handle large datasets efficiently", () => {
            // Create a large dataset
            const largeData = Array.from({ length: 10000 }, (_, i) => ({ id: i }));
            mockState.props.data = largeData;

            // Setup positions for large dataset (only what we need)
            const targetIndex = 5000;
            const itemId = `item_${targetIndex}`;
            mockState.idCache[targetIndex] = itemId;
            setLayoutValue(mockState, "positions", itemId, targetIndex * 100);

            const start = Date.now();
            scrollToIndex(mockCtx, { index: targetIndex });
            const duration = Date.now() - start;

            expect(duration).toBeLessThan(10); // Should be very fast even with large dataset
            expect(getScrollingTo()?.index).toBe(targetIndex);
        });

        it("should handle complex offset scenarios", () => {
            // Complex scenario with padding, header, viewOffset, and viewPosition
            mockCtx.values.set("stylePaddingTop", 25);
            mockCtx.values.set("headerSize", 75);

            scrollToIndex(mockCtx, {
                animated: false,
                index: 5,
                viewOffset: 30,
                viewPosition: 0.5,
            });

            expect(mockScrollCalls.length).toBe(1);
            expect(getScrollingTo()).toMatchObject({
                animated: false,
                index: 5,
                itemSize: 100,
                offset: 500,
                viewOffset: 30,
                viewPosition: 0.5,
            });

            // Complex calculation:
            // 1. calculateOffsetForIndex: position(500) = 500
            // 2. calculateOffsetWithOffsetPosition:
            //    - offset = 500 + padding(25) + header(75) - viewOffset(30) = 570
            //    - offset -= viewPosition(0.5) * (scrollLength(1000) - itemSize(100)) = 570 - 0.5 * 900 = 570 - 450 = 120
            expect(mockScrollCalls[0].y).toBe(120);
        });

        it("should maintain state consistency across multiple calls", () => {
            // First scroll
            scrollToIndex(mockCtx, { animated: false, index: 3 });
            const firstScrollTo = { ...getScrollingTo() };

            // Second scroll
            scrollToIndex(mockCtx, { index: 7, viewOffset: 50 });
            const secondScrollTo = { ...getScrollingTo() };

            expect(firstScrollTo.index).toBe(3);
            expect(secondScrollTo.index).toBe(7);
            expect(secondScrollTo.viewOffset).toBe(50);
            expect(mockScrollCalls.length).toBe(2);
        });

        it("should handle mixed horizontal and vertical configurations", () => {
            // Test switching between horizontal and vertical
            mockState.props.horizontal = false;
            scrollToIndex(mockCtx, { index: 3 });

            expect(mockScrollCalls[0].x).toBe(0);
            expect(mockScrollCalls[0].y).toBe(300);

            mockState.props.horizontal = true;
            scrollToIndex(mockCtx, { index: 5 });

            expect(mockScrollCalls[1].x).toBe(500);
            expect(mockScrollCalls[1].y).toBe(0);
        });
    });
});
