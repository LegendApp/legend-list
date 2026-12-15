import { calculateItemsInView } from "@/core/calculateItemsInView";
import { checkResetContainers } from "@/core/checkResetContainers";
import * as doScrollToModule from "@/core/doScrollTo";
import {
    maybeFlushInitialLayoutStoreEstimate,
    reconcileLayoutStoreDataChange,
    syncLayoutStoreStructure,
} from "@/core/layoutStoreLifecycle";
import { RowLayoutStore } from "@/core/RowLayoutStore";
import { scrollToEnd as followEnd } from "@/core/scrollToEnd";
import { updateItemSizes } from "@/core/updateItemSizes";
import { Platform } from "@/platform/Platform";
import { peek$, type StateContext, set$ } from "@/state/state";
import { normalizeMaintainScrollAtEnd } from "@/utils/normalizeMaintainScrollAtEnd";
import { normalizeMaintainVisibleContentPosition } from "@/utils/normalizeMaintainVisibleContentPosition";
import * as requestAdjustModule from "@/utils/requestAdjust";
import { describe, expect, it, mock, spyOn } from "bun:test";
import { checkStructuralDataChange } from "../../src/core/checkStructuralDataChange";
import { createMockContext } from "../__mocks__/createMockContext";
import { clearLayoutValues, countLayoutValues, setLayoutValue } from "../helpers/layoutStore";

interface TestItem {
    fixed?: number;
    id: string;
}

class CountingMap<K, V> extends Map<K, V> {
    getCount = 0;

    get(key: K) {
        this.getCount++;
        return super.get(key);
    }
}

function createDataChangeContext(
    data: TestItem[],
    options?: {
        cachedSizes?: Record<string, number>;
        estimatedItemSize?: number;
        fixedSizes?: boolean;
        hasReliableKeyExtractor?: boolean;
        knownSizes?: Record<string, number>;
        numColumns?: number;
        overrideItemLayout?: NonNullable<StateContext["state"]["props"]["overrideItemLayout"]>;
    },
) {
    const numColumns = options?.numColumns ?? 1;
    const ctx = createMockContext(
        {
            headerSize: 0,
            numColumns,
            numContainers: Math.max(1, Math.min(10, data.length)),
            readyToRender: true,
            stylePaddingTop: 0,
            totalSize: 0,
        },
        {
            didContainersLayout: true,
            isFirst: false,
            positions: [],
            props: {
                data,
                drawDistance: 0,
                estimatedItemSize: options?.estimatedItemSize ?? 100,
                getFixedItemSize: options?.fixedSizes ? (item: TestItem) => item.fixed : undefined,
                hasReliableKeyExtractor: options?.hasReliableKeyExtractor ?? true,
                keyExtractor: (item: TestItem) => item.id,
                numColumns,
                overrideItemLayout: options?.overrideItemLayout,
            },
            scroll: 0,
            scrollLength: 300,
            totalSize: 0,
        },
    );

    for (const [key, size] of Object.entries(options?.knownSizes ?? {})) {
        ctx.state.sizesKnown.set(key, size);
    }
    for (const [key, size] of Object.entries(options?.cachedSizes ?? {})) {
        ctx.state.sizes.set(key, size);
    }

    syncLayoutStoreStructure(ctx);
    return ctx;
}

function runDataChange(ctx: StateContext) {
    calculateItemsInView(ctx, { dataChanged: true });
    return ctx.state.totalSize;
}

function seedPreviousLayout(ctx: StateContext, data: TestItem[], itemSize: number) {
    const state = ctx.state;
    state.idCache.length = 0;
    state.indexByKey.clear();
    clearLayoutValues(state, "positions");
    for (let index = 0; index < data.length; index++) {
        const key = data[index].id;
        state.idCache[index] = key;
        state.indexByKey.set(key, index);
        setLayoutValue(state, "positions", index, index * itemSize);
        state.sizes.set(key, itemSize);
        state.sizesKnown.set(key, itemSize);
    }
}

function seedPreviousPrefixLayout(ctx: StateContext, data: TestItem[], sizesByKey: Record<string, number>) {
    const state = ctx.state;
    const store = state.layoutStoreRuntime?.store;
    state.idCache.length = 0;
    state.indexByKey.clear();
    store?.clearKnownSizes();
    for (let index = 0; index < data.length; index++) {
        const key = data[index].id;
        const size = sizesByKey[key];
        state.idCache[index] = key;
        state.indexByKey.set(key, index);
        state.sizes.set(key, size);
        state.sizesKnown.set(key, size);
        store?.setMeasuredSize(index, size);
    }
}

