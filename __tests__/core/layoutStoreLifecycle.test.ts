import { Signal } from "@/state/Signal";
import { describe, expect, it, mock, spyOn } from "bun:test";
import "../setup";

import {
    materializeFixedLayoutStoreRange,
    materializeFixedLayoutStoreRangeAtOffsets,
} from "../../src/core/fixedLayoutMaterialization";
import {
    materializeLayoutStoreRange,
    maybeFlushInitialLayoutStoreEstimate,
    rebuildLayoutStoreExact,
    schedulePeriodicLayoutStoreEstimateFlush,
    setLayoutStoreMeasuredSize,
    syncActiveRowLayoutStoreSpans,
    syncLayoutStoreState,
    syncLayoutStoreStructure,
} from "../../src/core/layoutStoreLifecycle";
import { PrefixLayoutStore } from "../../src/core/PrefixLayoutStore";
import { RowLayoutStore } from "../../src/core/RowLayoutStore";
import { resetLayoutCachesForDataChange } from "../../src/core/resetLayoutCachesForDataChange";
import { listenPosition$ } from "../../src/state/state";
import { normalizeMaintainVisibleContentPosition } from "../../src/utils/normalizeMaintainVisibleContentPosition";
import { createMockContext } from "../__mocks__/createMockContext";
import { countLayoutValues } from "../helpers/layoutStore";

function captureTimeouts() {
    const callbacks: Array<() => void> = [];
    const setTimeoutSpy = spyOn(globalThis, "setTimeout").mockImplementation((callback: any) => {
        callbacks.push(callback);
        return callbacks.length as any;
    });
    const clearTimeoutSpy = spyOn(globalThis, "clearTimeout").mockImplementation(() => undefined as any);

    return {
        callbacks,
        restore() {
            clearTimeoutSpy.mockRestore();
            setTimeoutSpy.mockRestore();
        },
    };
}

function createLayoutStoreContext(dataLength = 3) {
    return createMockContext(
        {
            [Signal.numColumns]: 1,
            readyToRender: true,
        },
        {
            didContainersLayout: true,
            didFinishInitialScroll: true,
            firstFullyOnScreenIndex: 0,
            props: {
                data: Array.from({ length: dataLength }, (_, index) => ({ id: `item-${index}` })),
                estimatedItemSize: 100,
                keyExtractor: (item: { id: string }) => item.id,
                maintainVisibleContentPosition: normalizeMaintainVisibleContentPosition(true),
                numColumns: 1,
            },
            scrollLength: 300,
        },
    );
}

describe("layout store lifecycle", () => {
    it("creates a store for the supported single-column path", () => {
        const ctx = createLayoutStoreContext();

        const store = syncLayoutStoreStructure(ctx);

        expect(store).toBeDefined();
        expect(ctx.state.layout).toBe(store);
        expect(store?.length).toBe(3);
        expect(store?.getTotalSize()).toBe(300);
    });

    it("creates a row store for multi-column lists without override layouts", () => {
        const ctx = createLayoutStoreContext(5);
        ctx.state.props.numColumns = 2;

        const store = syncLayoutStoreStructure(ctx);
        const range = materializeLayoutStoreRange(ctx, 0, 4);

        expect(store).toBeInstanceOf(RowLayoutStore);
        expect(store?.getTotalSize()).toBe(300);
        expect(range).toEqual({ end: 4, start: 0 });
        expect(Array.from({ length: 5 }, (_, index) => (store as RowLayoutStore).getColumn(index))).toEqual([
            1, 2, 1, 2, 1,
        ]);
        expect(Array.from({ length: 5 }, (_, index) => (store as RowLayoutStore).getSpan(index))).toEqual([
            1, 1, 1, 1, 1,
        ]);
    });

    it("syncs override layout spans into the row store during calculation", () => {
        const ctx = createLayoutStoreContext(5);
        ctx.state.props.numColumns = 4;
        ctx.state.props.overrideItemLayout = (layout, _item, index) => {
            layout.span = [2, 3, 1, 4, 1][index];
        };

        const store = syncLayoutStoreStructure(ctx);
        const didSync = syncActiveRowLayoutStoreSpans(ctx);
        const range = materializeLayoutStoreRange(ctx, 0, 4);

        expect(didSync).toBe(true);
        expect(store).toBeInstanceOf(RowLayoutStore);
        expect(range).toEqual({ end: 4, start: 0 });
        expect(Array.from({ length: 5 }, (_, index) => (store as RowLayoutStore).getColumn(index))).toEqual([
            1, 1, 4, 1, 1,
        ]);
        expect(Array.from({ length: 5 }, (_, index) => (store as RowLayoutStore).getSpan(index))).toEqual([
            2, 3, 1, 4, 1,
        ]);
        expect(store?.getOffset(4)).toBe(300);
        expect(store?.getTotalSize()).toBe(400);
    });

    it("reuses cached override spans until span inputs change", () => {
        const ctx = createLayoutStoreContext(5);
        const overrideItemLayout = mock((layout, _item, index) => {
            layout.span = [2, 3, 1, 4, 1][index];
        });
        ctx.state.props.numColumns = 4;
        ctx.state.props.dataVersion = "a";
        ctx.state.props.overrideItemLayout = overrideItemLayout;
        ctx.values.set(Signal.extraData, "a");

        const store = syncLayoutStoreStructure(ctx);

        expect(syncActiveRowLayoutStoreSpans(ctx)).toBe(true);
        expect(overrideItemLayout).toHaveBeenCalledTimes(5);
        expect(Array.from({ length: 5 }, (_, index) => (store as RowLayoutStore).getColumn(index))).toEqual([
            1, 1, 4, 1, 1,
        ]);

        expect(syncActiveRowLayoutStoreSpans(ctx)).toBe(false);
        syncLayoutStoreStructure(ctx);
        expect(syncActiveRowLayoutStoreSpans(ctx)).toBe(false);
        expect(overrideItemLayout).toHaveBeenCalledTimes(5);
        expect(Array.from({ length: 5 }, (_, index) => (store as RowLayoutStore).getColumn(index))).toEqual([
            1, 1, 4, 1, 1,
        ]);

        ctx.values.set(Signal.extraData, "b");
        expect(syncActiveRowLayoutStoreSpans(ctx)).toBe(true);
        expect(overrideItemLayout).toHaveBeenCalledTimes(10);

        ctx.state.props.dataVersion = "b";
        expect(syncActiveRowLayoutStoreSpans(ctx)).toBe(true);
        expect(overrideItemLayout).toHaveBeenCalledTimes(15);
    });

    it("refreshes the prefix when extraData changes during a tail edit", () => {
        const ctx = createLayoutStoreContext(12);
        ctx.state.props.numColumns = 4;
        ctx.state.props.overrideItemLayout = (layout, _item, index, _columns, extra) => {
            layout.span = index === 0 && extra ? 4 : 1;
        };
        const store = syncLayoutStoreStructure(ctx) as RowLayoutStore;
        syncActiveRowLayoutStoreSpans(ctx);
        expect(store.getOffset(1)).toBe(0);
        ctx.values.set(Signal.extraData, true);
        ctx.state.dataSourceSpanInvalidationIndex = 11;
        syncActiveRowLayoutStoreSpans(ctx);
        expect(store.getSpan(0)).toBe(4);
        expect(store.getOffset(1)).toBe(100);
    });

    it("keeps the row layout when refreshed spans normalize to the same values", () => {
        const ctx = createLayoutStoreContext(12);
        ctx.state.props.numColumns = 4;
        ctx.state.props.overrideItemLayout = (layout) => {
            layout.span = 4;
        };
        const store = syncLayoutStoreStructure(ctx) as RowLayoutStore;
        syncActiveRowLayoutStoreSpans(ctx);
        const version = store.offsetVersion;
        ctx.state.props.overrideItemLayout = (layout) => {
            layout.span = 7;
        };
        expect(syncActiveRowLayoutStoreSpans(ctx)).toBe(true);
        expect(store.offsetVersion).toBe(version);
        expect(store.getOffset(1)).toBe(100);
    });

    it("evaluates every span when an invalidation arrives before the first span cache", () => {
        const ctx = createLayoutStoreContext(5);
        const overrideItemLayout = mock((layout, _item, index) => {
            layout.span = [2, 1, 3, 4, 2][index];
        });
        ctx.state.props.numColumns = 4;
        ctx.state.props.overrideItemLayout = overrideItemLayout;
        ctx.state.dataSourceSpanInvalidationIndex = 3;

        const store = syncLayoutStoreStructure(ctx) as RowLayoutStore;

        expect(syncActiveRowLayoutStoreSpans(ctx)).toBe(true);
        expect(overrideItemLayout).toHaveBeenCalledTimes(5);
        expect(Array.from({ length: 5 }, (_, index) => store.getSpan(index))).toEqual([2, 1, 3, 4, 2]);
    });

    it("re-evaluates cached variable spans only from the mutation boundary", () => {
        const ctx = createLayoutStoreContext(1_000);
        const spans = Array.from({ length: 1_000 }, () => 1);
        const overrideItemLayout = mock((layout, _item, index) => {
            layout.span = spans[index];
        });
        ctx.state.props.numColumns = 4;
        ctx.state.props.overrideItemLayout = overrideItemLayout;

        const store = syncLayoutStoreStructure(ctx) as RowLayoutStore;
        syncActiveRowLayoutStoreSpans(ctx);
        overrideItemLayout.mockClear();
        spans[990] = 4;
        ctx.state.dataSourceSpanInvalidationIndex = 990;

        expect(syncActiveRowLayoutStoreSpans(ctx)).toBe(true);
        expect(overrideItemLayout).toHaveBeenCalledTimes(10);
        expect(store.getSpan(989)).toBe(1);
        expect(store.getSpan(990)).toBe(4);
        expect(ctx.state.dataSourceSpanInvalidationIndex).toBeUndefined();
    });

    it("keeps unloaded variable-span items at the default span", () => {
        const ctx = createLayoutStoreContext(3);
        const overrideItemLayout = mock((layout) => {
            layout.span = 2;
        });
        ctx.state.props.data = [undefined, { id: "loaded" }, undefined] as any;
        ctx.state.props.numColumns = 4;
        ctx.state.props.overrideItemLayout = overrideItemLayout;

        const store = syncLayoutStoreStructure(ctx) as RowLayoutStore;
        syncActiveRowLayoutStoreSpans(ctx);

        expect(overrideItemLayout).toHaveBeenCalledTimes(1);
        expect(Array.from({ length: 3 }, (_, index) => store.getSpan(index))).toEqual([1, 2, 1]);
    });

    it("keeps an existing store when the axis changes without changing column support", () => {
        const ctx = createLayoutStoreContext();

        const initialStore = syncLayoutStoreStructure(ctx);

        ctx.state.props.horizontal = true;
        const store = syncLayoutStoreStructure(ctx);

        expect(store).toBe(initialStore);
        expect(ctx.state.layout).toBe(initialStore);
    });

    it("seeds newly created stores from known measurements", () => {
        const ctx = createLayoutStoreContext(4);
        ctx.state.idCache[0] = "item-0";
        ctx.state.idCache[1] = "item-1";
        ctx.state.sizesKnown.set("item-0", 40);
        ctx.state.sizesKnown.set("item-1", 60);

        const store = syncLayoutStoreStructure(ctx);

        expect(store?.getEstimatedSize()).toBe(50);
        expect(store?.getMeasuredCount()).toBe(2);
        expect(store?.getSize(0)).toBe(40);
        expect(store?.getSize(1)).toBe(60);
        expect(store?.getTotalSize()).toBe(200);
    });

    it("uses the scroll-axis gap in the initial estimate", () => {
        const ctx = createLayoutStoreContext();
        ctx.scrollAxisGap = 8;

        const store = syncLayoutStoreStructure(ctx);

        expect(store?.getEstimatedSize()).toBe(108);
        expect(store?.getTotalSize()).toBe(324);
    });

    it("does not scan fixed-size hints during structural sync", () => {
        const ctx = createLayoutStoreContext(1000);
        const getFixedItemSize = mock(() => 64);
        ctx.state.props.getFixedItemSize = getFixedItemSize;

        const store = syncLayoutStoreStructure(ctx);
        syncLayoutStoreStructure(ctx);

        expect(store?.getEstimatedSize()).toBe(100);
        expect(store?.getTotalSize()).toBe(100000);
        expect(getFixedItemSize).not.toHaveBeenCalled();
    });

    it("does not seed the initial estimate from fixed-size hints", () => {
        const ctx = createLayoutStoreContext();
        const getFixedItemSize = mock((_item, _index, itemType) => (itemType === "row" ? 64 : undefined));
        ctx.state.props.getItemType = () => "row";
        ctx.state.props.getFixedItemSize = getFixedItemSize;

        const store = rebuildLayoutStoreExact(ctx);

        expect(store?.getEstimatedSize()).toBe(100);
        expect(store?.getTotalSize()).toBe(300);
        expect(getFixedItemSize).not.toHaveBeenCalled();
    });

    it("materializes only the requested sparse fixed-size range", () => {
        const ctx = createLayoutStoreContext(1_000_000);
        const getFixedItemSize = mock(() => 10);
        ctx.state.props.getFixedItemSize = getFixedItemSize;
        const store = syncLayoutStoreStructure(ctx)!;

        expect(materializeFixedLayoutStoreRange(ctx, 999_990, 999_999)).toBe(true);
        expect(store.getOffset(999_990)).toBe(99_999_000);
        expect(store.getSize(999_990)).toBe(10);
        expect(store.getMeasuredCount()).toBe(10);
        expect(getFixedItemSize).toHaveBeenCalledTimes(10);
        expect(ctx.state.indexByKey.size).toBe(0);
        expect(Object.keys(ctx.state.idCache)).toHaveLength(0);
    });

    it("expands exact fixed-size work only until the requested offset range is covered", () => {
        const ctx = createLayoutStoreContext(1_000_000);
        const getFixedItemSize = mock(() => 10);
        ctx.state.props.getFixedItemSize = getFixedItemSize;
        syncLayoutStoreStructure(ctx);

        const result = materializeFixedLayoutStoreRangeAtOffsets(ctx, 99_999_000, 99_999_500);

        expect(result.didChange).toBe(true);
        expect(result.range).toEqual({ end: 999_999, start: 999_990 });
        expect(getFixedItemSize).toHaveBeenCalledTimes(10);
        expect(ctx.state.indexByKey.size).toBe(0);
    });

    it("reuses the offset range when fixed-size materialization leaves geometry unchanged", () => {
        for (const numColumns of [1, 2]) {
            for (const alreadyMeasured of [false, true]) {
                const ctx = createLayoutStoreContext(20);
                ctx.state.props.numColumns = numColumns;
                ctx.state.props.getFixedItemSize = () => 100;
                const store = syncLayoutStoreStructure(ctx)!;
                const expectedRange = store.findIndexRangeAtOffsets(0, 250)!;
                if (alreadyMeasured) materializeFixedLayoutStoreRange(ctx, expectedRange.start, expectedRange.end);
                const findRange = spyOn(store, "findIndexRangeAtOffsets");
                try {
                    const result = materializeFixedLayoutStoreRangeAtOffsets(ctx, 0, 250);
                    expect(result).toEqual({ didChange: false, range: expectedRange });
                    expect(findRange).toHaveBeenCalledTimes(1);
                    expect(store.getMeasuredCount()).toBe(expectedRange.end + 1);
                    expect(store.getTotalSize()).toBe((20 / numColumns) * 100);
                } finally {
                    findRange.mockRestore();
                }
            }
        }
    });

    it.each([1, 2])("only resolves holes when revisiting measured geometry in %i columns", (numColumns) => {
        const ctx = createLayoutStoreContext(20);
        ctx.state.props.numColumns = numColumns;
        const fixed = mock(() => 40);
        ctx.state.props.getFixedItemSize = fixed;
        const store = syncLayoutStoreStructure(ctx)!;
        materializeLayoutStoreRange(ctx, 0, 19);
        materializeFixedLayoutStoreRange(ctx, 0, 19);
        store.invalidateRange(8, 1);
        if (store instanceof PrefixLayoutStore) store.setCachedSize(8, 30);
        const write = spyOn(store, "setMeasuredSize");
        try {
            expect(materializeFixedLayoutStoreRange(ctx, 0, 19)).toBe(true);
            expect(materializeFixedLayoutStoreRange(ctx, 0, 19)).toBe(false);
            expect(write).toHaveBeenCalledTimes(1);
            expect(write).toHaveBeenCalledWith(8, 40);
            expect(fixed).toHaveBeenCalledTimes(20);
            expect(store.getMeasuredCount()).toBe(20);
        } finally {
            write.mockRestore();
        }
    });

    it("refreshes sparse fixed sizes when the data changes", () => {
        const ctx = createLayoutStoreContext(3);
        ctx.state.props.data = [
            { fixed: 10, id: "item-0" },
            { fixed: 10, id: "item-1" },
            { fixed: 10, id: "item-2" },
        ];
        ctx.state.props.getFixedItemSize = (item: { fixed: number }) => item.fixed;
        const store = syncLayoutStoreStructure(ctx)!;
        materializeFixedLayoutStoreRange(ctx, 0, 2);
        expect(store.getTotalSize()).toBe(30);

        ctx.state.props.data = [
            { fixed: 20, id: "item-0" },
            { fixed: 20, id: "item-1" },
            { fixed: 20, id: "item-2" },
        ];
        materializeFixedLayoutStoreRange(ctx, 0, 2);
        expect(store.getTotalSize()).toBe(60);
    });

    it("leaves fixed-size hints estimate-backed until rows are materialized", () => {
        const ctx = createLayoutStoreContext();
        const getFixedItemSize = mock((_item, index) => {
            if (index === 0) return 40;
            if (index === 2) return 80;
            return undefined;
        });
        ctx.state.props.getFixedItemSize = getFixedItemSize;

        const store = rebuildLayoutStoreExact(ctx);

        expect(store?.getMeasuredCount()).toBe(0);
        expect(store?.getEstimatedSize()).toBe(100);
        expect(store?.getSize(0)).toBe(100);
        expect(store?.getSize(1)).toBe(100);
        expect(store?.getSize(2)).toBe(100);
        expect(getFixedItemSize).not.toHaveBeenCalled();
    });

    it("uses measured known sizes as the exact rebuild seed estimate", () => {
        const ctx = createLayoutStoreContext(5);
        ctx.state.idCache[0] = "item-0";
        ctx.state.idCache[1] = "item-1";
        ctx.state.sizesKnown.set("item-0", 40);
        ctx.state.sizesKnown.set("item-1", 60);
        ctx.state.sizes.set("item-0", 40);
        ctx.state.sizes.set("item-1", 60);

        const store = rebuildLayoutStoreExact(ctx);

        expect(store?.getEstimatedSize()).toBe(50);
        expect(store?.getTotalSize()).toBe(250);
        expect(store?.getMeasuredCount()).toBe(2);
    });

    for (const previousColumns of [undefined, 1, 2]) {
        for (const numColumns of [1, 2]) {
            it(`seeds once during an exact rebuild (${previousColumns ?? "new"} to ${numColumns} columns)`, () => {
                const ctx = createLayoutStoreContext(4);
                if (previousColumns !== undefined) {
                    ctx.state.props.numColumns = previousColumns;
                    syncLayoutStoreStructure(ctx)!.setMeasuredSize(3, 200);
                }
                ctx.state.props.numColumns = numColumns;
                ctx.state.idCache[0] = "item-0";
                ctx.state.idCache[1] = "item-1";
                ctx.state.sizesKnown.set("item-0", 60);
                ctx.state.sizesKnown.set("item-1", 80);
                const replace = spyOn(
                    numColumns === 1 ? PrefixLayoutStore.prototype : RowLayoutStore.prototype,
                    "replaceKnownSizeEntries",
                );
                try {
                    const store = rebuildLayoutStoreExact(ctx)!;
                    expect(replace).toHaveBeenCalledTimes(1);
                    expect(store.getEstimatedSize()).toBe(70);
                    expect(store.getMeasuredCount()).toBe(2);
                    expect(store.getSize(3)).toBe(70);
                    expect(store.getTotalSize()).toBe(numColumns === 1 ? 280 : 150);
                } finally {
                    replace.mockRestore();
                }
            });
        }
    }

    it("rebuilds rows once when reseeding with a different measured average", () => {
        const ctx = createLayoutStoreContext(4);
        ctx.state.props.numColumns = 2;
        const store = syncLayoutStoreStructure(ctx)!;
        store.setMeasuredSize(0, 100);
        ctx.state.idCache[0] = "item-0";
        ctx.state.idCache[1] = "item-1";
        ctx.state.sizesKnown.set("item-0", 60);
        ctx.state.sizesKnown.set("item-1", 80);
        const rebuild = spyOn(store as any, "rebuildRows");
        try {
            rebuildLayoutStoreExact(ctx);
            expect(rebuild).toHaveBeenCalledTimes(1);
            expect(store.getEstimatedSize()).toBe(70);
            expect(store.getTotalSize()).toBe(150);
            expect(store.getMeasuredCount()).toBe(2);
        } finally {
            rebuild.mockRestore();
        }
    });

    it("keeps the fallback until two positive measurements are available when seeding", () => {
        for (const numColumns of [1, 2]) {
            for (const sizes of [[], [0], [40.25], [0, 40.25], [0, 40.25, 60.75]]) {
                const ctx = createLayoutStoreContext(5);
                ctx.state.props.numColumns = numColumns;
                ctx.state.props.estimatedItemSize = 99.1;
                for (let index = 0; index < sizes.length; index++) {
                    ctx.state.idCache[index] = `item-${index}`;
                    ctx.state.sizesKnown.set(`item-${index}`, sizes[index]!);
                }
                // Cached sizes affect geometry but must not count toward the learned average.
                ctx.state.idCache[4] = "item-4";
                ctx.state.sizes.set("item-4", 200);

                const store = rebuildLayoutStoreExact(ctx)!;

                expect(store.getEstimatedSize()).toBeCloseTo(sizes.length === 3 ? 50.5 : 99.1, 10);
                expect(store.getMeasuredCount()).toBe(sizes.length);
                for (let index = 0; index < sizes.length; index++) {
                    expect(store.getSize(index)).toBe(sizes[index]!);
                }
            }
            const empty = createLayoutStoreContext(0);
            empty.state.props.numColumns = numColumns;
            empty.state.props.estimatedItemSize = 99.1;
            const store = rebuildLayoutStoreExact(empty)!;
            expect(store.getEstimatedSize()).toBe(99.1);
            expect(store.getTotalSize()).toBe(0);
        }
    });

    it("keeps distant variable fixed snap targets sparse and estimate-backed", () => {
        const ctx = createLayoutStoreContext(1_000_000);
        const getFixedItemSize = mock((_item, index) => (index === 0 ? 300 : 60));
        ctx.state.props.getFixedItemSize = getFixedItemSize;
        ctx.state.props.snapToIndices = [0, 1, 900_000, 999_999];

        const store = rebuildLayoutStoreExact(ctx);
        syncLayoutStoreState(ctx);

        expect(store?.getEstimatedSize()).toBe(100);
        expect(store?.getMeasuredCount()).toBe(0);
        expect(store?.getSize(0)).toBe(100);
        expect(store?.getSize(999_999)).toBe(100);
        expect(ctx.values.get("snapToOffsets")).toEqual([0, 100, 90_000_000, 99_999_900]);
        expect(getFixedItemSize).not.toHaveBeenCalled();
        expect(countLayoutValues(ctx.state, "positions")).toBe(0);
    });

    it("preserves estimate-backed fixed-size layout across later structural syncs", () => {
        const ctx = createLayoutStoreContext(30);
        const getFixedItemSize = mock((_item, index) => (index === 0 ? 300 : 60));
        ctx.state.props.getFixedItemSize = getFixedItemSize;

        const store = rebuildLayoutStoreExact(ctx);
        getFixedItemSize.mockClear();
        syncLayoutStoreStructure(ctx);

        expect(store?.getEstimatedSize()).toBe(100);
        expect(store?.getOffset(20)).toBe(2000);
        expect(getFixedItemSize).not.toHaveBeenCalled();
    });

    it("resizes and updates estimates when supported props change", () => {
        const ctx = createLayoutStoreContext();
        const store = syncLayoutStoreStructure(ctx)!;

        ctx.state.props.data = Array.from({ length: 5 }, (_, index) => ({ id: `next-${index}` }));
        ctx.state.props.estimatedItemSize = 80;
        const nextStore = syncLayoutStoreStructure(ctx);

        expect(nextStore).toBe(store);
        expect(nextStore?.length).toBe(5);
        expect(nextStore?.getEstimatedSize()).toBe(80);
        expect(nextStore?.getTotalSize()).toBe(400);
    });

    it("preserves learned estimates across syncs until the prop estimate changes", () => {
        const ctx = createLayoutStoreContext();
        const store = syncLayoutStoreStructure(ctx)!;
        store.setEstimatedSize(60);

        expect(syncLayoutStoreStructure(ctx)).toBe(store);
        expect(store.getEstimatedSize()).toBe(60);

        ctx.state.props.estimatedItemSize = 80;
        syncLayoutStoreStructure(ctx);

        expect(store.getEstimatedSize()).toBe(80);
    });

    it("syncs snap offsets from prefix-store aggregate layout without materializing positions", () => {
        const ctx = createLayoutStoreContext(100);
        ctx.state.props.snapToIndices = [0, 2, 20];

        const store = syncLayoutStoreStructure(ctx);
        syncLayoutStoreState(ctx);

        expect(store).toBeDefined();
        expect(ctx.values.get("snapToOffsets")).toEqual([0, 200, 2000]);
        expect(countLayoutValues(ctx.state, "positions")).toBe(0);
    });

    it("updates snap offsets after an index-0 prefix measurement without materializing downstream positions", () => {
        const ctx = createLayoutStoreContext(100);
        ctx.state.props.snapToIndices = [0, 1, 20];
        syncLayoutStoreStructure(ctx);
        syncLayoutStoreState(ctx);

        setLayoutStoreMeasuredSize(ctx, 0, 150);

        expect(ctx.values.get("snapToOffsets")).toEqual([0, 150, 2050]);
        expect(countLayoutValues(ctx.state, "positions")).toBe(0);
    });

    it("updates snap offsets after a periodic prefix estimate flush", () => {
        const timers = captureTimeouts();
        try {
            const ctx = createLayoutStoreContext(10);
            const store = syncLayoutStoreStructure(ctx)!;
            ctx.state.props.snapToIndices = [5];
            ctx.state.firstFullyOnScreenIndex = 5;
            syncLayoutStoreState(ctx);

            for (let index = 0; index < 4; index++) {
                setLayoutStoreMeasuredSize(ctx, index, 50);
            }

            expect(ctx.values.get("snapToOffsets")).toEqual([300]);
            expect(schedulePeriodicLayoutStoreEstimateFlush(ctx)).toBe(true);
            timers.callbacks[0]();

            expect(store.getEstimatedSize()).toBe(50);
            expect(ctx.values.get("snapToOffsets")).toEqual([250]);
        } finally {
            timers.restore();
        }
    });

    it("supports internal position components and position listeners", () => {
        const ctx = createLayoutStoreContext();
        ctx.state.props.positionComponentInternal = () => null;
        ctx.positionListeners.set("item-1", new Set());

        const store = syncLayoutStoreStructure(ctx);

        expect(store).toBeDefined();
        expect(ctx.state.layout).toBe(store);
    });

    it("notifies position listeners while materializing a prefix range", () => {
        const ctx = createLayoutStoreContext(100);
        const positionUpdates: number[] = [];
        ctx.positionListeners.set(
            "item-1",
            new Set([
                (position) => {
                    positionUpdates.push(position);
                },
            ]),
        );
        syncLayoutStoreStructure(ctx);

        materializeLayoutStoreRange(ctx, 0, 3);

        expect(positionUpdates).toEqual([100]);
        expect(ctx.state.indexByKey.get("item-1")).toBe(1);
        expect(ctx.state.layout?.getSize(1)).toBe(100);
        expect(ctx.state.sizes.get("item-1")).toBeUndefined();
        expect(countLayoutValues(ctx.state, "positions")).toBe(0);
    });

    it("releases the last position subscription and publishes the same offset to a new owner", () => {
        const ctx = createLayoutStoreContext();
        syncLayoutStoreStructure(ctx);
        const calls: number[] = [];
        const first = listenPosition$(ctx, "item-1", () => calls.push(1));
        const second = listenPosition$(ctx, "item-1", () => calls.push(2));
        materializeLayoutStoreRange(ctx, 0, 2);
        first();
        setLayoutStoreMeasuredSize(ctx, 0, 150);
        second();
        const third = listenPosition$(ctx, "item-1", () => calls.push(3));
        second();
        syncLayoutStoreState(ctx);
        syncLayoutStoreState(ctx);
        third();
        expect(calls).toEqual([1, 2, 2, 3]);
        expect(ctx.positionListeners.size).toBe(0);
    });

    it("notifies known listener keys after a prefix size change without materializing downstream positions", () => {
        const ctx = createLayoutStoreContext(100);
        const positionUpdates: number[] = [];
        ctx.positionListeners.set(
            "item-20",
            new Set([
                (position) => {
                    positionUpdates.push(position);
                },
            ]),
        );
        syncLayoutStoreStructure(ctx);
        materializeLayoutStoreRange(ctx, 20, 20);
        positionUpdates.length = 0;

        setLayoutStoreMeasuredSize(ctx, 0, 150);

        expect(positionUpdates).toEqual([2050]);
        expect(Object.keys(ctx.state.idCache)).toEqual(["20"]);
        expect(countLayoutValues(ctx.state, "positions")).toBe(0);
    });

    it("clears measurements when layout caches reset", () => {
        const ctx = createLayoutStoreContext();
        const store = syncLayoutStoreStructure(ctx)!;
        store.setMeasuredSize(0, 50);

        resetLayoutCachesForDataChange(ctx.state);

        expect(store.getSize(0)).toBe(100);
        expect(store.getTotalSize()).toBe(300);
    });

    it("keeps an expanded message exact without extrapolating it across short replies", () => {
        const ctx = createLayoutStoreContext(81);
        const store = syncLayoutStoreStructure(ctx)!;
        ctx.state.startNoBuffer = 79;
        ctx.state.endNoBuffer = 80;
        for (const [index, size] of [
            [79, 50],
            [80, 198887],
        ]) {
            ctx.state.idCache[index] = `item-${index}`;
            ctx.state.sizesKnown.set(`item-${index}`, size);
            setLayoutStoreMeasuredSize(ctx, index, size);
        }

        expect(maybeFlushInitialLayoutStoreEstimate(ctx)).toBe(false);
        expect(store.getOffset(80)).toBe(7950);
        expect(store.getSize(80)).toBe(198887);
        expect(rebuildLayoutStoreExact(ctx)?.getOffset(80)).toBe(7950);
    });

    it("lets larger measurements correct a low explicit hint immediately", () => {
        const ctx = createLayoutStoreContext(100);
        ctx.state.props.hasExplicitEstimate = true;
        const store = syncLayoutStoreStructure(ctx)!;
        ctx.state.startNoBuffer = 0;
        ctx.state.endNoBuffer = 3;
        for (const [index, size] of [100, 150, 200, 110].entries()) {
            ctx.state.idCache[index] = `item-${index}`;
            ctx.state.sizesKnown.set(`item-${index}`, size);
            setLayoutStoreMeasuredSize(ctx, index, size);
        }
        expect(maybeFlushInitialLayoutStoreEstimate(ctx)).toBe(true);
        expect(store.getEstimatedSize()).toBe(140);
        ctx.state.scheduledWork.dispose();
    });

    it("keeps an explicit estimate for short first rows and weights positive measurements at idle", () => {
        const timers = captureTimeouts();
        try {
            for (const numColumns of [1, 2]) {
                const ctx = createLayoutStoreContext(100);
                ctx.state.props.hasExplicitEstimate = true;
                ctx.state.props.numColumns = numColumns;
                ctx.scrollAxisGap = 8;
                const store = syncLayoutStoreStructure(ctx)!;
                ctx.state.startNoBuffer = 0;
                ctx.state.endNoBuffer = 3;
                for (let index = 0; index < 4; index++) {
                    ctx.state.idCache[index] = `item-${index}`;
                    ctx.state.sizesKnown.set(`item-${index}`, 48);
                    setLayoutStoreMeasuredSize(ctx, index, 48);
                }
                expect(maybeFlushInitialLayoutStoreEstimate(ctx)).toBe(false);
                expect(store.getEstimatedSize()).toBe(108);
                expect(store.getSize(0)).toBe(48);
                for (let index = 4; index < 8; index++) {
                    setLayoutStoreMeasuredSize(ctx, index, index === 4 ? 48 : 0);
                }
                expect(schedulePeriodicLayoutStoreEstimateFlush(ctx)).toBe(true);
                timers.callbacks.pop()!();
                expect(store.getEstimatedSize()).toBe(96);
                expect(store.getPositiveMeasuredAverageSize()).toBe(48);
                ctx.state.scheduledWork.dispose();
            }
        } finally {
            timers.restore();
        }
    });

    it("defers the initial estimate scan until an active scroll finishes", () => {
        for (const numColumns of [1, 2]) {
            for (const isInitialScroll of [false, true]) {
                const ctx = createLayoutStoreContext(4);
                ctx.state.props.numColumns = numColumns;
                const store = syncLayoutStoreStructure(ctx)!;
                ctx.state.startNoBuffer = 0;
                ctx.state.endNoBuffer = 1;
                ctx.state.scrollingTo = { animated: false, isInitialScroll, offset: 100 } as any;
                for (const [index, size] of [60, 80].entries()) {
                    ctx.state.idCache[index] = `item-${index}`;
                    ctx.state.sizesKnown.set(`item-${index}`, size);
                    store.setMeasuredSize(index, size);
                }
                const layout = ctx.state.layout!;
                layout.pendingEstimateMeasurements = 5;
                const readSize = spyOn(ctx.state.sizesKnown, "get");
                try {
                    expect(maybeFlushInitialLayoutStoreEstimate(ctx)).toBe(false);
                    expect(readSize).not.toHaveBeenCalled();
                    expect(layout.didFlushInitialEstimate).toBe(false);
                    expect(layout.pendingEstimateMeasurements).toBe(5);
                    expect(store.getEstimatedSize()).toBe(100);

                    ctx.state.scrollingTo = undefined;
                    expect(maybeFlushInitialLayoutStoreEstimate(ctx)).toBe(true);
                    expect(readSize).toHaveBeenCalledTimes(2);
                    expect(layout.didFlushInitialEstimate).toBe(true);
                    expect(layout.pendingEstimateMeasurements).toBe(0);
                    expect(store.getEstimatedSize()).toBe(70);
                    expect(store.getTotalSize()).toBe(numColumns === 1 ? 280 : 150);
                } finally {
                    readSize.mockRestore();
                    ctx.state.scheduledWork.dispose();
                }
            }
        }
    });

    it("clamps stale visible anchors when flushing the initial estimate", () => {
        const ctx = createLayoutStoreContext(2);
        const store = syncLayoutStoreStructure(ctx)!;
        ctx.state.startNoBuffer = 3;
        ctx.state.endNoBuffer = 4;
        ctx.state.idCache[3] = "stale-3";
        ctx.state.idCache[4] = "stale-4";
        ctx.state.sizesKnown.set("stale-3", 50);
        ctx.state.sizesKnown.set("stale-4", 50);

        setLayoutStoreMeasuredSize(ctx, 0, 50);
        maybeFlushInitialLayoutStoreEstimate(ctx);

        expect(store.getEstimatedSize()).toBe(50);
        expect(store.getTotalSize()).toBe(100);
    });

    for (const scenario of ["grow", "clamp", "interrupted", "reader"] as const) {
        it(`uses one correction for a periodic estimate change at the end (${scenario})`, () => {
            const timers = captureTimeouts();
            const ctx = createLayoutStoreContext(10);
            const { state } = ctx;
            const writes: number[] = [];
            try {
                const store = syncLayoutStoreStructure(ctx)!;
                const measured = scenario === "clamp" ? 50 : 150;
                for (let i = 0; i < 4; i++) setLayoutStoreMeasuredSize(ctx, i, measured);
                state.firstFullyOnScreenIndex = 7;
                state.scroll = state.scrollPending = store.getTotalSize() - state.scrollLength;
                state.props.maintainScrollAtEnd = { animated: false, onItemLayout: true };
                state.endFollowInterrupted = scenario === "interrupted";
                ctx.values.set("isFollowingEnd", scenario !== "reader");
                state.scrollAdjustHandler.requestAdjust = (delta) => writes.push(delta);
                const before = state.scroll;
                const anchor = store.getOffset(7);
                expect(schedulePeriodicLayoutStoreEstimateFlush(ctx)).toBe(true);
                timers.callbacks[0]();
                const end = store.getTotalSize() - state.scrollLength;
                const anchorDelta = store.getOffset(7) - anchor;
                if (scenario === "clamp") {
                    expect(state.scrollPending).toBe(end);
                    expect(state.scroll).toBe(end);
                    expect(writes).toEqual([]);
                } else {
                    const delta = scenario === "grow" ? end - before : anchorDelta;
                    expect(writes).toEqual([delta]);
                    expect(state.scroll).toBe(before + delta);
                }
            } finally {
                state.scheduledWork.dispose();
                timers.restore();
            }
        });
    }

    it("periodically flushes the measured average while idle and corrects the anchor", () => {
        const timers = captureTimeouts();
        try {
            const ctx = createLayoutStoreContext(10);
            const store = syncLayoutStoreStructure(ctx)!;
            const requestedAdjustments: number[] = [];
            ctx.state.scrollAdjustHandler.requestAdjust = (amount) => {
                requestedAdjustments.push(amount);
            };
            ctx.state.firstFullyOnScreenIndex = 5;
            ctx.state.startBuffered = 5;
            ctx.state.startNoBuffer = 5;
            ctx.state.endBuffered = 6;
            ctx.state.endNoBuffer = 6;
            materializeLayoutStoreRange(ctx, 5, 6);

            for (let index = 0; index < 4; index++) {
                setLayoutStoreMeasuredSize(ctx, index, 50);
            }

            expect(schedulePeriodicLayoutStoreEstimateFlush(ctx)).toBe(true);
            expect(timers.callbacks.length).toBe(1);

            timers.callbacks[0]();

            expect(store.getEstimatedSize()).toBe(50);
            expect(ctx.state.totalSize).toBe(500);
            expect(Object.keys(ctx.state.idCache)).toEqual(["5", "6"]);
            expect(store.getOffset(5)).toBe(250);
            expect(requestedAdjustments).toEqual([-50]);
            expect(ctx.state.layout?.pendingEstimateMeasurements).toBe(0);
        } finally {
            timers.restore();
        }
    });

    it("uses visible then buffered fallback anchors and defers estimates without either", () => {
        for (const fallback of ["visible", "buffered", "none"]) {
            const timers = captureTimeouts();
            const ctx = createLayoutStoreContext(10);
            try {
                const store = syncLayoutStoreStructure(ctx)!;
                const adjustments: number[] = [];
                ctx.state.scrollAdjustHandler.requestAdjust = (amount) => adjustments.push(amount);
                ctx.state.firstFullyOnScreenIndex = undefined;
                ctx.state.startNoBuffer = fallback === "visible" ? 5 : null;
                ctx.state.startBuffered = fallback === "none" ? null : 5;
                for (let index = 0; index < 4; index++) setLayoutStoreMeasuredSize(ctx, index, 50);
                expect(schedulePeriodicLayoutStoreEstimateFlush(ctx)).toBe(true);
                expect(timers.callbacks.length).toBe(1);
                timers.callbacks[0]();
                expect(store.getEstimatedSize()).toBe(fallback === "none" ? 100 : 50);
                expect(adjustments).toEqual(fallback === "none" ? [] : [-50]);
            } finally {
                ctx.state.scheduledWork.dispose();
                timers.restore();
            }
        }
    });

    it("defers periodic estimate flushes until recent scroll activity settles", () => {
        const timers = captureTimeouts();
        try {
            const ctx = createLayoutStoreContext(10);
            const store = syncLayoutStoreStructure(ctx)!;
            ctx.state.scrollTime = Date.now();

            for (let index = 0; index < 4; index++) {
                setLayoutStoreMeasuredSize(ctx, index, 50);
            }

            expect(schedulePeriodicLayoutStoreEstimateFlush(ctx)).toBe(true);
            timers.callbacks[0]();

            expect(store.getEstimatedSize()).toBe(100);
            expect(timers.callbacks.length).toBe(2);

            ctx.state.scrollTime = Date.now() - 1000;
            timers.callbacks[1]();

            expect(store.getEstimatedSize()).toBe(50);
            expect(ctx.state.layout?.pendingEstimateMeasurements).toBe(0);
        } finally {
            timers.restore();
        }
    });

    it("adapts after invalidated or deleted measurements are replaced", () => {
        const timers = captureTimeouts();
        try {
            for (const numColumns of [1, 2]) {
                for (const mutation of ["invalidate", "delete"]) {
                    const ctx = createLayoutStoreContext(1000);
                    ctx.state.props.numColumns = numColumns;
                    const store = syncLayoutStoreStructure(ctx)!;
                    for (let index = 0; index < 100; index++) setLayoutStoreMeasuredSize(ctx, index, 50);
                    expect(schedulePeriodicLayoutStoreEstimateFlush(ctx)).toBe(true);
                    timers.callbacks.at(-1)!();
                    expect(store.getEstimatedSize()).toBe(50);

                    if (mutation === "invalidate") store.invalidateRange(0, 100);
                    else store.splice(0, 100, 100);
                    for (let index = 0; index < 4; index++) setLayoutStoreMeasuredSize(ctx, index, 200);
                    expect(store.getMeasuredCount()).toBe(4);
                    expect(schedulePeriodicLayoutStoreEstimateFlush(ctx)).toBe(true);
                    timers.callbacks.at(-1)!();
                    expect(store.getEstimatedSize()).toBe(200);
                    expect(ctx.state.layout!.pendingEstimateMeasurements).toBe(0);
                    ctx.state.scheduledWork.dispose();
                }
            }
        } finally {
            timers.restore();
        }
    });

    it("counts changed measurements but ignores repeated identical layout reports", () => {
        const timers = captureTimeouts();
        try {
            const ctx = createLayoutStoreContext(10);
            const store = syncLayoutStoreStructure(ctx)!;
            for (let index = 0; index < 4; index++) setLayoutStoreMeasuredSize(ctx, index, 50);
            schedulePeriodicLayoutStoreEstimateFlush(ctx);
            timers.callbacks.at(-1)!();
            for (let index = 0; index < 4; index++) setLayoutStoreMeasuredSize(ctx, index, 50);
            expect(schedulePeriodicLayoutStoreEstimateFlush(ctx)).toBe(false);
            for (let index = 0; index < 4; index++) setLayoutStoreMeasuredSize(ctx, index, 150);
            expect(store.getMeasuredCount()).toBe(4);
            expect(schedulePeriodicLayoutStoreEstimateFlush(ctx)).toBe(true);
            timers.callbacks.at(-1)!();
            expect(store.getEstimatedSize()).toBe(150);
            ctx.state.scheduledWork.dispose();
        } finally {
            timers.restore();
        }
    });

    it("replaces the store when column support changes", () => {
        const ctx = createLayoutStoreContext();
        const initialStore = syncLayoutStoreStructure(ctx);

        ctx.state.props.numColumns = 2;
        const rowStore = syncLayoutStoreStructure(ctx);

        expect(rowStore).toBeInstanceOf(RowLayoutStore);
        expect(rowStore).not.toBe(initialStore);

        ctx.state.props.numColumns = 1;
        const prefixStore = syncLayoutStoreStructure(ctx);

        expect(prefixStore).not.toBe(rowStore);
        expect(prefixStore).not.toBeInstanceOf(RowLayoutStore);
    });

    it("keeps a store when an invalid internal column count reaches lifecycle sync", () => {
        const ctx = createLayoutStoreContext();
        const initialStore = syncLayoutStoreStructure(ctx);

        ctx.state.props.numColumns = 0;
        const store = syncLayoutStoreStructure(ctx);

        expect(store).toBe(initialStore);
        expect(ctx.state.layout).toBe(initialStore);
        expect(store).not.toBeInstanceOf(RowLayoutStore);
    });
});