describe("dataChanged prefix reconciliation", () => {
    describe("total size matrix", () => {
        it("uses the current estimate when every size is unknown", () => {
            const ctx = createDataChangeContext([{ id: "a" }, { id: "b" }, { id: "c" }], {
                estimatedItemSize: 80,
            });

            expect(runDataChange(ctx)).toBe(240);
        });

        it("leaves unmaterialized known sizes estimate-backed instead of globally placing them", () => {
            const ctx = createDataChangeContext([{ id: "a" }, { id: "b" }, { id: "c" }], {
                estimatedItemSize: 25,
                knownSizes: {
                    a: 40,
                    b: 80,
                    c: 60,
                },
            });

            expect(runDataChange(ctx)).toBe(75);
            expect(ctx.state.indexByKey.size).toBe(3);
        });

        it("preserves materialized known sizes across append shapes", () => {
            const previousData = [{ id: "a" }, { id: "b" }];
            const nextData = [{ id: "a" }, { id: "b" }, { id: "c" }];
            const ctx = createDataChangeContext(nextData, {
                estimatedItemSize: 25,
                knownSizes: {
                    a: 40,
                    b: 80,
                    c: 60,
                },
            });
            seedPreviousPrefixLayout(ctx, previousData, {
                a: 40,
                b: 80,
            });

            expect(runDataChange(ctx)).toBe(180);
            expect(ctx.state.indexByKey.get("a")).toBe(0);
            expect(ctx.state.indexByKey.get("b")).toBe(1);
            expect(ctx.state.indexByKey.get("c")).toBe(2);
        });

        it("combines known sizes with estimates for unknown rows", () => {
            const ctx = createDataChangeContext([{ id: "a" }, { id: "b" }, { id: "c" }, { id: "d" }], {
                estimatedItemSize: 50,
                knownSizes: {
                    a: 25,
                    c: 75,
                },
            });

            expect(runDataChange(ctx)).toBe(200);
        });

        it("uses cached committed sizes without counting them as measured prefix samples", () => {
            const ctx = createDataChangeContext([{ id: "a" }, { id: "b" }], {
                cachedSizes: {
                    a: 30,
                    b: 70,
                },
                estimatedItemSize: 100,
            });

            expect(runDataChange(ctx)).toBe(200);
            expect(ctx.state.layoutStoreRuntime?.store.getMeasuredCount()).toBe(0);
        });

        it("uses fixed sizes for rows materialized by the viewport", () => {
            const ctx = createDataChangeContext([{ fixed: 10, id: "a" }, { id: "b" }, { fixed: 30, id: "c" }], {
                estimatedItemSize: 50,
                fixedSizes: true,
            });

            expect(runDataChange(ctx)).toBe(90);
            expect(ctx.state.layoutStoreRuntime?.store.getEstimatedSize()).toBe(50);
            expect(ctx.state.sizesKnown.get("a")).toBeUndefined();
            expect(ctx.state.sizesKnown.get("c")).toBeUndefined();
        });

        it("does not let unmaterialized removed known keys contribute to total size", () => {
            const ctx = createDataChangeContext([{ id: "a" }, { id: "c" }], {
                estimatedItemSize: 100,
                knownSizes: {
                    a: 40,
                    b: 80,
                    c: 60,
                },
            });

            expect(runDataChange(ctx)).toBe(200);
        });

        it("moves materialized known sizes with keys after reorder", () => {
            const previousData = [{ id: "a" }, { id: "b" }, { id: "c" }];
            const nextData = [{ id: "c" }, { id: "a" }, { id: "b" }];
            const ctx = createDataChangeContext(nextData, {
                estimatedItemSize: 100,
                knownSizes: {
                    a: 40,
                    b: 80,
                    c: 60,
                },
            });
            seedPreviousPrefixLayout(ctx, previousData, {
                a: 40,
                b: 80,
                c: 60,
            });

            runDataChange(ctx);

            expect(ctx.state.totalSize).toBe(180);
            expect(ctx.state.indexByKey.get("c")).toBe(0);
            expect(ctx.state.indexByKey.get("a")).toBe(1);
            expect(ctx.state.indexByKey.get("b")).toBe(2);
            expect(ctx.state.sizesKnown.get("c")).toBe(60);
            expect(ctx.state.sizesKnown.get("a")).toBe(40);
            expect(ctx.state.sizesKnown.get("b")).toBe(80);
        });

        it("combines materialized fixed sizes with estimates for dynamic rows", () => {
            const ctx = createDataChangeContext([{ fixed: 15, id: "x" }, { id: "a" }, { id: "b" }, { id: "y" }], {
                estimatedItemSize: 25,
                fixedSizes: true,
                knownSizes: {
                    a: 40,
                    b: 80,
                },
            });

            expect(runDataChange(ctx)).toBe(90);
            expect(ctx.state.layoutStoreRuntime?.store.getEstimatedSize()).toBe(25);
        });

        it("uses the updated estimate for unknown rows without double-counting known rows", () => {
            const ctx = createDataChangeContext([{ id: "a" }], {
                estimatedItemSize: 40,
                knownSizes: {
                    a: 10,
                },
            });
            ctx.state.props.data = [{ id: "a" }, { id: "b" }, { id: "c" }];
            ctx.state.props.estimatedItemSize = 70;
            syncLayoutStoreStructure(ctx);

            expect(runDataChange(ctx)).toBe(210);
        });
    });

    describe("appending while following the end", () => {
        // A chat window: fixed photo rows and unmeasured text rows above measured rows on screen.
        function createChatContext(following: boolean) {
            const data: TestItem[] = Array.from({ length: 50 }, (_, index) =>
                (index < 40 && index % 2 === 0) || index === 45 ? { fixed: 200, id: `${index}` } : { id: `${index}` },
            );
            const ctx = createDataChangeContext(data, { estimatedItemSize: 100, fixedSizes: true });
            const store = ctx.state.layoutStoreRuntime!.store;
            for (let index = 40; index < 50; index++) {
                ctx.state.idCache[index] = `${index}`;
                ctx.state.indexByKey.set(`${index}`, index);
                if (index !== 45) {
                    ctx.state.sizesKnown.set(`${index}`, 60);
                    store.setMeasuredSize(index, 60);
                }
            }
            ctx.state.startNoBuffer = 40;
            ctx.state.endNoBuffer = 49;
            ctx.state.props.maintainScrollAtEnd = normalizeMaintainScrollAtEnd(true);
            ctx.state.props.maintainVisibleContentPosition = normalizeMaintainVisibleContentPosition(true);
            ctx.state.didFinishInitialScroll = true;
            set$(ctx, "isFollowingEnd", following);
            return { ctx, data, store };
        }

        function append(ctx: StateContext, data: TestItem[]) {
            ctx.state.previousData = data;
            ctx.state.props.data = [...data, { id: "50" }];
            calculateItemsInView(ctx, { dataChanged: true, doMVCP: true });
        }

        it("moves no rows above the viewport", () => {
            const { ctx, data, store } = createChatContext(true);
            const doScrollTo = spyOn(doScrollToModule, "doScrollTo").mockImplementation(() => {});
            try {
                followEnd(ctx);
                ctx.state.scrollingTo = undefined;
                expect(maybeFlushInitialLayoutStoreEstimate(ctx)).toBe(true);
                // Distant rows stay at the measured estimate until prepared.
                expect(store.getOffset(40)).toBe(40 * 60);
                ctx.state.scroll = store.getTotalSize() - ctx.state.scrollLength;

                append(ctx, data);
                expect(store.getOffset(40)).toBe(40 * 60);
                expect(maybeFlushInitialLayoutStoreEstimate(ctx)).toBe(false);

                const totalSize = ctx.state.totalSize;
                followEnd(ctx);
                expect(ctx.state.totalSize).toBe(totalSize);
            } finally {
                doScrollTo.mockRestore();
                ctx.state.scheduledWork.dispose();
            }
        });

        it("leaves the follow nothing to grow on the first append", () => {
            const { ctx, data } = createChatContext(true);
            const doScrollTo = spyOn(doScrollToModule, "doScrollTo").mockImplementation(() => {});
            try {
                append(ctx, data);
                const totalSize = ctx.state.totalSize;
                followEnd(ctx);
                expect(ctx.state.totalSize).toBe(totalSize);
            } finally {
                doScrollTo.mockRestore();
                ctx.state.scheduledWork.dispose();
            }
        });

        for (const change of [
            "an append while scrolled away",
            "an append before the initial scroll finishes",
            "an edit that append mode won't follow",
        ] as const) {
            it(`leaves the fixed prefix unresolved after ${change}`, () => {
                const isEdit = change === "an edit that append mode won't follow";
                const { ctx, data } = createChatContext(change !== "an append while scrolled away");
                const doScrollTo = spyOn(doScrollToModule, "doScrollTo").mockImplementation(() => {});
                try {
                    followEnd(ctx);
                    ctx.state.scrollingTo = undefined;
                    const getFixedItemSize = mock((item: TestItem) => item.fixed);
                    ctx.state.props.getFixedItemSize = getFixedItemSize;
                    ctx.state.didFinishInitialScroll = change !== "an append before the initial scroll finishes";

                    if (isEdit) {
                        // The mock props normalize the raw option.
                        Object.assign(ctx.state.props, { maintainScrollAtEnd: { on: { dataAppend: true } } });
                        ctx.state.previousData = data;
                        ctx.state.props.data = [...data.slice(0, -1), { id: "49" }];
                        calculateItemsInView(ctx, { dataChanged: true, doMVCP: true });
                    } else {
                        append(ctx, data);
                    }
                    expect(getFixedItemSize.mock.calls.length).toBeLessThan(20);
                } finally {
                    doScrollTo.mockRestore();
                    ctx.state.scheduledWork.dispose();
                }
            });
        }
    });

    describe("current keyed data-change behavior", () => {
        for (const shape of ["prepend and append", "two inserts", "insert and delete"] as const) {
            for (const numColumns of [1, 2]) {
                it(`retains measured keys and the MVCP anchor after ${shape} with ${numColumns} columns`, () => {
                    const previousData = Array.from({ length: 200 }, (_, index) => ({ id: `item-${index}` }));
                    const nextData = [...previousData];
                    nextData.splice(0, 0, { id: "new-start" });
                    if (shape === "prepend and append") nextData.push({ id: "new-end" });
                    else if (shape === "two inserts") nextData.splice(80, 0, { id: "new-middle" });
                    else nextData.splice(80, 1);
                    const ctx = createDataChangeContext(nextData, { estimatedItemSize: 50, numColumns });
                    seedPreviousPrefixLayout(
                        ctx,
                        previousData,
                        Object.fromEntries(
                            previousData.map(({ id }, index) => [
                                id,
                                index === 40 ? 80 : index === 50 ? 160 : index === 100 ? 60 : 100,
                            ]),
                        ),
                    );
                    ctx.state.idCache = [];
                    for (const index of [40, 50, 100]) ctx.state.idCache[index] = previousData[index].id;
                    ctx.state.previousData = previousData;
                    ctx.state.scroll = numColumns === 1 ? 5000 : 2500;
                    ctx.state.idsInView = ["item-50"];
                    ctx.state.props.horizontal = numColumns === 1;
                    ctx.state.props.maintainVisibleContentPosition = normalizeMaintainVisibleContentPosition(true);
                    const adjust = spyOn(requestAdjustModule, "requestAdjust");
                    try {
                        calculateItemsInView(ctx, { dataChanged: true, doMVCP: true });
                        const store = ctx.state.layoutStoreRuntime!.store;
                        expect(ctx.state.indexByKey.get("item-50")).toBe(51);
                        expect(store.getSize(51)).toBe(160);
                        expect(store.getMeasuredCount()).toBe(3);
                        expect(store.getEstimatedSize()).toBe(100);
                        if (numColumns === 1) expect(adjust).toHaveBeenCalledWith(ctx, 100, "data");
                        else expect(store.getOffset(51)).toBe(2500);
                    } finally {
                        adjust.mockRestore();
                        ctx.state.scheduledWork.dispose();
                    }
                });
            }
        }

        it("adjusts MVCP from the old keyed anchor position to the rebuilt keyed position", () => {
            const previousData = [{ id: "a" }, { id: "b" }, { id: "c" }];
            const nextData = [{ id: "x" }, { id: "a" }, { id: "b" }, { id: "c" }];
            const ctx = createDataChangeContext(nextData, {
                estimatedItemSize: 100,
                knownSizes: {
                    a: 100,
                    b: 100,
                    c: 100,
                    x: 100,
                },
            });
            seedPreviousLayout(ctx, previousData, 100);
            ctx.state.didContainersLayout = true;
            ctx.state.idsInView = ["b"];
            ctx.state.props.maintainVisibleContentPosition = normalizeMaintainVisibleContentPosition(true);
            const requestAdjustSpy = spyOn(requestAdjustModule, "requestAdjust");

            try {
                calculateItemsInView(ctx, { dataChanged: true, doMVCP: true });

                expect(requestAdjustSpy).toHaveBeenCalledWith(ctx, 100, "data");
                expect(ctx.state.indexByKey.get("b")).toBe(2);
            } finally {
                requestAdjustSpy.mockRestore();
            }
        });

        it("adjusts MVCP from old prefix offsets to rebuilt prefix offsets after prepend", () => {
            const previousData = [{ id: "a" }, { id: "b" }, { id: "c" }];
            const nextData = [{ id: "x" }, { id: "a" }, { id: "b" }, { id: "c" }];
            const sizesByKey = {
                a: 40,
                b: 70,
                c: 30,
                x: 25,
            };
            const ctx = createDataChangeContext(nextData, {
                estimatedItemSize: 100,
                knownSizes: sizesByKey,
            });
            seedPreviousPrefixLayout(ctx, previousData, sizesByKey);
            ctx.state.didContainersLayout = true;
            ctx.state.idsInView = ["b"];
            ctx.state.props.maintainVisibleContentPosition = normalizeMaintainVisibleContentPosition(true);
            const requestAdjustSpy = spyOn(requestAdjustModule, "requestAdjust");

            try {
                calculateItemsInView(ctx, { dataChanged: true, doMVCP: true });

                expect(requestAdjustSpy).toHaveBeenCalledWith(ctx, 25, "data");
                expect(ctx.state.indexByKey.get("b")).toBe(2);
                expect(ctx.state.layoutStoreRuntime?.store.getOffset(2)).toBe(65);
                expect(countLayoutValues(ctx.state, "positions")).toBe(0);
            } finally {
                requestAdjustSpy.mockRestore();
            }
        });

        it("uses the next surviving visible anchor when the first MVCP anchor was removed", () => {
            const previousData = [{ id: "a" }, { id: "b" }, { id: "c" }];
            const nextData = [{ id: "a" }, { id: "c" }, { id: "d" }];
            const sizesByKey = {
                a: 40,
                b: 70,
                c: 30,
                d: 50,
            };
            const ctx = createDataChangeContext(nextData, {
                estimatedItemSize: 100,
                knownSizes: sizesByKey,
            });
            seedPreviousPrefixLayout(ctx, previousData, sizesByKey);
            ctx.state.didContainersLayout = true;
            ctx.state.idsInView = ["b", "c"];
            ctx.state.scrollLength = 50;
            set$(ctx, "totalSize", 140);
            ctx.state.props.maintainVisibleContentPosition = normalizeMaintainVisibleContentPosition(true);
            const requestAdjustSpy = spyOn(requestAdjustModule, "requestAdjust");

            try {
                calculateItemsInView(ctx, { dataChanged: true, doMVCP: true });

                expect(requestAdjustSpy).toHaveBeenCalledWith(ctx, -70, "data");
                expect(ctx.state.indexByKey.get("b")).toBeUndefined();
                expect(ctx.state.indexByKey.get("c")).toBe(1);
                expect(ctx.state.layoutStoreRuntime?.store.getOffset(1)).toBe(40);
                expect(countLayoutValues(ctx.state, "positions")).toBe(0);
            } finally {
                requestAdjustSpy.mockRestore();
            }
        });

        it("removes disappeared mounted keys while preserving still-mounted keyed containers", () => {
            const previousData = [{ id: "a" }, { id: "b" }, { id: "c" }];
            const nextData = [{ id: "a" }, { id: "c" }, { id: "d" }];
            const ctx = createDataChangeContext(nextData, {
                estimatedItemSize: 100,
                knownSizes: {
                    a: 100,
                    b: 100,
                    c: 100,
                    d: 100,
                },
            });
            seedPreviousLayout(ctx, previousData, 100);
            ctx.values.set("numContainers", 3);
            for (let index = 0; index < previousData.length; index++) {
                const key = previousData[index].id;
                ctx.state.containerItemKeys.set(key, index);
                set$(ctx, `containerItemKey${index}`, key);
                set$(ctx, `containerItemData${index}`, previousData[index]);
            }

            calculateItemsInView(ctx, { dataChanged: true });

            expect(ctx.state.containerItemKeys.get("b")).toBeUndefined();
            expect(ctx.state.containerItemKeys.get("c")).toBe(2);
            expect(peek$(ctx, "containerItemKey2")).toBe("c");
            expect(peek$(ctx, "containerItemKey1")).not.toBe("b");
        });

        it("preserves same-key known and cached size entries across a keyed replacement", () => {
            const ctx = createDataChangeContext([{ id: "a" }], {
                cachedSizes: {
                    a: 111,
                },
                estimatedItemSize: 100,
                knownSizes: {
                    a: 123,
                },
            });
            ctx.state.idCache[0] = "a";

            runDataChange(ctx);

            expect(ctx.state.totalSize).toBe(123);
            expect(ctx.state.sizesKnown.get("a")).toBe(123);
            expect(ctx.state.sizes.get("a")).toBe(111);
            expect(ctx.state.layoutStoreRuntime?.store.getSize(0)).toBe(123);
        });
    });

    describe("store reconciliation boundaries", () => {
        it("retains index-keyed measurements after an append", () => {
            const previousData = [{ id: "a" }, { id: "b" }];
            const ctx = createDataChangeContext([...previousData, { id: "c" }], {
                estimatedItemSize: 100,
                hasReliableKeyExtractor: false,
            });
            ctx.state.props.keyExtractor = (_item: TestItem, index: number) => String(index);
            ctx.state.previousData = previousData;
            ctx.state.idCache[0] = "0";
            ctx.state.sizesKnown.set("0", 25);
            // LegendList clears the transient cache before a no-keyExtractor data change.
            ctx.state.sizes.clear();

            runDataChange(ctx);

            const store = ctx.state.layoutStoreRuntime!.store;
            expect(store.getTotalSize()).toBe(225);
            expect(store.getSize(0)).toBe(25);
            expect(store.getMeasuredCount()).toBe(1);
            expect(ctx.state.sizesKnown.get("0")).toBe(25);
            expect(ctx.state.sizes.size).toBe(0);
            expect(countLayoutValues(ctx.state, "positions")).toBe(0);
        });

        it("shrinks index-keyed data without scanning unmaterialized keys", () => {
            const previousData = Array.from({ length: 1000 }, (_, index) => ({ id: String(index) }));
            const ctx = createDataChangeContext(previousData.slice(0, 500), {
                hasReliableKeyExtractor: false,
            });
            ctx.state.props.keyExtractor = (_item: TestItem, index: number) => String(index);
            ctx.state.previousData = previousData;
            ctx.state.idCache[3] = "3";
            ctx.state.idCache[900] = "900";
            ctx.state.sizesKnown.set("3", 45);
            ctx.state.sizesKnown.set("900", 60);
            const getKey = spyOn(ctx.state.indexedData, "getKey");
            try {
                expect(reconcileLayoutStoreDataChange(ctx)).toBe(true);
                const store = ctx.state.layoutStoreRuntime!.store;
                expect(store.length).toBe(500);
                expect(store.getSize(3)).toBe(45);
                expect(store.getMeasuredCount()).toBe(1);
                expect(getKey).not.toHaveBeenCalled();
            } finally {
                getKey.mockRestore();
            }
        });

        it("keeps an unchanged native measurement exact after an index-keyed append", () => {
            const previousOS = Platform.OS;
            Platform.OS = "ios";
            try {
                const previousData = [{ id: "a" }];
                const ctx = createDataChangeContext([...previousData, { id: "b" }], {
                    hasReliableKeyExtractor: false,
                });
                ctx.state.props.keyExtractor = (_item: TestItem, index: number) => String(index);
                ctx.state.previousData = previousData;
                ctx.state.idCache[0] = "0";
                ctx.state.sizesKnown.set("0", 25);
                runDataChange(ctx);
                updateItemSizes(ctx, { itemKey: "0", size: { height: 25, width: 320 } });
                expect(ctx.state.layoutStoreRuntime!.store.getSize(0)).toBe(25);
                expect(ctx.state.layoutStoreRuntime!.store.getMeasuredCount()).toBe(1);
                expect(ctx.state.sizesKnown.get("0")).toBe(25);
            } finally {
                Platform.OS = previousOS;
            }
        });

        it("keeps row layout active for multi-column data changes", () => {
            const ctx = createDataChangeContext([{ id: "a" }, { id: "b" }, { id: "c" }, { id: "d" }], {
                estimatedItemSize: 50,
                numColumns: 2,
            });

            runDataChange(ctx);

            const store = ctx.state.layoutStoreRuntime?.store;
            expect(store).toBeInstanceOf(RowLayoutStore);
            expect(store?.getTotalSize()).toBe(100);
            expect(countLayoutValues(ctx.state, "positions")).toBe(0);
            expect(Array.from({ length: 4 }, (_, index) => (store as RowLayoutStore).getColumn(index))).toEqual([
                1, 2, 1, 2,
            ]);
        });

        it("keeps row layout active for overrideItemLayout data changes", () => {
            const ctx = createDataChangeContext([{ id: "a" }, { id: "b" }, { id: "c" }], {
                estimatedItemSize: 60,
                numColumns: 2,
                overrideItemLayout: (layout, _item, index) => {
                    layout.span = index === 0 ? 2 : 1;
                },
            });

            runDataChange(ctx);

            const store = ctx.state.layoutStoreRuntime?.store;
            expect(store).toBeInstanceOf(RowLayoutStore);
            expect(store?.getTotalSize()).toBe(120);
            expect(countLayoutValues(ctx.state, "positions")).toBe(0);
            expect(Array.from({ length: 3 }, (_, index) => (store as RowLayoutStore).getSpan(index))).toEqual([
                2, 1, 1,
            ]);
        });
    });

    describe("dense position regression coverage", () => {
        it("preserves appended known-size totals through store reconciliation", () => {
            const previousData = [{ id: "a" }, { id: "b" }];
            const ctx = createDataChangeContext([{ id: "a" }, { id: "b" }, { id: "c" }], {
                estimatedItemSize: 25,
                knownSizes: {
                    a: 40,
                    b: 80,
                    c: 60,
                },
            });
            seedPreviousPrefixLayout(ctx, previousData, {
                a: 40,
                b: 80,
            });

            try {
                expect(runDataChange(ctx)).toBe(180);

                expect(countLayoutValues(ctx.state, "positions")).toBe(0);
            } finally {
            }
        });

        it("preserves a prepended MVCP anchor through store reconciliation", () => {
            const previousData = [{ id: "a" }, { id: "b" }, { id: "c" }];
            const nextData = [{ id: "x" }, { id: "a" }, { id: "b" }, { id: "c" }];
            const sizesByKey = {
                a: 40,
                b: 70,
                c: 30,
                x: 25,
            };
            const ctx = createDataChangeContext(nextData, {
                estimatedItemSize: 100,
                knownSizes: sizesByKey,
            });
            seedPreviousPrefixLayout(ctx, previousData, sizesByKey);
            ctx.state.didContainersLayout = true;
            ctx.state.idsInView = ["b"];
            ctx.state.props.maintainVisibleContentPosition = normalizeMaintainVisibleContentPosition(true);
            const requestAdjustSpy = spyOn(requestAdjustModule, "requestAdjust");

            try {
                calculateItemsInView(ctx, { dataChanged: true, doMVCP: true });

                expect(requestAdjustSpy).toHaveBeenCalledWith(ctx, 25, "data");
                expect(countLayoutValues(ctx.state, "positions")).toBe(0);
            } finally {
                requestAdjustSpy.mockRestore();
            }
        });

        it("syncs snap offsets from prefix offsets after data changes", () => {
            const ctx = createDataChangeContext([{ id: "a" }, { id: "b" }, { id: "c" }], {
                knownSizes: {
                    a: 40,
                    b: 60,
                    c: 80,
                },
            });
            ctx.state.props.snapToIndices = [0, 2];

            try {
                runDataChange(ctx);

                expect(peek$(ctx, "snapToOffsets")).toEqual([0, 200]);
                expect(countLayoutValues(ctx.state, "positions")).toBe(0);
            } finally {
            }
        });

        it("resets duplicate-key data changes to fresh prefix estimates", () => {
            const previousData = [{ id: "a" }, { id: "b" }, { id: "c" }];
            const ctx = createDataChangeContext([{ id: "a" }, { id: "a" }, { id: "b" }], {
                estimatedItemSize: 50,
                knownSizes: {
                    a: 25,
                    b: 75,
                },
            });
            seedPreviousPrefixLayout(ctx, previousData, {
                a: 25,
                b: 75,
                c: 50,
            });

            try {
                runDataChange(ctx);

                expect(ctx.state.layoutStoreRuntime?.store).toBeDefined();
                expect(ctx.state.layoutStoreRuntime?.store.getMeasuredCount()).toBe(0);
                expect(ctx.state.layoutStoreRuntime?.store.getTotalSize()).toBe(150);
                expect(ctx.state.sizesKnown.size).toBe(0);
                expect(countLayoutValues(ctx.state, "positions")).toBe(0);
            } finally {
            }
        });

        it("keeps maintainScrollAtEnd on the prefix data-change path with preserved known sizes", async () => {
            const previousData = [{ id: "a" }, { id: "b" }];
            const nextData = [{ id: "a" }, { id: "b" }, { id: "c" }];
            const ctx = createDataChangeContext(nextData, {
                knownSizes: {
                    a: 40,
                    b: 60,
                    c: 120,
                },
            });
            seedPreviousPrefixLayout(ctx, previousData, {
                a: 40,
                b: 60,
                c: 120,
            });
            const scrollToEnd = mock(() => {});
            ctx.state.previousData = previousData;
            ctx.state.didContainersLayout = true;
            ctx.state.didFinishInitialScroll = true;
            ctx.state.props.maintainScrollAtEnd = { animated: false, onDataChange: true };
            ctx.scrollToEnd = scrollToEnd;
            ctx.state.refScroller = {
                current: {
                    scrollToEnd,
                },
            } as StateContext["state"]["refScroller"];
            ctx.values.set("isWithinMaintainScrollAtEndThreshold", true);

            try {
                checkResetContainers(ctx, nextData);
                await new Promise((resolve) => setTimeout(resolve, 0));

                expect(countLayoutValues(ctx.state, "positions")).toBe(0);
                expect(ctx.state.totalSize).toBe(150);
                expect(scrollToEnd).toHaveBeenCalledWith({ animated: false });
                expect(ctx.state.isEndReached).not.toBe(false);
            } finally {
            }
        });

        it("reuses previous same-index keys proved during structural comparison", () => {
            const itemA = { id: "a" };
            const itemBOld = { id: "b", version: 1 };
            const itemBNew = { id: "b", version: 2 };
            const itemC = { id: "c" };
            const itemD = { id: "d" };
            const previousData = [itemA, itemBOld, itemC];
            const nextData = [itemA, itemBNew, itemC, itemD];
            const ctx = createDataChangeContext(nextData, {
                knownSizes: {
                    a: 40,
                    b: 60,
                    c: 80,
                    d: 100,
                },
            });
            seedPreviousPrefixLayout(ctx, previousData, {
                a: 40,
                b: 60,
                c: 80,
                d: 100,
            });
            ctx.state.previousData = previousData;
            ctx.state.pendingDataComparison = {
                byIndex: [undefined, 2],
                nextData,
                previousData,
            };
            let keyExtractorCalls = 0;
            ctx.state.props.keyExtractor = (item: TestItem) => {
                keyExtractorCalls++;
                return item.id;
            };

            calculateItemsInView(ctx, { dataChanged: true });

            expect(keyExtractorCalls).toBe(1);
            expect(ctx.state.indexByKey).toEqual(
                new Map([
                    ["a", 0],
                    ["b", 1],
                    ["c", 2],
                    ["d", 3],
                ]),
            );
            expect(countLayoutValues(ctx.state, "positions")).toBe(0);
        });

        it("recomputes same-index keys when the key extractor changed during data reconciliation", () => {
            const itemA = { id: "a" };
            const itemBOld = { id: "b", version: 1 };
            const itemBNew = { id: "b", version: 2 };
            const itemC = { id: "c" };
            const previousData = [itemA, itemBOld, itemC];
            const nextData = [itemA, itemBNew, itemC];
            const ctx = createDataChangeContext(nextData, {
                estimatedItemSize: 50,
            });
            const store = ctx.state.layoutStoreRuntime?.store;

            ctx.state.idCache.length = 0;
            ctx.state.indexByKey.clear();
            for (let index = 0; index < previousData.length; index++) {
                const key = `old-${previousData[index].id}`;
                const size = (index + 1) * 20;
                ctx.state.idCache[index] = key;
                ctx.state.indexByKey.set(key, index);
                ctx.state.sizes.set(key, size);
                ctx.state.sizesKnown.set(key, size);
                store?.setMeasuredSize(index, size);
            }
            ctx.state.previousData = previousData;
            ctx.state.pendingDataComparison = {
                byIndex: [undefined, 2],
                nextData,
                previousData,
            };
            ctx.state.dataChangeKeyExtractorChanged = true;
            ctx.state.props.keyExtractor = (item: TestItem) => `new-${item.id}`;

            calculateItemsInView(ctx, { dataChanged: true });

            expect(ctx.state.idCache.slice(0, 3)).toEqual(["new-a", "new-b", "new-c"]);
            expect(ctx.state.indexByKey.get("new-a")).toBe(0);
            expect(ctx.state.indexByKey.get("new-b")).toBe(1);
            expect(ctx.state.indexByKey.get("new-c")).toBe(2);
            expect(ctx.state.indexByKey.get("old-a")).toBeUndefined();
            expect(ctx.state.indexByKey.get("old-b")).toBeUndefined();
            expect(ctx.state.indexByKey.get("old-c")).toBeUndefined();
            expect(countLayoutValues(ctx.state, "positions")).toBe(0);
        });
    });

    describe("prefix reconciliation helper", () => {
        it("rebuilds sparse materialized identity and seeds known and cached sizes without probing fixed sizes", () => {
            const ctx = createDataChangeContext(
                [{ fixed: 20, id: "a" }, { id: "b" }, { fixed: 30, id: "c" }, { id: "d" }],
                {
                    cachedSizes: {
                        d: 90,
                    },
                    estimatedItemSize: 50,
                    fixedSizes: true,
                    knownSizes: {
                        b: 80,
                    },
                },
            );
            const getFixedItemSize = mock((item: TestItem) => item.fixed);
            ctx.state.props.getFixedItemSize = getFixedItemSize;
            ctx.state.idCache[1] = "b";
            ctx.state.idCache[3] = "d";

            const didReconcile = reconcileLayoutStoreDataChange(ctx);

            expect(didReconcile).toBe(true);
            expect(ctx.state.indexByKey).toEqual(
                new Map([
                    ["b", 1],
                    ["d", 3],
                ]),
            );
            expect(ctx.state.layoutStoreRuntime?.store.getTotalSize()).toBe(270);
            expect(ctx.state.layoutStoreRuntime?.store.getMeasuredCount()).toBe(1);
            expect(ctx.state.sizesKnown.get("a")).toBeUndefined();
            expect(ctx.state.sizesKnown.get("b")).toBe(80);
            expect(ctx.state.sizesKnown.get("c")).toBeUndefined();
            expect(ctx.state.sizes.get("d")).toBe(90);
            expect(getFixedItemSize).not.toHaveBeenCalled();
            expect(countLayoutValues(ctx.state, "positions")).toBe(0);
        });

        it("retains sparse fixed sizes across an append without reading the gaps", () => {
            const previous: TestItem[] = [];
            previous[80_000] = { fixed: 70, id: "tail" };
            const next = previous.slice();
            next.push({ id: "new" });
            let reads = 0;
            const ctx = createDataChangeContext(
                new Proxy(next, {
                    get(data, key, receiver) {
                        if (key !== "length") reads++;
                        return Reflect.get(data, key, receiver);
                    },
                }),
                { fixedSizes: true },
            );
            const store = ctx.state.layoutStoreRuntime!.store;
            ctx.state.previousData = previous;
            store.setMeasuredSize(80_000, 70);
            expect(reconcileLayoutStoreDataChange(ctx)).toBe(true);
            expect(store.getSize(80_000)).toBe(70);
            expect(reads).toBeLessThan(10);
        });

        for (const numColumns of [1, 2]) {
            it(`preserves resolved positions through edits to a visited tail in ${numColumns} columns`, () => {
                const previous = Array.from({ length: 10 }, (_, i) => ({ fixed: i % 2 ? 70 : 50, id: String(i) }));
                const next = previous.slice(0, -2);
                const ctx = createDataChangeContext(next, { estimatedItemSize: 40, fixedSizes: true, numColumns });
                ctx.state.previousData = previous;
                ctx.state.idCache[8] = "8";
                ctx.state.indexByKey.set("8", 8);
                const store = ctx.state.layoutStoreRuntime!.store;
                for (let i = 0; i < 8; i++) store.setMeasuredSize(i, previous[i].fixed);
                const before = store.getOffset(6);
                expect(reconcileLayoutStoreDataChange(ctx)).toBe(true);
                expect(store.getOffset(6)).toBe(before);
                expect(store.getMeasuredCount()).toBe(8);
                expect(ctx.state.indexByKey.has("8")).toBe(false);
            });
        }

        it("preserves a sparse seek when an inline extractor returns the same retained keys after a trim", () => {
            const before = Array.from({ length: 12 }, (_, i) => ({ id: String(i) }));
            const ctx = createDataChangeContext(before.slice(0, 10), { estimatedItemSize: 25, fixedSizes: true });
            const { state } = ctx;
            state.previousData = before;
            state.dataChangeKeyExtractorChanged = true;
            state.idCache[0] = "0";
            state.idCache[11] = "11";
            const store = state.layoutStoreRuntime!.store;
            store.setMeasuredSize(4, 80);
            expect(reconcileLayoutStoreDataChange(ctx)).toBe(true);
            expect(store.getSize(4)).toBe(80);
            expect(state.indexByKey.get("0")).toBe(0);
            expect(state.indexByKey.has("11")).toBe(false);
        });

        for (const numColumns of [1, 2]) {
            it(`uses the resolved prefix for a bulk rebuild with ${numColumns} columns`, () => {
                const before = Array.from({ length: 2000 }, (_, i) => ({ fixed: i % 2 ? 50 : 70, id: String(i) }));
                const data = before.map((item) => ({ ...item }));
                const ctx = createDataChangeContext(data, { estimatedItemSize: 30, fixedSizes: true, numColumns });
                const { state } = ctx;
                state.previousData = before;
                state.startNoBuffer = 1900;
                state.idCache[1900] = "1900";
                const store = state.layoutStoreRuntime!.store;
                for (let i = 0; i <= 1900; i++) store.setMeasuredSize(i, before[i].fixed);
                const top = store.getOffset(1900);
                const resolve = mock((item: TestItem) => item.fixed);
                state.props.getFixedItemSize = resolve;
                expect(reconcileLayoutStoreDataChange(ctx)).toBe(true);
                expect(store.getOffset(1900)).toBe(top);
                expect(resolve).not.toHaveBeenCalled();
                expect(store.findFirstUnmeasuredIndex()).toBe(0);
            });
        }

        for (const numColumns of [1, 2]) {
            it(`refreshes a visited fixed height above the viewport with ${numColumns} columns`, () => {
                const before = Array.from({ length: 100 }, (_, index) => ({ fixed: 50, id: String(index) }));
                const data = before.slice();
                data[10] = { fixed: 100, id: "10" };
                const ctx = createDataChangeContext(data, { estimatedItemSize: 30, fixedSizes: true, numColumns });
                const { state } = ctx;
                state.previousData = before;
                state.startNoBuffer = 80;
                state.fixedItemSizeKeys = new Set(["10"]);
                state.idCache[10] = "10";
                state.indexByKey.set("10", 10);
                state.sizesKnown.set("10", 50);
                state.sizes.set("10", 50);
                const store = state.layoutStoreRuntime!.store;
                for (const i of [5, 10, 11, 60, 80]) store.setMeasuredSize(i, 50);
                const previousOffset = store.getOffset(80);
                const resolve = mock((item: TestItem) => item.fixed);
                state.props.getFixedItemSize = resolve;
                expect(reconcileLayoutStoreDataChange(ctx)).toBe(true);
                expect(resolve.mock.calls.map(([item]) => item.id)).toEqual(["10"]);
                expect(state.sizesKnown.get("10")).toBe(100);
                expect(store.getSize(10)).toBe(100);
                expect(store.getOffset(80)).toBe(previousOffset + 50);
                expect(store.getMeasuredCount()).toBe(5);
            });
        }

        it("resolves an unkeyed changed prefix row without reading across gaps", () => {
            const before = Array.from({ length: 100 }, (_, index) => ({ fixed: 50, id: String(index) }));
            const data = before.slice();
            data[2] = { ...before[2] };
            data[40] = { fixed: 70, id: "40" };
            const ctx = createDataChangeContext(data, { estimatedItemSize: 30, fixedSizes: true });
            const { state } = ctx;
            state.previousData = before;
            state.startNoBuffer = 80;
            state.idCache[80] = "80";
            state.indexByKey.set("80", 80);
            const store = state.layoutStoreRuntime!.store;
            for (const i of [2, 25, 80]) store.setMeasuredSize(i, 50);
            const previousOffset = store.getOffset(80);
            const resolve = mock((item: TestItem) => item.fixed);
            state.props.getFixedItemSize = resolve;
            expect(reconcileLayoutStoreDataChange(ctx)).toBe(true);
            expect(resolve.mock.calls.map(([item]) => item.id)).toEqual(["2"]);
            expect(store.getOffset(80)).toBe(previousOffset);
            expect(store.getMeasuredCount()).toBe(3);
        });

        it("forgets the old fixed result when an item moves to a dynamic index", () => {
            const a = { fixed: 70, id: "a" };
            const b = { id: "b" };
            const ctx = createDataChangeContext([b, a], { estimatedItemSize: 40, fixedSizes: true });
            const { state } = ctx;
            state.props.getFixedItemSize = (item: TestItem, index: number) => (index === 0 ? item.fixed : undefined);
            state.previousData = [a, b];
            state.fixedItemSizeKeys = new Set(["a"]);
            state.startNoBuffer = 0;
            seedPreviousPrefixLayout(ctx, [a, b], { a: 70, b: 60 });
            expect(reconcileLayoutStoreDataChange(ctx)).toBe(true);
            expect(state.sizesKnown.has("a")).toBe(false);
            expect(state.sizes.has("a")).toBe(false);
            expect(state.sizesKnown.get("b")).toBe(60);
            expect(state.layoutStoreRuntime!.store.getSize(0)).toBe(60);
            expect(state.layoutStoreRuntime!.store.getSize(1)).toBe(40);
        });

        it("invalidates only changed fixed inputs between unresolved gaps", () => {
            const previous = Array.from({ length: 30 }, (_, index) => ({ fixed: 30 + index, id: String(index) }));
            const changed = previous.slice();
            changed[8] = { fixed: 75, id: "x" };
            const ctx = createDataChangeContext(changed, { estimatedItemSize: 20, fixedSizes: true });
            ctx.state.previousData = previous;
            ctx.state.idCache[20] = "20";
            const store = ctx.state.layoutStoreRuntime!.store;
            for (const i of [1, 8, 17, 23]) store.setMeasuredSize(i, previous[i].fixed);
            expect(reconcileLayoutStoreDataChange(ctx)).toBe(true);
            expect(store.getSize(1)).toBe(31);
            expect(store.getSize(8)).toBe(20);
            expect(store.getSize(23)).toBe(53);
            expect(store.getMeasuredCount()).toBe(3);
        });

        it("detects edits to an unkeyed fixed row while skipping unresolved items", () => {
            const rows = [{ id: "a" }, { fixed: 25, id: "b" }, { id: "c" }];
            const ctx = createDataChangeContext(rows, { fixedSizes: true });
            ctx.state.idCache[0] = "a";
            ctx.state.layoutStoreRuntime!.store.setMeasuredSize(1, 25);
            expect(checkStructuralDataChange(ctx.state, [rows[0], rows[1], { id: "x" }], rows)).toBe(false);
            expect(checkStructuralDataChange(ctx.state, [rows[0], { fixed: 70, id: "y" }, rows[2]], rows)).toBe(true);
        });

        it("drops unkeyed hints for an in-place versioned update", () => {
            const rows = [{ fixed: 70, id: "a" }];
            const ctx = createDataChangeContext(rows, { fixedSizes: true });
            ctx.state.previousData = rows;
            const store = ctx.state.layoutStoreRuntime!.store;
            store.setMeasuredSize(0, 10);
            expect(reconcileLayoutStoreDataChange(ctx)).toBe(true);
            expect(store.findFirstUnmeasuredIndex()).toBe(0);
        });

        it("discards unkeyed fixed sizes for changed items even during an append", () => {
            const ctx = createDataChangeContext([{ fixed: 80, id: "a" }, { id: "b" }], { fixedSizes: true });
            ctx.state.previousData = [{ fixed: 10, id: "a" }];
            const store = ctx.state.layoutStoreRuntime!.store;
            store.setMeasuredSize(0, 10);
            expect(reconcileLayoutStoreDataChange(ctx)).toBe(true);
            expect(store.findFirstUnmeasuredIndex()).toBe(0);
        });

        it("uses measured known sizes as the data-change seed estimate", () => {
            const ctx = createDataChangeContext([{ id: "a" }, { id: "b" }, { id: "c" }, { id: "d" }], {
                estimatedItemSize: 100,
                knownSizes: {
                    a: 20,
                    b: 40,
                },
            });
            ctx.state.idCache[0] = "a";
            ctx.state.idCache[1] = "b";

            const didReconcile = reconcileLayoutStoreDataChange(ctx);

            expect(didReconcile).toBe(true);
            expect(ctx.state.layoutStoreRuntime?.store.getEstimatedSize()).toBe(30);
            expect(ctx.state.layoutStoreRuntime?.store.getTotalSize()).toBe(120);
        });

        it("only extracts changed keys to locate a moved measurement during a compound edit", () => {
            const previous = Array.from({ length: 10_000 }, (_, i) => ({ id: String(i) }));
            const data = previous.slice(0, -1);
            data[90] = previous[9999];
            data[70] = { id: "new" };
            const ctx = createDataChangeContext(data, {
                estimatedItemSize: 40,
                knownSizes: { "50": 60, "70": 90, "9999": 80 },
            });
            ctx.state.previousData = previous;
            for (const i of [50, 70, 9999]) ctx.state.idCache[i] = previous[i].id;
            const getKey = spyOn(ctx.state.indexedData, "getKey");
            try {
                expect(reconcileLayoutStoreDataChange(ctx)).toBe(true);
                expect(ctx.state.indexByKey.get("9999")).toBe(90);
                expect(ctx.state.indexByKey.get("50")).toBe(50);
                expect(ctx.state.indexByKey.has("70")).toBe(false);
                expect(ctx.state.layoutStoreRuntime!.store.getSize(90)).toBe(80);
                expect(ctx.state.layoutStoreRuntime!.store.getSize(50)).toBe(60);
                expect(getKey.mock.calls.length).toBeLessThan(10);
            } finally {
                getKey.mockRestore();
            }
        });

        it("rejects a moved key that duplicates an unchanged retained identity", () => {
            const previous = [{ id: "a" }, { id: "b" }, { id: "c" }];
            const ctx = createDataChangeContext([previous[0], { id: "a" }, { id: "d" }]);
            ctx.state.previousData = previous;
            ctx.state.idCache[0] = "a";
            ctx.state.idCache[2] = "c";
            expect(reconcileLayoutStoreDataChange(ctx)).toBe(false);
        });

        it("keeps a settled measured layout on a tail append", () => {
            const previous = [{ id: "a" }, { id: "b" }];
            const ctx = createDataChangeContext([...previous, { id: "c" }], { estimatedItemSize: 40 });
            const runtime = ctx.state.layoutStoreRuntime!;
            ctx.state.previousData = previous;
            runtime.didFlushInitialEstimate = true;
            seedPreviousPrefixLayout(ctx, previous, { a: 65, b: 75 });
            const replace = spyOn(runtime.store, "replaceKnownSizeEntries");
            try {
                expect(reconcileLayoutStoreDataChange(ctx)).toBe(true);
                expect(runtime.store.getOffset(2)).toBe(140);
                expect(replace).not.toHaveBeenCalled();
            } finally {
                replace.mockRestore();
            }
        });

        it("preserves shifted materialized keys after front deletion without duplicate reset", () => {
            const previousData = [{ id: "a" }, { id: "b" }, { id: "c" }];
            const ctx = createDataChangeContext([{ id: "b" }, { id: "c" }], {
                estimatedItemSize: 50,
                knownSizes: {
                    a: 30,
                    b: 70,
                    c: 90,
                },
            });
            ctx.state.previousData = previousData;
            ctx.state.idCache[0] = "a";
            ctx.state.idCache[1] = "b";
            ctx.state.idCache[2] = "c";

            const didReconcile = reconcileLayoutStoreDataChange(ctx);

            expect(didReconcile).toBe(true);
            expect(ctx.state.indexByKey).toEqual(
                new Map([
                    ["b", 0],
                    ["c", 1],
                ]),
            );
            expect(ctx.state.layoutStoreRuntime?.store.getMeasuredCount()).toBe(2);
            expect(ctx.state.layoutStoreRuntime?.store.getTotalSize()).toBe(160);
        });

        it("returns false for duplicate keys so callers can reset prefix preservation", () => {
            const ctx = createDataChangeContext([{ id: "a" }, { id: "a" }], {
                estimatedItemSize: 50,
            });
            ctx.state.idCache[0] = "old-a";
            ctx.state.idCache[1] = "old-b";

            const didReconcile = reconcileLayoutStoreDataChange(ctx);

            expect(didReconcile).toBe(false);
            expect(ctx.state.indexByKey.get("a")).toBe(0);
        });

        it("skips size-cache probes when no size knowledge can be reused", () => {
            const ctx = createDataChangeContext([{ id: "a" }, { id: "b" }, { id: "c" }], {
                estimatedItemSize: 40,
            });
            const sizes = new CountingMap<string, number>();
            const sizesKnown = new CountingMap<string, number>();
            ctx.state.sizes = sizes;
            ctx.state.sizesKnown = sizesKnown;

            const didReconcile = reconcileLayoutStoreDataChange(ctx);

            expect(didReconcile).toBe(true);
            expect(sizes.getCount).toBe(0);
            expect(sizesKnown.getCount).toBe(0);
            expect(ctx.state.layoutStoreRuntime?.store.getTotalSize()).toBe(120);
        });

        it("reconciles million-item data from sparse materialized identities", () => {
            const data = Array.from({ length: 1_000_000 }, (_, index) => ({ id: `item-${index}` }));
            const ctx = createDataChangeContext(data, {
                estimatedItemSize: 10,
                knownSizes: {
                    "item-999999": 20,
                },
            });
            let keyExtractorCalls = 0;
            ctx.state.props.keyExtractor = (item: TestItem) => {
                keyExtractorCalls++;
                return item.id;
            };
            ctx.state.idCache[999_999] = "item-999999";

            const didReconcile = reconcileLayoutStoreDataChange(ctx);

            expect(didReconcile).toBe(true);
            expect(keyExtractorCalls).toBe(1);
            expect(ctx.state.indexByKey.get("item-999999")).toBe(999_999);
            expect(ctx.state.indexByKey.size).toBe(1);
            expect(ctx.state.layoutStoreRuntime?.store.getTotalSize()).toBe(10_000_010);
        });
    });
});