for (const numColumns of [1, 2]) {
    it(`excludes zero-size items from periodic estimates (${numColumns} columns)`, () => {
        const timer = captureTimeouts();
        const ctx = createLayoutStoreContext(1000);
        ctx.state.props.numColumns = numColumns;
        try {
            const store = syncLayoutStoreStructure(ctx)!;
            for (let index = 0; index < 4; index++) setLayoutStoreMeasuredSize(ctx, index, 0);
            expect(schedulePeriodicLayoutStoreEstimateFlush(ctx)).toBe(true);
            timer.callbacks.shift()!();
            expect(store.getEstimatedSize()).toBe(100);
            expect(store.getSize(0)).toBe(0);
            expect(store.getTotalSize()).toBe(99600 / numColumns);
            for (let index = 4; index < 8; index++) setLayoutStoreMeasuredSize(ctx, index, 120);
            expect(schedulePeriodicLayoutStoreEstimateFlush(ctx)).toBe(true);
            timer.callbacks.shift()!();
            expect(store.getEstimatedSize()).toBe(120);
            expect(store.getSize(0)).toBe(0);
        } finally {
            ctx.state.scheduledWork.dispose();
            timer.restore();
        }
    });
    it(`retains a positive fallback when rebuilding from zero-size measurements (${numColumns} columns)`, () => {
        const ctx = createLayoutStoreContext(1000);
        ctx.state.props.numColumns = numColumns;
        ctx.state.idCache = ["item-0", "item-1"];
        ctx.state.sizesKnown = new Map([
            ["item-0", 0],
            ["item-1", 0],
        ]);
        const store = rebuildLayoutStoreExact(ctx)!;
        expect(store.getEstimatedSize()).toBe(100);
        expect(store.getSize(0)).toBe(0);
        expect(store.getTotalSize()).toBe(99800 / numColumns);
        ctx.state.scheduledWork.dispose();
    });
}
