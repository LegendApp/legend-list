import { WorkKey } from "@/core/ScheduledWork";
import { Signal } from "@/state/Signal";
import * as slotSignal from "@/state/slotSignals";
import { afterEach, beforeEach, describe, expect, it, mock, spyOn } from "bun:test";
import "../setup";
import { createRef, useState } from "react";
import { RefreshControl, Text } from "react-native";

import { act, render } from "../helpers/testingLibrary";

let lastListProps: any;
let requestAdjustCalls: number[] = [];
let scrollToCalls: any[] = [];
let suppressScrollToImplementation = true;

import { MutationDataSource } from "../../example/screens/fixtures/MutationDataSource";
import * as calculateModule from "../../src/core/calculateItemsInView";
import * as allocationModule from "../../src/core/doInitialAllocateContainers";
import * as followModule from "../../src/core/doMaintainScrollAtEnd";
import { interruptMaintainScrollAtEnd } from "../../src/core/finishMaintainScrollAtEnd";
import { finishScrollTo } from "../../src/core/finishScrollTo";
import { getDataLength } from "../../src/core/IndexedData";
import { resolveInitialScrollOffset } from "../../src/core/initialScroll";
import type { ScrollAdjustHandler } from "../../src/core/ScrollAdjustHandler";
import { scrollToIndex } from "../../src/core/scrollToIndex";
import { maybeUpdateAnchoredEndSpace } from "../../src/core/updateAnchoredEndSpace";
import { setFooterSize, setHeaderSize } from "../../src/core/updateContentMetrics";
import { updateItemSizesBatch } from "../../src/core/updateItemSizes";
import { updateScroll } from "../../src/core/updateScroll";
import { Platform } from "../../src/platform/Platform";
import * as screenReader from "../../src/platform/screenReader";
import { listen$, listenPosition$, peek$, type StateContext, set$, useArr$ } from "../../src/state/state";
import type { DataSourceMutationBatch, LegendListDataSource } from "../../src/types.base";
import { getKnownOrFixedItemSize } from "../../src/utils/getItemSize";
import { clearWarnDevOnceForTests } from "../../src/utils/helpers";
import { setDidLayout } from "../../src/utils/setDidLayout";
import { skipLayoutInvariants } from "../helpers/layoutInvariantHarness";
import { getLayoutOffsets, setLayoutValue } from "../helpers/layoutStore";

const handlerInstances: ScrollAdjustHandler[] = [];
const layoutEvent = {
    nativeEvent: { layout: { height: 200, width: 320, x: 0, y: 0 } },
};

function registerLegendListPropMocks() {
    mock.module("@/components/ListComponent", () => ({
        ListComponent: (props: any) => {
            lastListProps = props;
            return null;
        },
    }));

    mock.module("@/core/ScrollAdjustHandler", () => {
        return {
            ScrollAdjustHandler: class {
                context: StateContext;
                appliedAdjust = 0;
                pendingAdjust = 0;
                mounted = false;
                constructor(ctx: StateContext) {
                    this.context = ctx;
                    handlerInstances.push(this as any);
                }
                requestAdjust() {}
                setMounted() {
                    this.mounted = true;
                }
                getAdjust() {
                    return this.appliedAdjust;
                }
                commitPendingAdjust() {}
            },
        };
    });

    mock.module("@/utils/requestAdjust", () => ({
        requestAdjust: (_ctx: unknown, diff: number) => {
            requestAdjustCalls.push(diff);
        },
    }));

    mock.module("@/core/scrollTo", () => ({
        scrollTo: (ctx: unknown, params: any) => {
            scrollToCalls.push(params);
            if (!suppressScrollToImplementation) {
                const state = (ctx as StateContext).state;
                const offset = params.offset ?? 0;
                state.scroll = offset;
                state.scrollPending = offset;
                if (!params.noScrollingTo) {
                    state.scrollingTo = {
                        ...params,
                        targetOffset: offset,
                    };
                }
                state.refScroller.current?.scrollTo?.({
                    animated: !!params.animated,
                    x: state.props.horizontal ? offset : 0,
                    y: state.props.horizontal ? 0 : offset,
                });
            }
        },
    }));
}

async function flushAsync() {
    await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 0));
    });
}

async function getStateFromRender() {
    for (let i = 0; i < 5; i++) {
        const handler = lastListProps?.scrollAdjustHandler ?? handlerInstances.at(-1);
        if (handler) {
            return (handler as any).context.state;
        }
        await flushAsync();
    }
    throw new Error("scrollAdjustHandler not found after retries");
}

async function getContextFromRender() {
    for (let i = 0; i < 5; i++) {
        const handler = lastListProps?.scrollAdjustHandler ?? handlerInstances.at(-1);
        if (handler) {
            return (handler as any).context as StateContext;
        }
        await flushAsync();
    }
    throw new Error("scrollAdjustHandler not found after retries");
}

async function waitForTailWindow(
    state: any,
    dataLength: number,
    observedRenderedIndices: Set<number>,
    getRenderedItem: ((key: string, containerId: number) => { index: number } | null) | undefined,
) {
    for (let i = 0; i < 20; i++) {
        for (const [key, containerId] of state.containerItemKeys) {
            const rendered = getRenderedItem?.(key, containerId);
            if (rendered?.index !== undefined) {
                observedRenderedIndices.add(rendered.index);
            }
        }

        if (state.startBuffered !== null && state.endBuffered === dataLength - 1 && observedRenderedIndices.size > 0) {
            return;
        }
        await flushAsync();
    }
    throw new Error("tail window did not stabilize");
}

beforeEach(() => {
    registerLegendListPropMocks();
    clearWarnDevOnceForTests();
    handlerInstances.length = 0;
    lastListProps = undefined;
    requestAdjustCalls = [];
    scrollToCalls = [];
    suppressScrollToImplementation = true;
});

afterEach(() => {
    suppressScrollToImplementation = false;
});

describe("LegendList props behavior", () => {
    it("switches between arrays and sources without retaining obsolete subscriptions or rows", async () => {
        const { LegendList } = await import("../../src/components/LegendList?switch-data-modes");
        const listeners = new Set<(batch: DataSourceMutationBatch) => void>();
        let sourceItems = Array.from({ length: 4 }, (_, index) => ({ id: `source-${index}` }));
        let revision = 0;
        const source: LegendListDataSource<{ id: string }> = {
            getItem: (index) => sourceItems[index],
            getKey: (index) => sourceItems[index].id,
            getLength: () => sourceItems.length,
            getRevision: () => revision,
            subscribe: (listener) => {
                listeners.add(listener);
                return () => {
                    listeners.delete(listener);
                };
            },
        };
        const array = Array.from({ length: 3 }, (_, index) => ({ id: `array-${index}` }));
        const keyExtractor = (item: { id: string }) => item.id;
        const renderList = (sourceMode: boolean) => (
            <LegendList
                {...(sourceMode ? { dataSource: source } : { data: array })}
                estimatedItemSize={50}
                estimatedListSize={{ height: 400, width: 320 }}
                keyExtractor={keyExtractor}
                recycleItems
                renderItem={() => null}
            />
        );
        const rendered = render(renderList(false));
        const ctx = await getContextFromRender();
        try {
            await act(async () =>
                lastListProps.onLayout({ nativeEvent: { layout: { height: 400, width: 320, x: 0, y: 0 } } }),
            );
            const assertRows = (expected: typeof array) => {
                expect(ctx.state.layout!.length).toBe(expected.length);
                for (const [key, container] of ctx.state.containerItemKeys) {
                    const index = expected.findIndex((item) => item.id === key);
                    expect(index).toBeGreaterThanOrEqual(0);
                    expect(peek$(ctx, slotSignal.index(container))).toBe(index);
                    expect(peek$(ctx, slotSignal.data(container))).toBe(expected[index]);
                }
                for (const item of expected) expect(ctx.state.containerItemKeys.has(item.id)).toBe(true);
            };
            assertRows(array);
            await act(async () => rendered.rerender(renderList(true)));
            expect(listeners.size).toBe(1);
            assertRows(sourceItems);
            const oldListener = Array.from(listeners)[0];
            await act(async () => rendered.rerender(renderList(false)));
            expect(listeners.size).toBe(0);
            assertRows(array);
            const length = spyOn(source, "getLength");
            try {
                await act(async () =>
                    oldListener({
                        length: 4,
                        operations: [{ count: 1, index: 0, layout: "invalidate", type: "update" }],
                        previousLength: 4,
                        previousRevision: 0,
                        revision: 1,
                    }),
                );
                expect(length).not.toHaveBeenCalled();
                assertRows(array);
            } finally {
                length.mockRestore();
            }
            sourceItems = [{ id: "source-replaced-while-stopped" }];
            revision++;
            await act(async () => rendered.rerender(renderList(true)));
            expect(listeners.size).toBe(1);
            assertRows(sourceItems);
        } finally {
            rendered.unmount();
        }
        expect(listeners.size).toBe(0);
    });

    it("applies synchronous subscription edits to the incoming layout", async () => {
        const { LegendList } = await import("../../src/components/LegendList?sync-source-switch");
        type Row = { id: string };
        const create = (length: number, generatedKeyPrefix: string) =>
            new MutationDataSource({
                generatedItemFactory: (index) => ({ id: generatedKeyPrefix + index }),
                generatedKeyPrefix,
                length,
            });
        const source = create(89, "b");
        const subscribe = source.subscribe.bind(source);
        source.subscribe = (listener) => {
            const stop = subscribe(listener);
            source.splice(0, 88, []);
            return stop;
        };
        const list = (dataSource: LegendListDataSource<Row>) => (
            <LegendList
                dataSource={dataSource}
                estimatedItemSize={50}
                estimatedListSize={{ height: 400, width: 320 }}
                recycleItems
                renderItem={() => null}
            />
        );
        const rendered = render(list(create(3, "a")));
        const ctx = await getContextFromRender();
        try {
            await act(async () =>
                lastListProps.onLayout({ nativeEvent: { layout: { height: 400, width: 320, x: 0, y: 0 } } }),
            );
            await act(async () => rendered.rerender(list(source)));
            expect(ctx.state.committedDataLength).toBe(1);
            expect(ctx.state.containerItemKeys.has(source.getKey(0))).toBe(true);
            expect(ctx.state.layout?.hasIndex(0)).toBe(true);
            expect(ctx.state.layout?.hasIndex(1)).toBe(false);
        } finally {
            rendered.unmount();
        }
    });

    for (const horizontal of [false, true]) {
        it(`reconciles queued source edits with span and column changes (${horizontal ? "horizontal" : "vertical"})`, async () => {
            type Item = { id: string; size: number; span: number };
            const items: Item[] = Array.from({ length: 12 }, (_, index) => ({
                id: `item-${index}`,
                size: 40 + (index % 4) * 10,
                span: 1 + (index % 2),
            }));
            const source = new MutationDataSource({
                generatedItemFactory: (index) => items[index],
                generatedKeyPrefix: "item-",
                length: items.length,
            });
            // Seed the fixture's generated payloads before editing the reference model.
            for (let index = 0; index < items.length; index++) source.getItem(index);
            const { LegendList } = await import(`../../src/components/LegendList?queued-span-edits-${horizontal}`);
            const overrideItemLayout = (layout: { span: number }, item: Item) => {
                layout.span = item.span;
            };
            const getFixedItemSize = (item: Item) => item.size;
            const renderList = (numColumns: number) => (
                <LegendList
                    dataSource={source}
                    estimatedItemSize={50}
                    estimatedListSize={{ height: 2000, width: 2000 }}
                    getFixedItemSize={getFixedItemSize}
                    horizontal={horizontal}
                    numColumns={numColumns}
                    overrideItemLayout={overrideItemLayout}
                    recycleItems={true}
                    renderItem={() => null}
                />
            );
            const rendered = render(renderList(3));
            const ctx = await getContextFromRender();
            try {
                await act(async () =>
                    lastListProps.onLayout({ nativeEvent: { layout: { height: 2000, width: 2000, x: 0, y: 0 } } }),
                );
                for (let round = 0; round < 8; round++) {
                    const columns = round % 2 ? 3 : 4;
                    await act(async () => {
                        items[1] = { ...items[1], size: 80 + round, span: 1 + (round % 3) };
                        source.update(1, items[1], "invalidate");
                        items.splice(0, 0, ...items.splice(4, 2));
                        source.move(4, 0, 2);
                        const inserted = { id: `inserted-${round}`, size: 35 + round, span: 2 };
                        items.splice(3, 1, inserted);
                        source.splice(3, 1, [{ item: inserted, key: inserted.id }]);
                        rendered.rerender(renderList(columns));
                    });
                    await flushAsync();
                    const store = ctx.state.layout!;
                    let offset = 0;
                    let column = 0;
                    let rowSize = 0;
                    for (let index = 0; index < items.length; index++) {
                        const item = items[index];
                        if (column + item.span > columns) {
                            offset += rowSize;
                            column = 0;
                            rowSize = 0;
                        }
                        expect(store.getOffset(index)).toBe(offset);
                        expect(store.getSize(index)).toBe(item.size);
                        expect(store.getColumn(index)).toBe(column + 1);
                        expect(store.getSpan(index)).toBe(item.span);
                        const container = ctx.state.containerItemKeys.get(item.id);
                        expect(container).toBeDefined();
                        expect(peek$(ctx, slotSignal.index(container))).toBe(index);
                        expect(peek$(ctx, slotSignal.data(container))).toBe(item);
                        column += item.span;
                        rowSize = Math.max(rowSize, item.size);
                    }
                    expect(store.getTotalSize()).toBe(offset + rowSize);
                    expect(ctx.state.totalSize).toBe(offset + rowSize);
                }
            } finally {
                rendered.unmount();
            }
        });
    }

    for (const delivery of ["batched", "first visible", "viewability"] as const) {
        it(`reconciles grid resets and subsequent edits during ${delivery} delivery`, async () => {
            const { LegendList } = await import(`../../src/components/LegendList?source-grid-reset-${delivery}`);
            const source = new MutationDataSource({
                generatedItemFactory: (index) => ({ id: `original${index}` }),
                generatedKeyPrefix: "original",
                length: 6,
            });
            const row = (key: string) => ({ item: { id: key }, key });
            const append = () => {
                if (source.getLength() === 24) source.splice(24, 0, [row("next")]);
            };
            const resetRevision = delivery === "viewability" ? 3 : 2;
            const subscribe = source.subscribe.bind(source);
            source.subscribe = (listener) =>
                subscribe((batch) =>
                    listener(batch.revision === resetRevision ? { ...batch, operations: [{ type: "reset" }] } : batch),
                );
            const rendered = render(
                <LegendList
                    dataSource={source}
                    estimatedItemSize={40}
                    estimatedListSize={{ height: 400, width: 320 }}
                    getFixedItemSize={() => 40}
                    numColumns={3}
                    onFirstVisibleItemChanged={delivery === "first visible" ? append : undefined}
                    onViewableItemsChanged={delivery === "viewability" ? append : undefined}
                    recycleItems
                    renderItem={() => null}
                />,
            );
            const ctx = await getContextFromRender();
            try {
                await act(async () =>
                    lastListProps.onLayout({ nativeEvent: { layout: { height: 400, width: 320, x: 0, y: 0 } } }),
                );
                await act(async () => {
                    source.splice(6, 0, [row("first")]);
                    source.splice(
                        0,
                        7,
                        Array.from({ length: 24 }, (_, i) => row(`new${i}`)),
                    );
                });
                const store = ctx.state.layout!;
                const nested = delivery !== "batched";
                expect(store.length).toBe(nested ? 25 : 24);
                expect(store.getTotalSize()).toBe(nested ? 360 : 320);
                expect(ctx.state.indexByKey.get("new23")).toBe(23);
                if (nested) expect(ctx.state.indexByKey.get("next")).toBe(24);
                await act(async () => source.splice(source.getLength(), 0, [row("tail")]));
                expect(store.length).toBe(nested ? 26 : 25);
                expect(store.getOffset(24)).toBe(320);
            } finally {
                rendered.unmount();
            }
        });
    }

    for (const mode of ["reset", "revision-gap", "changed-key"] as const) {
        it(`recovers readable source state after ${mode} mutations`, async () => {
            let keys = ["a", "b", "c"];
            let revision = 0;
            let listener: (batch: DataSourceMutationBatch) => void = () => {};
            const source: LegendListDataSource<{ id: string }> = {
                getItem: (index) => ({ id: keys[index] }),
                getKey: (index) => keys[index],
                getLength: () => keys.length,
                getRevision: () => revision,
                subscribe: (callback) => {
                    listener = callback;
                    return () => {};
                },
            };
            const { LegendList } = await import(`../../src/components/LegendList?source-reset-recovery-${mode}`);
            const rendered = render(
                <LegendList
                    dataSource={source}
                    estimatedItemSize={50}
                    estimatedListSize={{ height: 200, width: 320 }}
                    recycleItems={false}
                    renderItem={() => null}
                />,
            );
            const ctx = await getContextFromRender();
            try {
                await act(async () => lastListProps.onLayout(layoutEvent));
                expect(ctx.state.indexByKey.get("a")).toBe(0);
                await act(async () => {
                    keys = ["replacement", "b", "c"];
                    revision = 1;
                    listener({
                        length: 3,
                        operations:
                            mode === "reset"
                                ? [{ type: "reset" }]
                                : [{ count: 1, index: 0, layout: "preserve", type: "update" }],
                        previousLength: 3,
                        previousRevision: mode === "revision-gap" ? 9 : 0,
                        revision,
                    });
                });
                await flushAsync();
                expect(ctx.state.indexByKey.has("a")).toBe(false);
                expect(ctx.state.indexByKey.get("replacement")).toBe(0);
                expect(ctx.state.layout?.length).toBe(3);
                expect(ctx.state.pendingDataSourceChange).toBeUndefined();
                // Recovery must rebase the observer too: a later valid mutation
                // should apply normally, not repeatedly fall back to resetting.
                await act(async () => {
                    keys.push("d");
                    revision++;
                    listener({
                        length: 4,
                        operations: [{ deleteCount: 0, index: 3, insertCount: 1, type: "splice" }],
                        previousLength: 3,
                        previousRevision: 1,
                        revision,
                    });
                });
                await flushAsync();
                expect(ctx.state.layout?.length).toBe(4);
                expect(peek$(ctx, "lastItemKeys")).toEqual(["d"]);
                expect(ctx.state.pendingDataSourceChange).toBeUndefined();
            } finally {
                rendered.unmount();
            }
        });
    }

    it("only passes loaded items to shouldRestorePosition after a source prepend", async () => {
        let keys = Array.from({ length: 20 }, (_, index) => `item-${index}`);
        let revision = 0;
        let listener: (batch: DataSourceMutationBatch) => void = () => {};
        const loadedItem = { id: "item-1" };
        const source: LegendListDataSource<{ id: string }> = {
            getItem: (index) => (keys[index] === loadedItem.id ? loadedItem : undefined),
            getKey: (index) => keys[index],
            getLength: () => keys.length,
            getRevision: () => revision,
            subscribe: (callback) => {
                listener = callback;
                return () => {};
            },
        };
        const shouldRestorePosition = mock((item: { id: string }) => item.id !== "skip");
        const { LegendList } = await import("../../src/components/LegendList?source-unloaded-mvcp");
        const rendered = render(
            <LegendList
                dataSource={source}
                estimatedItemSize={50}
                estimatedListSize={{ height: 200, width: 320 }}
                maintainVisibleContentPosition={{ data: true, shouldRestorePosition, size: true }}
                recycleItems={false}
                renderItem={() => null}
            />,
        );
        const ctx = await getContextFromRender();
        try {
            await act(async () => lastListProps.onLayout(layoutEvent));
            await act(async () => {
                updateItemSizesBatch(
                    ctx,
                    Array.from(ctx.state.containerItemKeys, ([itemKey, containerId]) => ({
                        containerId,
                        itemKey,
                        size: { height: 50, width: 320 },
                    })),
                );
            });
            expect(ctx.state.didContainersLayout).toBe(true);
            expect(ctx.state.idsInView).toContain("item-0");
            expect(ctx.state.idsInView).toContain(loadedItem.id);
            shouldRestorePosition.mockClear();
            await act(async () => {
                keys = ["new", ...keys];
                revision++;
                listener({
                    length: 21,
                    operations: [{ deleteCount: 0, index: 0, insertCount: 1, type: "splice" }],
                    previousLength: 20,
                    previousRevision: 0,
                    revision,
                });
            });
            expect(shouldRestorePosition).toHaveBeenCalled();
            for (const [item] of shouldRestorePosition.mock.calls) expect(item).toBe(loadedItem);
        } finally {
            rendered.unmount();
        }
    });

    for (const mode of ["array", "source"] as const) {
        it(`preserves variable-span topology on unrelated ${mode} rerenders`, async () => {
            const data = Array.from({ length: 1000 }, (_, index) => ({ id: `item-${index}` }));
            const source = new MutationDataSource({
                generatedItemFactory: (index) => data[index],
                generatedKeyPrefix: "item-",
                length: data.length,
            });
            const overrideItemLayout = mock((layout: { span: number }, _item: unknown, index: number) => {
                layout.span = index % 3 === 0 ? 2 : 1;
            });
            const keyExtractor = (item: { id: string }) => item.id;
            const { LegendList } = await import(`../../src/components/LegendList?stable-span-cache-${mode}`);
            const renderList = (testID: string) => (
                <LegendList
                    {...(mode === "source" ? { dataSource: source } : { data })}
                    estimatedItemSize={50}
                    estimatedListSize={{ height: 200, width: 320 }}
                    keyExtractor={keyExtractor}
                    numColumns={3}
                    overrideItemLayout={overrideItemLayout}
                    recycleItems={false}
                    renderItem={() => null}
                    testID={testID}
                />
            );
            const rendered = render(renderList("before"));
            const ctx = await getContextFromRender();
            try {
                await act(async () => lastListProps.onLayout(layoutEvent));
                const calls = overrideItemLayout.mock.calls.length;
                expect(calls).toBeGreaterThanOrEqual(data.length);
                const store = ctx.state.layout!;
                await act(async () => {
                    rendered.rerender(renderList("after"));
                    ctx.state.triggerCalculateItemsInView!({ forceFullItemPositions: true });
                });
                expect(overrideItemLayout.mock.calls.length).toBe(calls);
                expect(ctx.state.layout!).toBe(store);
                expect(store.getOffset(4)).toBe(100);
            } finally {
                rendered.unmount();
            }
        });
    }

    it("distinguishes a pinned key containing a comma from two individual keys", async () => {
        const data = ["a", "b", "a,b"];
        const { LegendList } = await import("../../src/components/LegendList?pins-with-comma");
        const keyExtractor = (value: string) => value;
        const list = (keys: string[]) => (
            <LegendList
                alwaysRender={{ keys }}
                data={data}
                estimatedItemSize={50}
                keyExtractor={keyExtractor}
                recycleItems={false}
                renderItem={() => null}
            />
        );
        const rendered = render(list(["a,b"]));
        const ctx = await getContextFromRender();
        try {
            expect([...ctx.state.props.alwaysRenderIndicesSet]).toEqual([2]);
            await act(async () => rendered.rerender(list(["a", "b"])));
            expect([...ctx.state.props.alwaysRenderIndicesSet]).toEqual([0, 1]);
            const pins = ctx.state.props.alwaysRenderIndicesSet;
            await act(async () => rendered.rerender(list(["b", "a"])));
            expect(ctx.state.props.alwaysRenderIndicesSet).toBe(pins);
        } finally {
            rendered.unmount();
        }
    });

    it("refreshes source pins after moves and length changes with a stable adapter", async () => {
        const source = new MutationDataSource({
            generatedItemFactory: (index) => ({ id: `item-${index}` }),
            generatedKeyPrefix: "item-",
            length: 20,
        });
        const { LegendList } = await import("../../src/components/LegendList?source-pins-revision");
        const rendered = render(
            <LegendList
                alwaysRender={{ bottom: 1, keys: ["item-18"] }}
                dataSource={source}
                estimatedItemSize={50}
                estimatedListSize={{ height: 200, width: 320 }}
                recycleItems={false}
                renderItem={() => null}
            />,
        );
        const ctx = await getContextFromRender();
        try {
            expect([...ctx.state.props.alwaysRenderIndicesSet]).toEqual([18, 19]);
            await act(async () => source.move(18, 10, 1));
            expect([...ctx.state.props.alwaysRenderIndicesSet]).toEqual([10, 19]);
            await act(async () => source.splice(20, 0, [{ item: { id: "tail" }, key: "tail" }]));
            expect([...ctx.state.props.alwaysRenderIndicesSet]).toEqual([10, 20]);
            await act(async () => source.splice(10, 1, []));
            expect([...ctx.state.props.alwaysRenderIndicesSet]).toEqual([19]);
        } finally {
            rendered.unmount();
        }
    });

    it("shares the mounted source payload with both viewability reports", async () => {
        const source = {
            getItem: (index: number) => ({ index }),
            getKey: (index: number) => `k${index}`,
            getLength: () => 100,
            getRevision: () => 0,
            subscribe: () => () => {},
        };
        const { LegendList } = await import("../../src/components/LegendList?view-source-item");
        const rendered = render(
            <LegendList
                dataSource={source}
                estimatedItemSize={40}
                onViewableItemsChanged={() => {}}
                recycleItems
                renderItem={() => null}
            />,
        );
        const ctx = await getContextFromRender();
        try {
            await act(async () => lastListProps.onLayout(layoutEvent));
            await flushAsync();
            const id = ctx.state.containerItemKeys.get("k1")!;
            const assigned = ctx.state.containerSlots[id]!.item!.itemData;
            const visible = ctx.mapViewabilityConfigStates.get("")!.viewableItems.find((t) => t.key === "k1");
            expect(assigned).toEqual({ index: 1 });
            expect(visible?.item).toBe(assigned);
            expect(ctx.mapViewabilityAmountValues.get(id)?.item).toBe(assigned);
        } finally {
            rendered.unmount();
        }
    });

    it("drops prepared source rows when a position listener updates an incoming item", async () => {
        const source = new MutationDataSource({
            generatedItemFactory: (index) => ({ title: String(index) }),
            generatedKeyPrefix: "k",
            length: 1000,
        });
        const { LegendList } = await import("../../src/components/LegendList?source-window-update");
        const rendered = render(
            <LegendList
                dataSource={source}
                estimatedItemSize={40}
                getFixedItemSize={() => 40}
                getItemType={(item) => item.title}
                onViewableItemsChanged={() => {}}
                recycleItems
                renderItem={() => null}
            />,
        );
        const ctx = await getContextFromRender();
        try {
            await act(async () => lastListProps.onLayout(layoutEvent));
            await flushAsync();
            const next = { title: "loaded" };
            const stop = listenPosition$(ctx, "k200", () => {
                stop();
                source.update(201, next, "preserve");
            });
            act(() => updateScroll(ctx, 8000, true, { fromNativeScrollEvent: true }));
            await flushAsync();
            expect(source.getItem(201)).toBe(next);
            const slot = ctx.state.containerItemKeys.get("k201")!;
            expect(ctx.state.containerSlots[slot]?.item?.itemData).toBe(next);
            expect(ctx.state.containerSlots[slot]?.item?.itemType).toBe("loaded");
            const visible = ctx.mapViewabilityConfigStates.get("")!.viewableItems;
            expect(visible.find((t) => t.key === "k201")?.item).toBe(next);
        } finally {
            rendered.unmount();
        }
    });

    it.each(["splice", "reset"])(
        "drops the old window after a position listener shrinks the source with a %s",
        async (change) => {
            const source = new MutationDataSource({
                generatedItemFactory: (index) => ({ title: String(index) }),
                generatedKeyPrefix: "k",
                length: 1000,
            });
            if (change === "reset") {
                const subscribe = source.subscribe.bind(source);
                source.subscribe = (listener) =>
                    subscribe((batch) => listener({ ...batch, operations: [{ type: "reset" }] }));
            }
            const { LegendList } = await import("../../src/components/LegendList?source-window-shrink");
            const rendered = render(
                <LegendList
                    dataSource={source}
                    estimatedItemSize={40}
                    getFixedItemSize={() => 40}
                    getItemType={(item) => item.title}
                    onViewableItemsChanged={() => {}}
                    recycleItems
                    renderItem={() => null}
                />,
            );
            const ctx = await getContextFromRender();
            try {
                await act(async () => lastListProps.onLayout(layoutEvent));
                await flushAsync();
                const stop = listenPosition$(ctx, "k200", () => {
                    stop();
                    source.splice(10, 990, []);
                });
                act(() => {
                    updateScroll(ctx, 8000, true, { fromNativeScrollEvent: true });
                    expect(source.getLength()).toBe(10);
                    for (const slot of ctx.state.containerSlots) {
                        if (slot?.item) expect(slot.item.itemIndex).toBeLessThan(10);
                    }
                });
                await flushAsync();
                // The native scroll view clamps to 400px of content minus the 200px viewport.
                act(() => updateScroll(ctx, 200, true, { fromNativeScrollEvent: true }));
                const visible = ctx.mapViewabilityConfigStates.get("")!.viewableItems;
                expect(visible[0]?.key).toBe("k5");
                expect(
                    visible.every((t) => t.index !== null && t.index < 10 && t.item === source.getItem(t.index)),
                ).toBe(true);
            } finally {
                rendered.unmount();
            }
        },
    );

    it("publishes content-only edits to the affected rows without recommitting the list", async () => {
        const source = new MutationDataSource({
            generatedItemFactory: (index) => ({ title: String(index) }),
            generatedKeyPrefix: "k",
            length: 10000,
        });
        const getItem = mock(source.getItem.bind(source));
        source.getItem = getItem;
        const onViewableItemsChanged = mock(() => {});
        const { LegendList } = await import("../../src/components/LegendList?source-content-update");
        const rendered = render(
            <LegendList
                dataSource={source}
                estimatedItemSize={40}
                onViewableItemsChanged={onViewableItemsChanged}
                recycleItems
                renderItem={() => null}
            />,
        );
        const ctx = await getContextFromRender();
        try {
            await act(async () => lastListProps.onLayout(layoutEvent));
            await flushAsync();
            const before = lastListProps;
            const row = ctx.state.containerItemKeys.get("k1")!;
            const current = ctx.mapViewabilityConfigStates.get("")!;
            const original = current.viewableItems;
            const amount = ctx.mapViewabilityAmountValues.get(row)!;
            const onAmount = mock(() => {});
            const onVisible = mock(() => {});
            ctx.mapViewabilityAmountCallbacks.set(row, new Set([onAmount]));
            ctx.mapViewabilityCallbacks.set(`${row}:`, new Set([onVisible]));
            onViewableItemsChanged.mockClear();
            getItem.mockClear();

            await act(async () => source.update(9876, { title: "unseen" }, "preserve"));
            expect(getItem).not.toHaveBeenCalled();
            expect(lastListProps === before).toBe(true);

            const next = { title: "loaded" };
            await act(async () => source.update(1, next, "preserve"));
            expect(getItem.mock.calls.every(([index]) => index === 1)).toBe(true);
            expect(lastListProps === before).toBe(true);
            expect(peek$(ctx, slotSignal.data(row))).toBe(next);
            expect(original[1].item).toEqual({ title: "1" });
            expect(current.viewableItems[1].item).toBe(next);
            expect(onVisible).toHaveBeenCalledWith(current.viewableItems[1]);
            expect(onAmount).toHaveBeenCalledWith({ ...amount, item: next });
            expect(ctx.mapViewabilityAmountValues.get(row)?.item).toBe(next);
            expect(onViewableItemsChanged).not.toHaveBeenCalled();

            const version = peek$(ctx, slotSignal.dataVersion(row))!;
            next.title = "edited";
            await act(async () => source.update(1, next, "preserve"));
            expect(peek$(ctx, slotSignal.dataVersion(row))).toBe(version + 1);
            expect(onVisible).toHaveBeenCalledTimes(1);
            expect(onAmount).toHaveBeenCalledTimes(1);
            expect(lastListProps === before).toBe(true);

            const final = { title: "from the row callback" };
            onVisible.mockImplementationOnce(() => source.update(1, final, "preserve"));
            await act(async () => source.update(1, { title: "first" }, "preserve"));
            expect(current.viewableItems[1].item).toBe(final);
            expect(current.byContainer[row]?.item).toBe(final);
            expect(ctx.mapViewabilityAmountValues.get(row)?.item).toBe(final);
            expect(lastListProps === before).toBe(true);

            await act(async () => source.update(1, { title: "resized" }, "invalidate"));
            expect(lastListProps === before).toBe(false);
        } finally {
            rendered.unmount();
        }
    });

    it("stops reading the old visible range when a row listener resets to a shorter source", async () => {
        const source = new MutationDataSource({
            generatedItemFactory: (index) => ({ title: String(index) }),
            generatedKeyPrefix: "k",
            length: 60,
        });
        const subscribe = source.subscribe.bind(source);
        source.subscribe = (fn) =>
            subscribe((batch) => fn(batch.length === 1 ? { ...batch, operations: [{ type: "reset" }] } : batch));
        const { LegendList } = await import("../../src/components/LegendList?source-row-reset");
        const rendered = render(
            <LegendList
                dataSource={source}
                estimatedItemSize={40}
                onViewableItemsChanged={() => {}}
                recycleItems
                renderItem={() => null}
            />,
        );
        const ctx = await getContextFromRender();
        try {
            await act(async () => lastListProps.onLayout(layoutEvent));
            const id = ctx.state.containerItemKeys.get("k2")!;
            ctx.mapViewabilityCallbacks.set(
                `${id}:`,
                new Set([
                    ({ isViewable }) => {
                        if (isViewable) {
                            source.splice(1, 59, []);
                            expect(lastListProps.getRenderedItem("k2", id)).toBeNull();
                        }
                    },
                ]),
            );
            await act(async () => source.update(2, { title: "loaded" }, "preserve"));
            expect(ctx.state.committedDataLength).toBe(1);
            expect(ctx.mapViewabilityConfigStates.get("")?.viewableItems.map((item) => item.key)).toEqual(["k0"]);
        } finally {
            rendered.unmount();
        }
    });

    it("updates last-item identity after same-length source moves and replacements", async () => {
        const source = new MutationDataSource({
            generatedItemFactory: (index) => ({ id: `item-${index}` }),
            generatedKeyPrefix: "item-",
            length: 3,
        });
        const { LegendList } = await import("../../src/components/LegendList?source-tail-identity");
        const rendered = render(<LegendList dataSource={source} recycleItems={false} renderItem={() => null} />);
        const ctx = await getContextFromRender();
        try {
            expect(peek$(ctx, "lastItemKeys")).toEqual(["item-2"]);
            await act(async () => source.move(2, 0, 1));
            expect(peek$(ctx, "lastItemKeys")).toEqual(["item-1"]);
            await act(async () => source.splice(2, 1, [{ item: { id: "replacement" }, key: "replacement" }]));
            expect(peek$(ctx, "lastItemKeys")).toEqual(["replacement"]);
        } finally {
            rendered.unmount();
        }
    });

    it("does not read source keys after deleting all rows with pending viewability", async () => {
        const source = new MutationDataSource({
            generatedItemFactory: (index) => ({ id: `item-${index}` }),
            generatedKeyPrefix: "item-",
            length: 3,
        });
        const getKey = spyOn(source, "getKey");
        const onViewableItemsChanged = mock(() => {});
        const { LegendList } = await import("../../src/components/LegendList?source-empty-viewability");
        const callbacks: Array<() => void> = [];
        const clock = spyOn(performance, "now").mockReturnValue(0);
        const nativeSetTimeout = globalThis.setTimeout;
        const timer = spyOn(globalThis, "setTimeout").mockImplementation(((callback: () => void, delay: number) => {
            if (delay === 100) callbacks.push(callback);
            return nativeSetTimeout(callback, delay);
        }) as any);
        const rendered = render(
            <LegendList
                dataSource={source}
                estimatedItemSize={50}
                estimatedListSize={{ height: 200, width: 320 }}
                onViewableItemsChanged={onViewableItemsChanged}
                recycleItems={false}
                renderItem={() => null}
                viewabilityConfig={{ minimumViewTime: 100 }}
            />,
        );
        const ctx = await getContextFromRender();
        try {
            await act(async () => lastListProps.onLayout(layoutEvent));
            expect(callbacks.length).toBeGreaterThan(0);
            expect(ctx.state.scheduledWork.has("viewability:")).toBe(true);
            await act(async () => source.splice(0, 3, []));
            getKey.mockClear();
            await act(async () => {
                for (const callback of callbacks) callback();
            });
            expect(getKey).not.toHaveBeenCalled();
            expect(onViewableItemsChanged).not.toHaveBeenCalled();
        } finally {
            timer.mockRestore();
            clock.mockRestore();
            rendered.unmount();
        }
    });

    it("reports unloaded rows in first-visible and viewability events", async () => {
        const source: LegendListDataSource<{ id: string }> = {
            getItem: () => undefined,
            getKey: (index) => `item-${index}`,
            getLength: () => 3,
            getRevision: () => 0,
            subscribe: () => () => {},
        };
        const onFirstVisibleItemChanged = mock(() => {});
        const onViewableItemsChanged = mock(() => {});
        const { LegendList } = await import("../../src/components/LegendList?source-unloaded-events");
        const rendered = render(
            <LegendList
                dataSource={source}
                estimatedItemSize={50}
                estimatedListSize={{ height: 200, width: 320 }}
                onFirstVisibleItemChanged={onFirstVisibleItemChanged}
                onViewableItemsChanged={onViewableItemsChanged}
                recycleItems={false}
                renderItem={() => null}
            />,
        );
        try {
            await getContextFromRender();
            await act(async () => lastListProps.onLayout(layoutEvent));
            expect(onFirstVisibleItemChanged).toHaveBeenCalledWith({ index: 0, item: undefined, key: "item-0" });
            expect(onViewableItemsChanged).toHaveBeenCalledWith(
                expect.objectContaining({
                    viewableItems: expect.arrayContaining([
                        expect.objectContaining({ index: 0, item: undefined, key: "item-0" }),
                    ]),
                }),
            );
        } finally {
            rendered.unmount();
        }
    });

    it("mounts from an indexed data source without materializing its logical collection", async () => {
        let getItemCalls = 0;
        let getKeyCalls = 0;
        const dataSource: LegendListDataSource<{ id: string }> = {
            getItem: (index) => {
                getItemCalls++;
                return { id: `item-${index}` };
            },
            getKey: (index) => {
                getKeyCalls++;
                return `item-${index}`;
            },
            getLength: () => 1_000_000,
            getRevision: () => 0,
            subscribe: () => () => {},
        };
        const { LegendList } = await import("../../src/components/LegendList?props-test-indexed-data-source");

        render(
            <LegendList
                dataSource={dataSource}
                estimatedItemSize={20}
                recycleItems={false}
                renderItem={({ item }) => <Text>{item?.id ?? "loading"}</Text>}
            />,
        );

        const state = await getStateFromRender();
        expect(getDataLength(state)).toBe(1_000_000);
        expect(state.layout?.length).toBe(1_000_000);
        expect(getItemCalls).toBeLessThan(20);
        expect(getKeyCalls).toBeLessThan(20);
    });

    it("subscribes to data-source mutations and cleans up source replacements", async () => {
        function createSource(initialLength: number) {
            let length = initialLength;
            let revision = 0;
            let listener: ((batch: DataSourceMutationBatch) => void) | undefined;
            const unsubscribe = mock(() => {});
            const source: LegendListDataSource<{ id: string }> = {
                getItem: (index) => ({ id: `item-${index}` }),
                getKey: (index) => `item-${index}`,
                getLength: () => length,
                getRevision: () => revision,
                subscribe: (nextListener) => {
                    listener = nextListener;
                    return unsubscribe;
                },
            };
            return {
                emit(batch: DataSourceMutationBatch) {
                    length = batch.length;
                    revision = batch.revision;
                    listener?.(batch);
                },
                source,
                unsubscribe,
            };
        }

        const first = createSource(3);
        const second = createSource(5);
        const renderItem = ({ item }: { item: { id: string } | undefined }) => <Text>{item?.id ?? "loading"}</Text>;
        const { LegendList } = await import("../../src/components/LegendList?props-test-data-source-lifecycle");
        const rendered = render(<LegendList dataSource={first.source} recycleItems={false} renderItem={renderItem} />);

        const state = await getStateFromRender();
        act(() => {
            first.emit({
                length: 4,
                operations: [{ deleteCount: 0, index: 3, insertCount: 1, type: "splice" }],
                previousLength: 3,
                previousRevision: 0,
                revision: 1,
            });
        });
        await flushAsync();

        expect(state.layout?.length).toBe(4);
        expect(state.pendingDataSourceChange).toBeUndefined();

        rendered.rerender(<LegendList dataSource={second.source} recycleItems={false} renderItem={renderItem} />);
        await flushAsync();

        expect(first.unsubscribe).toHaveBeenCalledTimes(1);
        expect(getDataLength(state)).toBe(5);

        rendered.unmount();
        expect(second.unsubscribe).toHaveBeenCalledTimes(1);
    });

    it("moves materialized source identities and known sizes directly on prepend", async () => {
        let keys = ["a", "b", "c"];
        let revision = 0;
        let listener: ((batch: DataSourceMutationBatch) => void) | undefined;
        const getKey = mock((index: number) => keys[index]!);
        const source: LegendListDataSource<{ id: string }> = {
            getItem: (index) => (keys[index] ? { id: keys[index] } : undefined),
            getKey,
            getLength: () => keys.length,
            getRevision: () => revision,
            subscribe: (nextListener) => {
                listener = nextListener;
                return () => {};
            },
        };
        const { LegendList } = await import("../../src/components/LegendList?props-test-data-source-prepend");
        render(
            <LegendList
                dataSource={source}
                estimatedItemSize={20}
                recycleItems={false}
                renderItem={({ item }) => <Text>{item?.id}</Text>}
            />,
        );

        const state = await getStateFromRender();
        state.idCache[2] = "c";
        state.indexByKey.set("c", 2);
        state.sizes.set("c", 77);
        state.sizesKnown.set("c", 77);
        state.layout?.replaceKnownSizeEntries([{ index: 2, size: 77, type: "measured" }]);
        const keyCallsBeforeMutation = getKey.mock.calls.length;

        act(() => {
            keys = ["x", ...keys];
            revision = 1;
            listener?.({
                length: 4,
                operations: [{ deleteCount: 0, index: 0, insertCount: 1, type: "splice" }],
                previousLength: 3,
                previousRevision: 0,
                revision: 1,
            });
        });
        await flushAsync();

        expect(state.indexByKey.get("c")).toBe(3);
        expect(state.layout?.getSize(3)).toBe(77);
        expect(getKey.mock.calls.length - keyCallsBeforeMutation).toBeLessThan(10);
    });

    it("preserves learned data-source layout on unrelated rerenders", async () => {
        const source: LegendListDataSource<{ id: string }> = {
            getItem: (index) => ({ id: `item-${index}` }),
            getKey: (index) => `item-${index}`,
            getLength: () => 10_000,
            getRevision: () => 0,
            subscribe: () => () => {},
        };
        const { LegendList } = await import("../../src/components/LegendList?props-test-data-source-rerender");
        const renderList = (testID: string) => (
            <LegendList
                dataSource={source}
                estimatedItemSize={20}
                recycleItems={false}
                renderItem={() => null}
                testID={testID}
            />
        );
        const rendered = render(renderList("before"));
        const ctx = await getContextFromRender();
        const state = ctx.state;
        const store = state.layout!;

        // The learned estimate can lag newer measurements until the next idle flush.
        for (let index = 0; index < 20; index++) {
            const key = `item-${index}`;
            state.idCache[index] = key;
            state.indexByKey.set(key, index);
            state.sizesKnown.set(key, 40);
            state.sizes.set(key, 40);
            store.setMeasuredSize(index, 40);
        }
        store.setEstimatedSize(30);
        const totalSize = store.getTotalSize();
        const offset = store.getOffset(5_000);
        const replaceKnownSizeEntries = store.replaceKnownSizeEntries.bind(store);
        const rebuild = mock(replaceKnownSizeEntries);
        store.replaceKnownSizeEntries = rebuild;

        try {
            rendered.rerender(renderList("after"));
            await flushAsync();

            expect(rebuild).not.toHaveBeenCalled();
            expect(store.getEstimatedSize()).toBe(30);
            expect(store.getTotalSize()).toBe(totalSize);
            expect(store.getOffset(5_000)).toBe(offset);
            expect(store.getSize(0)).toBe(40);
        } finally {
            store.replaceKnownSizeEntries = replaceKnownSizeEntries;
            rendered.unmount();
        }
    });

    it("does not scan fixed-size hints on initial top-of-list mount", async () => {
        const data = Array.from({ length: 1000 }, (_, index) => ({ id: `item-${index}` }));
        const getFixedItemSize = mock(() => 64);
        const renderItem = ({ item }: { item: { id: string } }) => <Text>{item.id}</Text>;
        const { LegendList } = await import("../../src/components/LegendList?props-test-initial-fixed-size-window");

        render(
            <LegendList
                data={data}
                estimatedItemSize={64}
                getFixedItemSize={getFixedItemSize}
                keyExtractor={(item: { id: string }) => item.id}
                recycleItems={false}
                renderItem={renderItem}
            />,
        );

        expect(getFixedItemSize).not.toHaveBeenCalled();
    });

    it("does not treat alwaysRender as an initial exact-layout requirement", async () => {
        const data = Array.from({ length: 1000 }, (_, index) => ({ id: `item-${index}` }));
        const getFixedItemSize = mock(() => 64);
        const renderItem = ({ item }: { item: { id: string } }) => <Text>{item.id}</Text>;
        const { LegendList } = await import(
            "../../src/components/LegendList?props-test-always-render-fixed-size-window"
        );

        render(
            <LegendList
                alwaysRender={{ bottom: 1, indices: [500], top: 1 }}
                data={data}
                estimatedItemSize={64}
                getFixedItemSize={getFixedItemSize}
                keyExtractor={(item: { id: string }) => item.id}
                recycleItems={false}
                renderItem={renderItem}
            />,
        );

        expect(getFixedItemSize).not.toHaveBeenCalled();
    });

    it("resolves only anchoredEndSpace tail fixed sizes after layout is known", async () => {
        const data = Array.from({ length: 1000 }, (_, index) => ({ id: `item-${index}` }));
        const getFixedItemSize = mock(() => 64);
        const renderItem = ({ item }: { item: { id: string } }) => <Text>{item.id}</Text>;
        const { LegendList } = await import(
            "../../src/components/LegendList?props-test-anchored-tail-fixed-size-window"
        );

        render(
            <LegendList
                anchoredEndSpace={{ anchorIndex: 998 }}
                data={data}
                estimatedItemSize={64}
                getFixedItemSize={getFixedItemSize}
                keyExtractor={(item: { id: string }) => item.id}
                recycleItems={false}
                renderItem={renderItem}
            />,
        );

        const ctx = await getContextFromRender();
        expect(getFixedItemSize).not.toHaveBeenCalled();

        ctx.state.scrollLength = 200;
        maybeUpdateAnchoredEndSpace(ctx);

        expect(getFixedItemSize.mock.calls.map(([, index]) => index)).toEqual([998, 999]);
        expect(ctx.values.get("anchoredEndSpaceSize")).toBe(72);
    });

    it("keeps a full anchoredEndSpace tail scan separate from the initial layout seed", async () => {
        const data = Array.from({ length: 1000 }, (_, index) => ({ id: `item-${index}` }));
        const getFixedItemSize = mock(() => 64);
        const renderItem = ({ item }: { item: { id: string } }) => <Text>{item.id}</Text>;
        const { LegendList } = await import("../../src/components/LegendList?props-test-anchored-full-tail-fixed-size");

        render(
            <LegendList
                anchoredEndSpace={{ anchorIndex: 0 }}
                data={data}
                estimatedItemSize={64}
                getFixedItemSize={getFixedItemSize}
                keyExtractor={(item: { id: string }) => item.id}
                recycleItems={false}
                renderItem={renderItem}
            />,
        );

        const ctx = await getContextFromRender();
        expect(getFixedItemSize).not.toHaveBeenCalled();

        ctx.state.scrollLength = 200;
        maybeUpdateAnchoredEndSpace(ctx);

        expect(getFixedItemSize).toHaveBeenCalledTimes(data.length);
        expect(getFixedItemSize.mock.calls[0][1]).toBe(0);
        expect(getFixedItemSize.mock.calls.at(-1)?.[1]).toBe(data.length - 1);
        expect(ctx.values.get("anchoredEndSpaceSize")).toBe(0);
    });

    it("registers internal end scrolling without creating a public imperative handle", async () => {
        const data = [{ id: "item-1", label: "Alpha" }];
        const renderItem = ({ item }: { item: { label: string } }) => <Text>{item.label}</Text>;
        const { LegendList } = await import("../../src/components/LegendList?props-test-internal-imperative-runner");

        const rendered = render(
            <LegendList
                data={data}
                estimatedItemSize={100}
                keyExtractor={(item: { id: string }) => item.id}
                recycleItems={false}
                renderItem={renderItem}
            />,
        );
        const ctx = await getContextFromRender();

        expect(ctx.state.scrollRequest).toBeUndefined();
        expect(typeof ctx.scrollToEnd).toBe("function");
        rendered.unmount();
    });

    it("prepares the reached-edge gate when a native drag begins", async () => {
        const data = [{ id: "item-1", label: "Alpha" }];
        const renderItem = ({ item }: { item: { label: string } }) => <Text>{item.label}</Text>;
        const { LegendList } = await import("../../src/components/LegendList?props-test-edge-drag-rearm");

        const rendered = render(
            <LegendList
                data={data}
                estimatedItemSize={100}
                keyExtractor={(item: { id: string }) => item.id}
                recycleItems={false}
                renderItem={renderItem}
            />,
        );
        const state = await getStateFromRender();
        state.edgeReachedGate = "closed";

        act(() => {
            lastListProps.onInternalScrollBeginDrag({ nativeEvent: {} });
        });

        expect(state.edgeReachedGate).toBe("prepared");
        rendered.unmount();
    });

    it("cancels pending initial alignment when a native drag begins", async () => {
        const data = [{ id: "item-1", label: "Alpha" }];
        const renderItem = ({ item }: { item: { label: string } }) => <Text>{item.label}</Text>;
        const { LegendList } = await import("../../src/components/LegendList?props-test-initial-drag-cancel");

        const rendered = render(
            <LegendList
                data={data}
                estimatedItemSize={100}
                keyExtractor={(item: { id: string }) => item.id}
                recycleItems={false}
                renderItem={renderItem}
            />,
        );
        const state = await getStateFromRender();
        for (const lastRequestOffset of [undefined, 600]) {
            state.initialScrollAnchor = { contentOffset: 640, kind: "end", lastRequestOffset };
            state.scheduledWork.frame(() => {}, WorkKey.initialScrollAlignment);
            act(() => {
                lastListProps.onInternalScrollBeginDrag({ nativeEvent: {} });
            });
            expect(state.initialScrollAnchor).toBeUndefined();
            expect(state.scheduledWork.has(WorkKey.initialScrollAlignment)).toBe(false);
        }
        rendered.unmount();
    });

    for (const maintaining of ["animated", "pending-animated", "instant", "pending-instant"] as const) {
        it(`cancels ${maintaining} end following when a native drag begins`, async () => {
            const data = [{ id: "item-1", label: "Alpha" }];
            const renderItem = ({ item }: { item: { label: string } }) => <Text>{item.label}</Text>;
            const resolveScroll = mock(() => {});
            const { LegendList } = await import("../../src/components/LegendList?props-test-maintain-end-drag-cancel");

            const rendered = render(
                <LegendList
                    data={data}
                    estimatedItemSize={100}
                    keyExtractor={(item: { id: string }) => item.id}
                    recycleItems={false}
                    renderItem={renderItem}
                />,
            );
            const state = await getStateFromRender();
            state.maintainingScrollAtEnd = maintaining;
            state.pendingMaintainScrollAtEnd = true;
            state.scrollRequest = { resolve: resolveScroll };
            state.scrollingTo = { animated: maintaining.includes("animated"), isScrollToEnd: true, offset: 100 };

            act(() => {
                lastListProps.onInternalScrollBeginDrag({ nativeEvent: {} });
            });

            expect(resolveScroll).toHaveBeenCalledTimes(1);
            expect(state.scrollingTo).toBeUndefined();
            expect(state.maintainingScrollAtEnd).toBeUndefined();
            expect(state.pendingMaintainScrollAtEnd).toBe(false);
            rendered.unmount();
        });
    }

    it("cancels an imperative target when native user dragging begins", async () => {
        const data = [{ id: "item-1", label: "Alpha" }];
        const renderItem = ({ item }: { item: { label: string } }) => <Text>{item.label}</Text>;
        const resolveScroll = mock(() => {});
        const { LegendList } = await import("../../src/components/LegendList?props-test-pending-maintain-drag");

        const rendered = render(
            <LegendList
                data={data}
                estimatedItemSize={100}
                keyExtractor={(item: { id: string }) => item.id}
                recycleItems={false}
                renderItem={renderItem}
            />,
        );
        const state = await getStateFromRender();
        const scrollingTo = { animated: true, offset: 100 };
        state.maintainingScrollAtEnd = "pending-animated";
        state.scrollRequest = { resolve: resolveScroll };
        state.scrollingTo = scrollingTo;

        act(() => {
            lastListProps.onInternalScrollBeginDrag({ nativeEvent: {} });
        });

        expect(resolveScroll).toHaveBeenCalledTimes(1);
        expect(state.scrollingTo).toBeUndefined();
        expect(state.maintainingScrollAtEnd).toBeUndefined();
        rendered.unmount();
    });

    it("calls current native scroll lifecycle props from stable internal handlers", async () => {
        const data = [{ id: "item-1", label: "Alpha" }];
        const renderItem = ({ item }: { item: { label: string } }) => <Text>{item.label}</Text>;
        const dragCalls: string[] = [];
        const dragEndCalls: string[] = [];
        const momentumCalls: string[] = [];
        const { LegendList } = await import("../../src/components/LegendList?props-test-current-scroll-callbacks");
        const renderList = (version: string) => (
            <LegendList
                data={data}
                estimatedItemSize={100}
                keyExtractor={(item: { id: string }) => item.id}
                onMomentumScrollEnd={() => momentumCalls.push(version)}
                onScrollBeginDrag={() => dragCalls.push(version)}
                onScrollEndDrag={() => dragEndCalls.push(version)}
                recycleItems={false}
                renderItem={renderItem}
            />
        );
        const rendered = render(renderList("first"));
        const state = await getStateFromRender();

        act(() => {
            lastListProps.onInternalScrollBeginDrag({ nativeEvent: {} });
            expect(state.isDragging).toBe(true);
            lastListProps.onInternalScrollEndDrag({ nativeEvent: { contentOffset: { x: 0, y: 0 } } });
            expect(state.isDragging).toBe(false);
            lastListProps.onMomentumScrollEnd({ nativeEvent: { contentOffset: { x: 0, y: 0 } } });
        });

        rendered.rerender(renderList("next"));

        act(() => {
            lastListProps.onInternalScrollBeginDrag({ nativeEvent: {} });
            expect(state.isDragging).toBe(true);
            lastListProps.onInternalScrollEndDrag({ nativeEvent: { contentOffset: { x: 0, y: 0 } } });
            expect(state.isDragging).toBe(false);
            lastListProps.onMomentumScrollEnd({ nativeEvent: { contentOffset: { x: 0, y: 0 } } });
        });

        expect(dragCalls).toEqual(["first", "next"]);
        expect(dragEndCalls).toEqual(["first", "next"]);
        expect(momentumCalls).toEqual(["first", "next"]);
        rendered.unmount();
    });

    it("clears tracked timeouts on unmount", async () => {
        const data = [{ id: "item-1", label: "Alpha" }];
        const renderItem = ({ item }: { item: { label: string } }) => <Text>{item.label}</Text>;
        const { LegendList } = await import("../../src/components/LegendList?props-test-timeout-cleanup");

        const rendered = render(
            <LegendList
                data={data}
                estimatedItemSize={100}
                keyExtractor={(item: { id: string }) => item.id}
                recycleItems={false}
                renderItem={renderItem}
            />,
        );
        const state = await getStateFromRender();
        state.scheduledWork.timeout(() => {}, 1000, WorkKey.adaptiveRender);

        rendered.unmount();

        expect(state.scheduledWork.has(WorkKey.adaptiveRender)).toBe(false);
    });

    it("cancels and settles imperative scroll work on unmount", async () => {
        const data = [{ id: "item-1", label: "Alpha" }];
        const renderItem = ({ item }: { item: { label: string } }) => <Text>{item.label}</Text>;
        const { LegendList } = await import("../../src/components/LegendList?props-test-imperative-scroll-cleanup");
        const originalCancelAnimationFrame = globalThis.cancelAnimationFrame;
        const cancelCalls: number[] = [];
        const cancelPlatformCompletion = mock(() => {});
        const resolveScroll = mock(() => {});
        globalThis.cancelAnimationFrame = ((id: number) => {
            cancelCalls.push(id);
        }) as typeof cancelAnimationFrame;

        try {
            const rendered = render(
                <LegendList
                    data={data}
                    estimatedItemSize={100}
                    keyExtractor={(item: { id: string }) => item.id}
                    recycleItems={false}
                    renderItem={renderItem}
                />,
            );
            const ctx = await getContextFromRender();
            const state = ctx.state;
            set$(ctx, "isScrollActive", true);
            const lifecycleState = state as any;
            lifecycleState.scheduledWork.register(WorkKey.checkFinishedScrollFrame, () => cancelAnimationFrame(0));
            lifecycleState.scheduledWork.register(WorkKey.platformScrollCompletion, cancelPlatformCompletion);
            lifecycleState.scrollRequest = { pendingEnd: () => {}, resolve: resolveScroll, waiting: true };
            lifecycleState.scrollingTo = { animated: false, offset: 100 };
            lifecycleState.scrollTargetPinnedRange = { end: 1, start: 0 };

            rendered.unmount();

            expect(cancelCalls).toEqual([0]);
            expect(cancelPlatformCompletion).toHaveBeenCalledTimes(1);
            expect(resolveScroll).toHaveBeenCalledTimes(1);
            expect(lifecycleState.scrollRequest).toBeUndefined();
            expect(lifecycleState.scrollRequest?.pendingEnd).toBeUndefined();
            expect(lifecycleState.scrollingTo).toBeUndefined();
            expect(lifecycleState.scrollTargetPinnedRange).toBeUndefined();
            expect(peek$(ctx, "isScrollActive")).toBe(false);
        } finally {
            globalThis.cancelAnimationFrame = originalCancelAnimationFrame;
        }
    });

    it("cancels queued full drawDistance prewarm on unmount", async () => {
        const data = [{ id: "item-1", label: "Alpha" }];
        const renderItem = ({ item }: { item: { label: string } }) => <Text>{item.label}</Text>;
        const { LegendList } = await import("../../src/components/LegendList?props-test-draw-distance-cleanup");
        const originalCancelAnimationFrame = globalThis.cancelAnimationFrame;
        const cancelCalls: number[] = [];
        globalThis.cancelAnimationFrame = (id: number) => {
            cancelCalls.push(id);
        };

        try {
            const rendered = render(
                <LegendList
                    data={data}
                    estimatedItemSize={100}
                    keyExtractor={(item: { id: string }) => item.id}
                    recycleItems={false}
                    renderItem={renderItem}
                />,
            );
            const state = await getStateFromRender();
            state.scheduledWork.frame(() => {}, WorkKey.fullDrawDistancePrewarm);

            rendered.unmount();

            expect(cancelCalls).toHaveLength(1);
            expect(state.scheduledWork.has(WorkKey.fullDrawDistancePrewarm)).toBe(false);
        } finally {
            globalThis.cancelAnimationFrame = originalCancelAnimationFrame;
        }
    });

    it("stores the derived scroll-axis gap on context", async () => {
        const data = [{ id: "item-1", label: "Alpha" }];
        const renderItem = ({ item }: { item: { label: string } }) => <Text>{item.label}</Text>;
        const { LegendList } = await import("../../src/components/LegendList?props-test-scroll-axis-gap");
        const renderList = (horizontal?: boolean) => (
            <LegendList
                contentContainerStyle={{ columnGap: 16, gap: 10, rowGap: 12 }}
                data={data}
                estimatedItemSize={100}
                horizontal={horizontal}
                keyExtractor={(item: { id: string }) => item.id}
                recycleItems={false}
                renderItem={renderItem}
            />
        );

        const rendered = render(renderList(true));
        const ctx = await getContextFromRender();

        expect(ctx.scrollAxisGap).toBe(16);

        rendered.rerender(renderList());

        expect(ctx.scrollAxisGap).toBe(12);

        rendered.unmount();
    });

    it("invalidates cached item sizes when the scroll-axis gap changes", async () => {
        const data = [{ id: "item-1", label: "Alpha" }];
        const renderItem = ({ item }: { item: { label: string } }) => <Text>{item.label}</Text>;
        const { LegendList } = await import("../../src/components/LegendList?props-test-scroll-axis-gap-cache");
        const renderList = (gap: number) => (
            <LegendList
                contentContainerStyle={{ rowGap: gap }}
                data={data}
                estimatedItemSize={100}
                keyExtractor={(item: { id: string }) => item.id}
                recycleItems={false}
                renderItem={renderItem}
            />
        );

        const rendered = render(renderList(12));
        const ctx = await getContextFromRender();
        const state = ctx.state;

        state.sizes.set("item-1", 112);
        state.sizesKnown.set("item-1", 112);
        state.totalSize = 112;
        set$(ctx, "totalSize", 112);

        rendered.rerender(renderList(24));

        expect(ctx.scrollAxisGap).toBe(24);
        expect(state.sizes.size).toBe(0);
        expect(state.sizesKnown.size).toBe(0);

        rendered.unmount();
    });

    it("invalidates cached item sizes when the scroll axis changes without a gap change", async () => {
        const data = [{ id: "item-1", label: "Alpha" }];
        const renderItem = ({ item }: { item: { label: string } }) => <Text>{item.label}</Text>;
        const { LegendList } = await import("../../src/components/LegendList?props-test-scroll-axis-cache");
        const renderList = (horizontal?: boolean) => (
            <LegendList
                data={data}
                estimatedItemSize={100}
                horizontal={horizontal}
                keyExtractor={(item: { id: string }) => item.id}
                recycleItems={false}
                renderItem={renderItem}
            />
        );

        const rendered = render(renderList());
        const ctx = await getContextFromRender();
        const state = ctx.state;

        state.sizes.set("item-1", 120);
        state.sizesKnown.set("item-1", 120);
        state.totalSize = 120;
        set$(ctx, "totalSize", 120);

        rendered.rerender(renderList(true));

        expect(state.sizes.size).toBe(0);
        expect(state.sizesKnown.size).toBe(0);
        expect(state.layout).toBeDefined();

        rendered.unmount();
    });

    it("does not rescan fixed-size hints on unrelated rerenders", async () => {
        const data = Array.from({ length: 1000 }, (_, index) => ({
            id: `item-${index}`,
            label: `Item ${index}`,
        }));
        const getFixedItemSize = mock(() => 64);
        const keyExtractor = (item: { id: string }) => item.id;
        const renderItem = ({ item }: { item: { label: string } }) => <Text>{item.label}</Text>;
        const { LegendList } = await import("../../src/components/LegendList?props-test-fixed-size-rerender");
        const renderList = (onLoad?: () => void) => (
            <LegendList
                data={data}
                estimatedItemSize={64}
                getFixedItemSize={getFixedItemSize}
                keyExtractor={keyExtractor}
                onLoad={onLoad}
                recycleItems={false}
                renderItem={renderItem}
            />
        );

        const rendered = render(renderList());
        await flushAsync();
        const callsAfterMount = getFixedItemSize.mock.calls.length;

        rendered.rerender(renderList(() => {}));
        await flushAsync();

        expect(callsAfterMount).toBe(0);
        expect(getFixedItemSize.mock.calls.length).toBe(callsAfterMount);

        rendered.unmount();
    });

    it("does not rebuild prefix layout for inline callback identities on unrelated rerenders", async () => {
        const data = Array.from({ length: 1000 }, (_, index) => ({
            id: `item-${index}`,
            kind: index % 2 === 0 ? "even" : "odd",
            label: `Item ${index}`,
        }));
        const getFixedItemSize = mock((_item: (typeof data)[number], _index: number, itemType?: string) =>
            itemType === "even" ? 64 : 72,
        );
        const getItemType = mock((item: (typeof data)[number]) => item.kind);
        const keyExtractor = mock((item: (typeof data)[number]) => item.id);
        const renderItem = ({ item }: { item: { label: string } }) => <Text>{item.label}</Text>;
        const { LegendList } = await import("../../src/components/LegendList?props-test-inline-callback-rerender");
        const consoleWarnSpy = mock(() => {});
        const originalWarn = console.warn;
        const renderList = (onLoad?: () => void) => (
            <LegendList
                data={data}
                estimatedItemSize={68}
                getFixedItemSize={(item, index, itemType) => getFixedItemSize(item, index, itemType)}
                getItemType={(item, index) => getItemType(item, index)}
                keyExtractor={(item) => keyExtractor(item)}
                onLoad={onLoad}
                recycleItems={false}
                renderItem={renderItem}
            />
        );

        console.warn = consoleWarnSpy as any;
        try {
            const rendered = render(renderList());
            await flushAsync();
            const fixedSizeCallsAfterMount = getFixedItemSize.mock.calls.length;
            const itemTypeCallsAfterMount = getItemType.mock.calls.length;
            const keyExtractorCallsAfterMount = keyExtractor.mock.calls.length;

            rendered.rerender(renderList(() => {}));
            await flushAsync();

            expect(fixedSizeCallsAfterMount).toBe(0);
            expect(itemTypeCallsAfterMount).toBe(0);
            expect(keyExtractorCallsAfterMount).toBeLessThan(data.length);
            expect(getFixedItemSize.mock.calls.length).toBe(fixedSizeCallsAfterMount);
            expect(getItemType.mock.calls.length).toBe(itemTypeCallsAfterMount);
            expect(keyExtractor.mock.calls.length).toBe(keyExtractorCallsAfterMount);
            expect(consoleWarnSpy).toHaveBeenCalledWith(
                "[legend-list] keyExtractor changed identity without a data change. Pass a stable keyExtractor because item identity is only recomputed during data changes.",
            );

            rendered.unmount();
        } finally {
            console.warn = originalWarn;
        }
    });

    for (const columns of [1, 2]) {
        for (const change of ["estimate", "append", "trim"] as const) {
            it(`keeps the exact seek prefix after a tail or estimate change (${change}, ${columns} columns)`, async () => {
                const { LegendList } = await import("../../src/components/LegendList?seek-prefix-update");
                const data = Array.from({ length: 512 }, (_, id) => ({ id }));
                const size = mock(({ id }: { id: number }) => 40 + (id % 3) * 10);
                const key = ({ id }: { id: number }) => String(id);
                const snapToIndices = [400];
                const list = (rows: typeof data, estimate = 47) => (
                    <LegendList
                        data={rows}
                        estimatedItemSize={estimate}
                        getFixedItemSize={size}
                        keyExtractor={key}
                        numColumns={columns}
                        renderItem={() => null}
                        snapToIndices={snapToIndices}
                    />
                );
                const rendered = render(list(data));
                act(() => lastListProps.onLayout(layoutEvent));
                await flushAsync();
                const ctx = await getContextFromRender();
                const store = ctx.state.layout!;
                act(() => scrollToIndex(ctx, { animated: false, index: 400 }));
                const offset = store.getOffset(400);
                expect(ctx.state.idCache[300]).toBeUndefined();
                size.mockClear();

                if (change === "estimate") rendered.rerender(list(data, 70));
                else rendered.rerender(list(change === "append" ? [...data, { id: 512 }] : data.slice(0, -5)));
                await flushAsync();
                expect(store.getOffset(400)).toBe(offset);
                expect(ctx.values.get("snapToOffsets")).toEqual([offset]);
                expect(ctx.state.idCache[300]).toBeUndefined();
                expect(size.mock.calls.length).toBeLessThan(30);
                rendered.unmount();
            });
        }
    }

    it("syncs public totals after an exact prefix-layout estimate rebuild", async () => {
        const data = [
            { id: "item-1", label: "Alpha" },
            { id: "item-2", label: "Beta" },
            { id: "item-3", label: "Gamma" },
        ];
        const keyExtractor = (item: { id: string }) => item.id;
        const renderItem = ({ item }: { item: { label: string } }) => <Text>{item.label}</Text>;
        const { LegendList } = await import("../../src/components/LegendList?props-test-prefix-exact-sync");
        const renderList = (estimatedItemSize: number) => (
            <LegendList
                data={data}
                estimatedItemSize={estimatedItemSize}
                keyExtractor={keyExtractor}
                recycleItems={false}
                renderItem={renderItem}
                snapToIndices={[0, 2]}
            />
        );

        const rendered = render(renderList(100));
        const ctx = await getContextFromRender();

        expect(ctx.state.totalSize).toBe(300);
        expect(ctx.values.get("snapToOffsets")).toEqual([0, 200]);

        rendered.rerender(renderList(80));
        await flushAsync();

        expect(ctx.state.layout?.getTotalSize()).toBe(240);
        expect(ctx.state.totalSize).toBe(240);
        expect(ctx.values.get("totalSize")).toBe(240);
        expect(ctx.values.get("snapToOffsets")).toEqual([0, 160]);

        rendered.unmount();
    });

    it("keeps prefix layout active after keyless data changes reset layout", async () => {
        const initialData = [{ label: "Alpha" }, { label: "Beta" }];
        const nextData = [{ label: "Gamma" }, { label: "Delta" }, { label: "Epsilon" }];
        const renderItem = ({ item }: { item: { label: string } }) => <Text>{item.label}</Text>;
        const { LegendList } = await import("../../src/components/LegendList?props-test-keyless-prefix-reset");
        const renderList = (data: typeof initialData | typeof nextData, estimatedItemSize = 100) => (
            <LegendList
                data={data}
                estimatedItemSize={estimatedItemSize}
                recycleItems={false}
                renderItem={renderItem}
            />
        );

        const rendered = render(renderList(initialData));
        const ctx = await getContextFromRender();

        expect(ctx.state.layout).toBeDefined();

        rendered.rerender(renderList(nextData));
        await flushAsync();

        expect(ctx.state.layout).toBeDefined();
        expect(ctx.state.layout?.length).toBe(nextData.length);
        expect(ctx.state.layout?.getMeasuredCount()).toBe(0);
        expect(ctx.state.layout?.getMeasuredCount()).toBe(0);

        rendered.rerender(renderList(nextData, 80));
        await flushAsync();

        expect(ctx.state.layout).toBeDefined();
        expect(ctx.state.layout?.getEstimatedSize()).toBe(80);

        rendered.unmount();
    });

    it("calls warnDevOnce when recycleItems is omitted", async () => {
        const consoleWarnSpy = mock(() => {});
        const originalWarn = console.warn;
        console.warn = consoleWarnSpy as any;
        const data = [
            { id: "item-1", label: "Alpha" },
            { id: "item-2", label: "Beta" },
        ];
        const { LegendList } = await import("../../src/components/LegendList?props-test-recycle-warning");

        try {
            const rendered = render(
                <LegendList
                    data={data}
                    estimatedItemSize={100}
                    keyExtractor={(item: { id: string }) => item.id}
                    renderItem={({ item }: { item: { label: string } }) => <Text>{item.label}</Text>}
                />,
            );

            expect(consoleWarnSpy).toHaveBeenCalledTimes(1);
            expect(consoleWarnSpy).toHaveBeenCalledWith(
                "[legend-list] recycleItems was not provided, so it defaults to false. Set recycleItems explicitly to true for better performance with recycling-aware rows, or false to preserve remount-on-reuse behavior.",
            );

            rendered.unmount();
        } finally {
            console.warn = originalWarn;
        }
    });

    it("does not call warnDevOnce when recycleItems is explicit", async () => {
        const consoleWarnSpy = mock(() => {});
        const originalWarn = console.warn;
        console.warn = consoleWarnSpy as any;
        const data = [
            { id: "item-1", label: "Alpha" },
            { id: "item-2", label: "Beta" },
        ];
        const { LegendList } = await import("../../src/components/LegendList?props-test-recycle-explicit");

        try {
            const renderedTrue = render(
                <LegendList
                    data={data}
                    estimatedItemSize={100}
                    keyExtractor={(item: { id: string }) => item.id}
                    recycleItems
                    renderItem={({ item }: { item: { label: string } }) => <Text>{item.label}</Text>}
                />,
            );
            const renderedFalse = render(
                <LegendList
                    data={data}
                    estimatedItemSize={100}
                    keyExtractor={(item: { id: string }) => item.id}
                    recycleItems={false}
                    renderItem={({ item }: { item: { label: string } }) => <Text>{item.label}</Text>}
                />,
            );

            expect(consoleWarnSpy).not.toHaveBeenCalled();

            renderedTrue.unmount();
            renderedFalse.unmount();
        } finally {
            console.warn = originalWarn;
        }
    });

    it("warns when anchoredEndSpace is used with multiple columns", async () => {
        const consoleWarnSpy = mock(() => {});
        const originalWarn = console.warn;
        console.warn = consoleWarnSpy as any;
        const data = [
            { id: "item-1", label: "Alpha" },
            { id: "item-2", label: "Beta" },
        ];
        const { LegendList } = await import("../../src/components/LegendList?props-test-anchored-columns-warning");

        try {
            const singleColumn = render(
                <LegendList
                    anchoredEndSpace={{ anchorIndex: 0 }}
                    data={data}
                    estimatedItemSize={100}
                    keyExtractor={(item: { id: string }) => item.id}
                    recycleItems={false}
                    renderItem={({ item }: { item: { label: string } }) => <Text>{item.label}</Text>}
                />,
            );

            expect(consoleWarnSpy).not.toHaveBeenCalled();
            singleColumn.unmount();

            const multipleColumns = render(
                <LegendList
                    anchoredEndSpace={{ anchorIndex: 0 }}
                    data={data}
                    estimatedItemSize={100}
                    keyExtractor={(item: { id: string }) => item.id}
                    numColumns={2}
                    recycleItems={false}
                    renderItem={({ item }: { item: { label: string } }) => <Text>{item.label}</Text>}
                />,
            );

            expect(consoleWarnSpy).toHaveBeenCalledTimes(1);
            expect(consoleWarnSpy).toHaveBeenCalledWith(
                "[legend-list] anchoredEndSpace is only supported when numColumns is 1. Using it with multiple columns may produce incorrect anchored spacing.",
            );
            multipleColumns.unmount();
        } finally {
            console.warn = originalWarn;
        }
    });

    it("warns and normalizes invalid numColumns", async () => {
        const consoleWarnSpy = mock(() => {});
        const originalWarn = console.warn;
        console.warn = consoleWarnSpy as any;
        const data = [
            { id: "item-1", label: "Alpha" },
            { id: "item-2", label: "Beta" },
        ];
        const { LegendList } = await import("../../src/components/LegendList?props-test-invalid-num-columns");

        try {
            const rendered = render(
                <LegendList
                    data={data}
                    estimatedItemSize={100}
                    keyExtractor={(item: { id: string }) => item.id}
                    numColumns={0}
                    recycleItems={false}
                    renderItem={({ item }: { item: { label: string } }) => <Text>{item.label}</Text>}
                />,
            );
            const ctx = await getContextFromRender();

            expect(consoleWarnSpy).toHaveBeenCalledWith(
                "[legend-list] numColumns must be a positive integer. Received 0; using 1 instead.",
            );
            expect(ctx.state.props.numColumns).toBe(1);
            expect(ctx.values.get(Signal.numColumns)).toBe(1);
            expect(ctx.state.layout).toBeDefined();

            rendered.unmount();
        } finally {
            console.warn = originalWarn;
        }
    });

    it("clears stale first-render layout caches before rebuilding positions", async () => {
        const initialData = [
            { id: "a", label: "Alpha" },
            { id: "b", label: "Beta" },
        ];
        const nextData = [
            { id: "b", label: "Beta" },
            { id: "c", label: "Gamma" },
            { id: "a", label: "Alpha" },
        ];
        const consoleErrorSpy = mock(() => {});
        const originalError = console.error;
        console.error = consoleErrorSpy as any;
        const { LegendList } = await import("../../src/components/LegendList?props-test-stale-first-cache");

        try {
            const renderList = (data: typeof initialData | typeof nextData) => (
                <LegendList
                    data={data}
                    estimatedItemSize={100}
                    keyExtractor={(item: { id: string }) => item.id}
                    numColumns={2}
                    recycleItems={false}
                    renderItem={({ item }: { item: { label: string } }) => <Text>{item.label}</Text>}
                />
            );
            const rendered = render(renderList(initialData));
            const state = await getStateFromRender();

            state.isFirst = true;
            state.idCache[0] = "a";
            state.idCache[1] = "b";
            state.indexByKey.set("a", 0);
            state.indexByKey.set("b", 1);
            setLayoutValue(state, "positions", 0, 0);
            setLayoutValue(state, "positions", 1, 100);
            setLayoutValue(state, "columns", 0, 1);
            setLayoutValue(state, "columns", 1, 1);
            setLayoutValue(state, "columnSpans", 0, 1);
            setLayoutValue(state, "columnSpans", 1, 1);

            rendered.rerender(renderList(nextData));

            const overlappingKeyErrors = consoleErrorSpy.mock.calls.filter(([message]) =>
                String(message).includes("Detected overlapping key"),
            );
            expect(overlappingKeyErrors).toHaveLength(0);
            expect(state.idCache).toEqual([]);
            expect(state.indexByKey.size).toBe(0);
            expect(state.layout).toBeDefined();
            rendered.unmount();
        } finally {
            console.error = originalError;
        }
    });

    it("does not install a public throttled onScroll when scrollEventThrottle is set without onScroll", async () => {
        const data = [
            { id: "item-1", label: "Alpha" },
            { id: "item-2", label: "Beta" },
        ];
        const { LegendList } = await import("../../src/components/LegendList?props-test-throttle-without-onscroll");

        const rendered = render(
            <LegendList
                data={data}
                estimatedItemSize={100}
                keyExtractor={(item: { id: string }) => item.id}
                recycleItems={false}
                renderItem={({ item }: { item: { label: string } }) => <Text>{item.label}</Text>}
                scrollEventThrottle={16}
            />,
        );

        expect(lastListProps.onScroll).toBeDefined();

        expect(() =>
            lastListProps.onScroll({
                nativeEvent: {
                    contentOffset: { x: 0, y: 32 },
                    contentSize: { height: 200, width: 320 },
                    layoutMeasurement: { height: 200, width: 320 },
                },
            }),
        ).not.toThrow();

        const state = await getStateFromRender();
        expect(state.props.onScroll).toBeUndefined();

        rendered.unmount();
    });

    it("computes sparse snap offsets for targets outside the rendered viewport", async () => {
        const data = Array.from({ length: 40 }, (_, index) => ({
            id: `item-${index}`,
            label: `Item ${index}`,
        }));
        const { LegendList } = await import("../../src/components/LegendList?props-test-sparse-snap-indices");

        const rendered = render(
            <LegendList
                data={data}
                estimatedItemSize={296}
                getFixedItemSize={() => 296}
                horizontal
                keyExtractor={(item: { id: string }) => item.id}
                recycleItems
                renderItem={({ item }: { item: { label: string } }) => <Text>{item.label}</Text>}
                snapToIndices={[0, 12, 24, 36]}
            />,
        );

        await flushAsync();
        await act(async () => {
            lastListProps?.onLayout?.({
                nativeEvent: { layout: { height: 200, width: 696, x: 0, y: 0 } },
            } as any);
        });
        await flushAsync();

        const ctx = await getContextFromRender();
        expect(lastListProps?.snapToIndices).toEqual([0, 12, 24, 36]);
        expect(ctx.values.get("snapToOffsets")).toEqual([0, 3552, 7104, 10656]);
        expect(ctx.state.startBuffered).toBe(0);
        expect(ctx.state.endBuffered).toBeLessThan(12);

        rendered.unmount();
    });

    it("does not issue a mount content offset when no initial scroll is configured", async () => {
        const data = [
            { id: "item-1", label: "Alpha" },
            { id: "item-2", label: "Beta" },
        ];
        const { LegendList } = await import("../../src/components/LegendList?props-test-no-initial-scroll");

        const rendered = render(
            <LegendList
                data={data}
                estimatedItemSize={100}
                keyExtractor={(item: { id: string }) => item.id}
                recycleItems={false}
                renderItem={({ item }: { item: { label: string } }) => <Text>{item.label}</Text>}
            />,
        );

        await getStateFromRender();
        expect(lastListProps.initialContentOffset).toBeUndefined();

        rendered.unmount();
    });

    it("sets readyToRender after layout when no initial scroll is configured", async () => {
        const data = [
            { id: "item-1", label: "Alpha" },
            { id: "item-2", label: "Beta" },
        ];
        const onLoadCalls: number[] = [];
        const { LegendList } = await import("../../src/components/LegendList?props-test-ready-no-initial-scroll");

        const rendered = render(
            <LegendList
                data={data}
                estimatedItemSize={100}
                keyExtractor={(item: { id: string }) => item.id}
                onLoad={({ elapsedTimeInMs }) => onLoadCalls.push(elapsedTimeInMs)}
                recycleItems={false}
                renderItem={({ item }: { item: { label: string } }) => <Text>{item.label}</Text>}
            />,
        );

        const ctx = await getContextFromRender();
        expect(ctx.values.get("readyToRender")).toBeUndefined();

        await act(async () => {
            setDidLayout(ctx);
        });
        await flushAsync();

        expect(ctx.values.get("readyToRender")).toBe(true);
        expect(onLoadCalls).toHaveLength(1);

        rendered.unmount();
    });

    it("forwards experimental_hideItemsUntilMeasured to internal props", async () => {
        const data = [
            { id: "item-1", label: "Alpha" },
            { id: "item-2", label: "Beta" },
        ];
        const { LegendList } = await import("../../src/components/LegendList?props-test-hide-items-until-measured");

        const renderList = (experimental_hideItemsUntilMeasured?: boolean) => (
            <LegendList
                data={data}
                estimatedItemSize={100}
                experimental_hideItemsUntilMeasured={experimental_hideItemsUntilMeasured}
                keyExtractor={(item: { id: string }) => item.id}
                recycleItems={false}
                renderItem={({ item }: { item: { label: string } }) => <Text>{item.label}</Text>}
            />
        );

        const rendered = render(renderList(true));
        const ctx = await getContextFromRender();
        expect(ctx.state.props.hideItemsUntilMeasured).toBe(true);

        await act(async () => {
            rendered.rerender(renderList(undefined));
        });
        expect(ctx.state.props.hideItemsUntilMeasured).toBeUndefined();

        rendered.unmount();
    });

    it("clears hidden containers when experimental_hideItemsUntilMeasured is turned off", async () => {
        const data = [
            { id: "item-1", label: "Alpha" },
            { id: "item-2", label: "Beta" },
        ];
        const { LegendList } = await import("../../src/components/LegendList?props-test-hide-items-reset");

        const renderList = (experimental_hideItemsUntilMeasured?: boolean) => (
            <LegendList
                data={data}
                estimatedItemSize={100}
                experimental_hideItemsUntilMeasured={experimental_hideItemsUntilMeasured}
                keyExtractor={(item: { id: string }) => item.id}
                recycleItems={false}
                renderItem={({ item }: { item: { label: string } }) => <Text>{item.label}</Text>}
            />
        );

        const rendered = render(renderList(true));
        const ctx = await getContextFromRender();

        // Simulate a container left hidden because its measurement never landed.
        await act(async () => {
            set$(ctx, "containerLayoutReady0", false);
            set$(ctx, "containerLayoutReady1", false);
        });
        expect(peek$(ctx, "containerLayoutReady0")).toBe(false);

        // Opting out must not strand those containers invisible forever.
        await act(async () => {
            rendered.rerender(renderList(false));
        });
        expect(peek$(ctx, "containerLayoutReady0")).toBeUndefined();
        expect(peek$(ctx, "containerLayoutReady1")).toBeUndefined();

        rendered.unmount();
    });

    it("uses the configured adaptive render initial mode before readyToRender", async () => {
        const data = [
            { id: "item-1", label: "Alpha" },
            { id: "item-2", label: "Beta" },
        ];
        const { LegendList } = await import("../../src/components/LegendList?props-test-adaptive-render-initial-mode");

        const rendered = render(
            <LegendList
                data={data}
                estimatedItemSize={100}
                experimental_adaptiveRender={{ initialMode: "light" }}
                keyExtractor={(item: { id: string }) => item.id}
                recycleItems={false}
                renderItem={({ item }: { item: { label: string } }) => <Text>{item.label}</Text>}
            />,
        );

        const ctx = await getContextFromRender();
        expect(ctx.values.get("readyToRender")).toBeUndefined();
        expect(ctx.values.get("adaptiveRender")).toBe("light");

        await act(async () => {
            setDidLayout(ctx);
        });
        await flushAsync();

        expect(ctx.values.get("readyToRender")).toBe(true);
        expect(ctx.values.get("adaptiveRender")).toBe("normal");

        rendered.unmount();
    });

    it("resets adaptive render when the config is disabled", async () => {
        const data = [
            { id: "item-1", label: "Alpha" },
            { id: "item-2", label: "Beta" },
        ];
        const changes: Array<[string, string]> = [];
        const { LegendList } = await import("../../src/components/LegendList?props-test-adaptive-render-disable");
        const renderList = (experimental_adaptiveRender?: {
            exitDelay?: number;
            initialMode?: "light";
            onChange?: (mode: "normal" | "light", reason: string) => void;
        }) => (
            <LegendList
                data={data}
                estimatedItemSize={100}
                experimental_adaptiveRender={experimental_adaptiveRender}
                keyExtractor={(item: { id: string }) => item.id}
                recycleItems={false}
                renderItem={({ item }: { item: { label: string } }) => <Text>{item.label}</Text>}
            />
        );

        const rendered = render(
            renderList({
                exitDelay: 10_000,
                initialMode: "light",
                onChange: (mode, reason) => changes.push([mode, reason]),
            }),
        );
        const ctx = await getContextFromRender();
        ctx.state.scheduledWork.timeout(() => {}, 10_000, WorkKey.adaptiveRender);

        expect(ctx.values.get("adaptiveRender")).toBe("light");

        rendered.rerender(renderList());
        await flushAsync();

        expect(ctx.values.get("adaptiveRender")).toBe("normal");
        expect(ctx.state.scheduledWork.has(WorkKey.adaptiveRender)).toBe(false);
        expect(changes).toEqual([]);

        rendered.unmount();
    });

    it("restarts layout readiness when cleared data is replaced with a new non-empty dataset", async () => {
        const initialData = [
            { id: "item-1", label: "Alpha" },
            { id: "item-2", label: "Beta" },
        ];
        const nextData = [
            { id: "item-3", label: "Gamma" },
            { id: "item-4", label: "Delta" },
        ];
        const { LegendList } = await import("../../src/components/LegendList?props-test-empty-fresh-dataset");
        const renderList = (data: typeof initialData) => (
            <LegendList
                data={data}
                estimatedItemSize={100}
                experimental_adaptiveRender={{ initialMode: "light" }}
                keyExtractor={(item: { id: string }) => item.id}
                recycleItems={false}
                renderItem={({ item }: { item: { label: string } }) => <Text>{item.label}</Text>}
            />
        );

        const rendered = render(renderList(initialData));
        const ctx = await getContextFromRender();

        await act(async () => {
            setDidLayout(ctx);
        });
        await flushAsync();

        expect(ctx.values.get("readyToRender")).toBe(true);
        expect(ctx.values.get("adaptiveRender")).toBe("normal");

        rendered.rerender(renderList([]));
        await flushAsync();

        expect(ctx.values.get("readyToRender")).toBe(true);

        rendered.rerender(renderList(nextData));
        await flushAsync();

        expect(ctx.state.didContainersLayout).toBe(false);
        expect(ctx.state.didFinishInitialScroll).toBe(true);
        expect(ctx.values.get("readyToRender")).toBe(false);
        expect(ctx.values.get("adaptiveRender")).toBe("light");

        await act(async () => {
            setDidLayout(ctx);
        });
        await flushAsync();

        expect(ctx.values.get("readyToRender")).toBe(true);
        expect(ctx.values.get("adaptiveRender")).toBe("normal");

        rendered.unmount();
    });

    it("restarts layout readiness when dataKey changes with non-empty data", async () => {
        mock.module("@/components/ListComponent", () => ({
            ListComponent: (props: any) => {
                lastListProps = props;
                useArr$(["readyToRender"]);
                return null;
            },
        }));
        const initialData = [
            { id: "item-1", label: "Alpha" },
            { id: "item-2", label: "Beta" },
        ];
        const nextData = [
            { id: "item-3", label: "Gamma" },
            { id: "item-4", label: "Delta" },
        ];
        const { LegendList } = await import("../../src/components/LegendList?props-test-data-key-fresh-dataset");
        const readyKeys: string[] = [];
        const onLoad = mock(() => {});
        const consoleError = mock(() => {});
        const originalConsoleError = console.error;
        console.error = consoleError;
        const renderList = (data: typeof initialData, dataKey: string) => (
            <LegendList
                data={data}
                dataKey={dataKey}
                estimatedItemSize={100}
                experimental_adaptiveRender={{ initialMode: "light" }}
                keyExtractor={(item: { id: string }) => item.id}
                onLoad={onLoad}
                onReady={() => readyKeys.push(dataKey)}
                recycleItems={false}
                renderItem={({ item }: { item: { label: string } }) => <Text>{item.label}</Text>}
            />
        );

        try {
            const rendered = render(renderList(initialData, "conversation-1"));
            const ctx = await getContextFromRender();

            await act(async () => {
                setDidLayout(ctx);
            });
            await flushAsync();

            expect(ctx.values.get("readyToRender")).toBe(true);
            expect(ctx.values.get("adaptiveRender")).toBe("normal");
            const initialFreshDataTransitionEpoch = lastListProps.freshDataTransitionEpoch;
            expect(readyKeys).toEqual(["conversation-1"]);
            expect(onLoad).toHaveBeenCalledTimes(1);

            rendered.rerender(renderList(nextData, "conversation-2"));
            await flushAsync();

            expect(ctx.state.didContainersLayout).toBe(false);
            expect(ctx.state.didFinishInitialScroll).toBe(true);
            expect(ctx.values.get("readyToRender")).toBe(false);
            expect(ctx.values.get("adaptiveRender")).toBe("light");
            expect(lastListProps.freshDataTransitionEpoch).toBe(initialFreshDataTransitionEpoch + 1);
            expect(readyKeys).toEqual(["conversation-1"]);
            expect(consoleError.mock.calls.flat().join(" ")).not.toContain("Cannot update a component");

            await act(async () => {
                setDidLayout(ctx);
            });
            await flushAsync();

            expect(ctx.values.get("readyToRender")).toBe(true);
            expect(ctx.values.get("adaptiveRender")).toBe("normal");

            expect(readyKeys).toEqual(["conversation-1", "conversation-2"]);
            expect(onLoad).toHaveBeenCalledTimes(1);
            rendered.rerender(renderList([...nextData, { id: "item-5", label: "Epsilon" }], "conversation-2"));
            await flushAsync();
            expect(readyKeys).toEqual(["conversation-1", "conversation-2"]);

            rendered.unmount();
        } finally {
            console.error = originalConsoleError;
        }
    });

    it("clears zero-valued initial scroll targets on mount", async () => {
        const data = [
            { id: "item-1", label: "Alpha" },
            { id: "item-2", label: "Beta" },
        ];
        const { LegendList } = await import("../../src/components/LegendList?props-test-zero");

        const renderList = (props: { initialScrollIndex?: number; initialScrollOffset?: number }) =>
            render(
                <LegendList
                    data={data}
                    estimatedItemSize={100}
                    keyExtractor={(item: { id: string }) => item.id}
                    recycleItems={false}
                    renderItem={({ item }: { item: { label: string } }) => <Text>{item.label}</Text>}
                    {...props}
                />,
            );

        const indexRenderer = renderList({ initialScrollIndex: 0 });
        const indexState = await getStateFromRender();
        const indexContext = await getContextFromRender();
        expect(indexState.didFinishInitialScroll).toBe(true);
        expect(indexState.initialScroll ?? indexState.initialScrollAnchor).toBeUndefined();
        expect(indexContext.values.get("readyToRender")).toBeUndefined();
        await act(async () => {
            setDidLayout(indexContext);
        });
        await flushAsync();
        expect(indexContext.values.get("readyToRender")).toBe(true);
        indexRenderer.unmount();

        const offsetRenderer = renderList({ initialScrollOffset: 0 });
        const offsetState = await getStateFromRender();
        const offsetContext = await getContextFromRender();
        expect(offsetState.didFinishInitialScroll).toBe(true);
        expect(offsetState.initialScroll ?? offsetState.initialScrollAnchor).toBeUndefined();
        expect(offsetContext.values.get("readyToRender")).toBeUndefined();
        await act(async () => {
            setDidLayout(offsetContext);
        });
        await flushAsync();
        expect(offsetContext.values.get("readyToRender")).toBe(true);
        offsetRenderer.unmount();
    });

    it("clears zero-valued object initial scroll targets on mount", async () => {
        const data = [
            { id: "item-1", label: "Alpha" },
            { id: "item-2", label: "Beta" },
        ];
        const { LegendList } = await import("../../src/components/LegendList?props-test-zero-object");

        const rendered = render(
            <LegendList
                data={data}
                estimatedItemSize={100}
                initialScrollIndex={{ index: 0, viewOffset: 0, viewPosition: 0 }}
                keyExtractor={(item: { id: string }) => item.id}
                recycleItems={false}
                renderItem={({ item }: { item: { label: string } }) => <Text>{item.label}</Text>}
            />,
        );

        const state = await getStateFromRender();
        expect(state.didFinishInitialScroll).toBe(true);
        expect(state.initialScroll ?? state.initialScrollAnchor).toBeUndefined();

        rendered.unmount();
    });

    it("finishes empty zero-valued initial scroll targets so onLoad can fire", async () => {
        const onLoadCalls: number[] = [];
        const { LegendList } = await import("../../src/components/LegendList?props-test-empty-zero");

        const renderList = (props: { initialScrollIndex?: number; initialScrollOffset?: number }) =>
            render(
                <LegendList
                    data={[]}
                    estimatedItemSize={100}
                    keyExtractor={(item: { id: string }) => item.id}
                    onLoad={({ elapsedTimeInMs }) => onLoadCalls.push(elapsedTimeInMs)}
                    recycleItems={false}
                    renderItem={({ item }: { item: { label: string } }) => <Text>{item.label}</Text>}
                    {...props}
                />,
            );

        const indexRenderer = renderList({ initialScrollIndex: 0 });
        const indexState = await getStateFromRender();
        const indexContext = await getContextFromRender();
        expect(indexState.didFinishInitialScroll).toBe(true);
        expect(indexState.initialScroll ?? indexState.initialScrollAnchor).toBeUndefined();
        await act(async () => {
            setDidLayout(indexContext);
        });
        await flushAsync();
        expect(indexContext.values.get("readyToRender")).toBe(true);
        expect(onLoadCalls).toHaveLength(1);
        indexRenderer.unmount();

        onLoadCalls.length = 0;

        const offsetRenderer = renderList({ initialScrollOffset: 0 });
        const offsetState = await getStateFromRender();
        const offsetContext = await getContextFromRender();
        expect(offsetState.didFinishInitialScroll).toBe(true);
        expect(offsetState.initialScroll ?? offsetState.initialScrollAnchor).toBeUndefined();
        await act(async () => {
            setDidLayout(offsetContext);
        });
        await flushAsync();
        expect(offsetContext.values.get("readyToRender")).toBe(true);
        expect(onLoadCalls).toHaveLength(1);
        offsetRenderer.unmount();
    });

    it("initialScrollAtEnd scrolls to the last item", async () => {
        const data = [
            { id: "item-1", label: "Alpha" },
            { id: "item-2", label: "Beta" },
            { id: "item-3", label: "Gamma" },
        ];

        const { LegendList } = await import("../../src/components/LegendList?props-test");
        const rendered = render(
            <LegendList
                data={data}
                estimatedItemSize={100}
                initialScrollAtEnd
                keyExtractor={(item: { id: string }) => item.id}
                recycleItems={false}
                renderItem={({ item }: { item: { label: string } }) => <Text>{item.label}</Text>}
            />,
        );

        const state = await getStateFromRender();

        expect((state.initialScroll ?? state.initialScrollAnchor)?.index).toBe(2);
        expect((state.initialScroll ?? state.initialScrollAnchor)?.viewOffset).toBeCloseTo(0);

        rendered.unmount();
    });

    it("offsets horizontal initialScrollAtEnd by the logical end padding", async () => {
        const data = [
            { id: "item-1", label: "Alpha" },
            { id: "item-2", label: "Beta" },
            { id: "item-3", label: "Gamma" },
        ];

        const { LegendList } = await import("../../src/components/LegendList?props-test-horizontal-end-padding");
        const rendered = render(
            <LegendList
                contentContainerStyle={{ paddingBottom: 40, paddingRight: 12 }}
                data={data}
                estimatedItemSize={100}
                horizontal
                initialScrollAtEnd
                keyExtractor={(item: { id: string }) => item.id}
                recycleItems={false}
                renderItem={({ item }: { item: { label: string } }) => <Text>{item.label}</Text>}
                rtl={false}
            />,
        );

        const state = await getStateFromRender();
        expect((state.initialScroll ?? state.initialScrollAnchor)?.index).toBe(2);
        expect((state.initialScroll ?? state.initialScrollAnchor)?.viewOffset).toBe(-12);

        rendered.unmount();
    });

    it("finishes empty initialScrollAtEnd mounts so onLoad can fire", async () => {
        const onLoadCalls: number[] = [];

        const { LegendList } = await import("../../src/components/LegendList?props-test-empty-end");
        const rendered = render(
            <LegendList
                data={[]}
                estimatedItemSize={100}
                initialScrollAtEnd
                keyExtractor={(item: { id: string }) => item.id}
                onLoad={({ elapsedTimeInMs }) => onLoadCalls.push(elapsedTimeInMs)}
                recycleItems={false}
                renderItem={({ item }: { item: { label: string } }) => <Text>{item.label}</Text>}
            />,
        );

        const state = await getStateFromRender();
        expect(state.didFinishInitialScroll).toBe(true);
        expect((state.initialScroll ?? state.initialScrollAnchor)?.contentOffset).toBe(0);

        await act(async () => {
            setDidLayout((handlerInstances.at(-1) as any).context);
        });
        await flushAsync();

        expect(onLoadCalls).toHaveLength(1);

        rendered.unmount();
    });

    it("sets readyToRender after a non-zero offset-only initial scroll finishes", async () => {
        const data = Array.from({ length: 10 }, (_value, index) => ({
            id: `item-${index}`,
            label: `Item ${index}`,
        }));
        const onLoadCalls: number[] = [];
        const { LegendList } = await import("../../src/components/LegendList?props-test-offset-ready");

        const rendered = render(
            <LegendList
                data={data}
                estimatedItemSize={100}
                initialScrollOffset={220}
                keyExtractor={(item: { id: string }) => item.id}
                onLoad={({ elapsedTimeInMs }) => onLoadCalls.push(elapsedTimeInMs)}
                recycleItems={false}
                renderItem={({ item }: { item: { label: string } }) => <Text>{item.label}</Text>}
            />,
        );

        const state = await getStateFromRender();
        const ctx = await getContextFromRender();
        expect((state.initialScroll ?? state.initialScrollAnchor)?.contentOffset).toBe(220);
        expect(ctx.values.get("readyToRender")).toBeUndefined();

        await act(async () => {
            setDidLayout(ctx);
        });
        await flushAsync();

        expect(ctx.values.get("readyToRender")).toBeUndefined();

        state.scrollingTo = {
            animated: false,
            isInitialScroll: true,
            offset: 220,
        } as any;
        state.scroll = 220;
        state.scrollPending = 220;

        await act(async () => {
            finishScrollTo(ctx);
        });

        expect(state.didFinishInitialScroll).toBe(true);
        expect(ctx.values.get("readyToRender")).toBe(true);
        expect(onLoadCalls).toHaveLength(1);

        rendered.unmount();
    });

    it("defaults bottom-aligned initialScrollIndex object viewOffset from paddingBottom", async () => {
        const data = [
            { id: "item-1", label: "Alpha" },
            { id: "item-2", label: "Beta" },
            { id: "item-3", label: "Gamma" },
        ];

        const { LegendList } = await import("../../src/components/LegendList?props-test-view-position-default");
        const rendered = render(
            <LegendList
                data={data}
                estimatedItemSize={100}
                initialScrollIndex={{ index: 2, viewPosition: 1 }}
                keyExtractor={(item: { id: string }) => item.id}
                recycleItems={false}
                renderItem={({ item }: { item: { label: string } }) => <Text>{item.label}</Text>}
                style={{ paddingBottom: 12 }}
            />,
        );

        const state = await getStateFromRender();
        expect((state.initialScroll ?? state.initialScrollAnchor)?.index).toBe(2);
        expect((state.initialScroll ?? state.initialScrollAnchor)?.viewPosition).toBe(1);
        expect((state.initialScroll ?? state.initialScrollAnchor)?.viewOffset).toBe(-12);

        rendered.unmount();
    });

    it("bottom-aligns only an unoffset numeric initialScrollIndex targeting the last item", async () => {
        const data = [
            { id: "item-1", label: "Alpha" },
            { id: "item-2", label: "Beta" },
            { id: "item-3", label: "Gamma" },
        ];

        const { LegendList } = await import("../../src/components/LegendList?props-test-numeric-last-index");
        const rendered = render(
            <LegendList
                data={data}
                estimatedItemSize={100}
                initialScrollIndex={2}
                keyExtractor={(item: { id: string }) => item.id}
                recycleItems={false}
                renderItem={({ item }: { item: { label: string } }) => <Text>{item.label}</Text>}
            />,
        );

        const state = await getStateFromRender();
        expect((state.initialScroll ?? state.initialScrollAnchor)?.index).toBe(2);
        expect((state.initialScroll ?? state.initialScrollAnchor)?.preserveForBottomPadding).toBe(true);
        expect((state.initialScroll ?? state.initialScrollAnchor)?.viewOffset).toBeCloseTo(0);
        expect((state.initialScroll ?? state.initialScrollAnchor)?.viewPosition).toBe(1);

        rendered.unmount();

        const middleRendered = render(
            <LegendList
                data={data}
                estimatedItemSize={100}
                initialScrollIndex={1}
                keyExtractor={(item: { id: string }) => item.id}
                recycleItems={false}
                renderItem={({ item }: { item: { label: string } }) => <Text>{item.label}</Text>}
            />,
        );

        const middleState = await getStateFromRender();
        expect((middleState.initialScroll ?? middleState.initialScrollAnchor)?.viewPosition).toBeUndefined();
        expect(
            (middleState.initialScroll ?? middleState.initialScrollAnchor)?.preserveForBottomPadding,
        ).toBeUndefined();

        middleRendered.unmount();

        const offsetRendered = render(
            <LegendList
                data={data}
                estimatedItemSize={100}
                initialScrollIndex={2}
                initialScrollOffset={20}
                keyExtractor={(item: { id: string }) => item.id}
                recycleItems={false}
                renderItem={({ item }: { item: { label: string } }) => <Text>{item.label}</Text>}
            />,
        );

        const offsetState = await getStateFromRender();
        expect((offsetState.initialScroll ?? offsetState.initialScrollAnchor)?.viewOffset).toBe(20);
        expect((offsetState.initialScroll ?? offsetState.initialScrollAnchor)?.viewPosition).toBeUndefined();
        expect(
            (offsetState.initialScroll ?? offsetState.initialScrollAnchor)?.preserveForBottomPadding,
        ).toBeUndefined();

        offsetRendered.unmount();
    });

    it("offsets the built-in RefreshControl by contentContainerStyle.paddingTop", async () => {
        const data = [
            { id: "item-1", label: "Alpha" },
            { id: "item-2", label: "Beta" },
        ];

        const { LegendList } = await import("../../src/components/LegendList?props-test-refresh-padding-top");
        const rendered = render(
            <LegendList
                contentContainerStyle={{ paddingTop: 24 }}
                data={data}
                estimatedItemSize={100}
                keyExtractor={(item: { id: string }) => item.id}
                onRefresh={() => {}}
                progressViewOffset={6}
                recycleItems={false}
                refreshing={false}
                renderItem={({ item }: { item: { label: string } }) => <Text>{item.label}</Text>}
            />,
        );

        expect(lastListProps.refreshControl.props.progressViewOffset).toBe(30);

        rendered.unmount();
    });

    it("offsets a custom RefreshControl by contentContainerStyle.paddingTop", async () => {
        const data = [
            { id: "item-1", label: "Alpha" },
            { id: "item-2", label: "Beta" },
        ];

        const { LegendList } = await import("../../src/components/LegendList?props-test-custom-refresh-padding-top");
        const rendered = render(
            <LegendList
                contentContainerStyle={{ paddingTop: 24 }}
                data={data}
                estimatedItemSize={100}
                keyExtractor={(item: { id: string }) => item.id}
                recycleItems={false}
                refreshControl={<RefreshControl progressViewOffset={6} refreshing={false} />}
                renderItem={({ item }: { item: { label: string } }) => <Text>{item.label}</Text>}
            />,
        );

        expect(lastListProps.refreshControl.props.progressViewOffset).toBe(30);

        rendered.unmount();
    });

    it("does not retry a finished initial scroll after the user scrolls away", async () => {
        const data = Array.from({ length: 10 }, (_value, index) => ({
            id: `item-${index}`,
            label: `Item ${index}`,
        }));

        const { LegendList } = await import("../../src/components/LegendList?props-test-retry");
        const rendered = render(
            <LegendList
                data={data}
                estimatedItemSize={100}
                getFixedItemSize={() => 100}
                initialScrollIndex={3}
                keyExtractor={(item: { id: string }) => item.id}
                recycleItems={false}
                renderItem={({ item }: { item: { label: string } }) => <Text>{item.label}</Text>}
            />,
        );

        const state = await getStateFromRender();
        expect((state.initialScroll ?? state.initialScrollAnchor)?.contentOffset).toBe(300);

        scrollToCalls = [];
        state.didFinishInitialScroll = true;
        state.initialScroll = undefined;
        state.scroll = 120;

        await act(async () => {
            lastListProps?.onLayout?.({
                nativeEvent: { layout: { height: 180, width: 320, x: 0, y: 0 } },
            } as any);
        });
        await flushAsync();

        expect(scrollToCalls).toEqual([]);

        rendered.unmount();
    });

    it("does not use the removed post-finish layout retry window for bootstrap initial scroll", async () => {
        const data = Array.from({ length: 10 }, (_value, index) => ({
            id: `item-${index}`,
            label: `Item ${index}`,
        }));

        const { LegendList } = await import("../../src/components/LegendList?props-test-retry-window");
        const rendered = render(
            <LegendList
                data={data}
                estimatedItemSize={100}
                getFixedItemSize={() => 100}
                initialScrollIndex={{ index: 3, viewPosition: 1 }}
                keyExtractor={(item: { id: string }) => item.id}
                recycleItems={false}
                renderItem={({ item }: { item: { label: string } }) => <Text>{item.label}</Text>}
            />,
        );

        const state = await getStateFromRender();
        const targetOffset = lastListProps.initialContentOffset ?? state.initialScroll?.contentOffset ?? 0;

        scrollToCalls = [];
        state.didFinishInitialScroll = true;
        state.initialScroll = undefined;
        state.scroll = targetOffset;

        await act(async () => {
            lastListProps?.onLayout?.({
                nativeEvent: { layout: { height: 180, width: 320, x: 0, y: 0 } },
            } as any);
        });
        await flushAsync();

        expect(scrollToCalls).toEqual([]);

        rendered.unmount();
    });

    it("does not retry a finished offset-only initial scroll after a layout change", async () => {
        const data = Array.from({ length: 10 }, (_value, index) => ({
            id: `item-${index}`,
            label: `Item ${index}`,
        }));

        const { LegendList } = await import("../../src/components/LegendList?props-test-offset-retry");
        const rendered = render(
            <LegendList
                data={data}
                estimatedItemSize={100}
                initialScrollOffset={220}
                keyExtractor={(item: { id: string }) => item.id}
                recycleItems={false}
                renderItem={({ item }: { item: { label: string } }) => <Text>{item.label}</Text>}
            />,
        );

        const state = await getStateFromRender();
        expect((state.initialScroll ?? state.initialScrollAnchor)?.contentOffset).toBe(220);

        scrollToCalls = [];
        state.didFinishInitialScroll = true;
        state.initialScroll = undefined;
        state.scroll = 220;

        await act(async () => {
            lastListProps?.onLayout?.({
                nativeEvent: { layout: { height: 180, width: 320, x: 0, y: 0 } },
            } as any);
        });
        await flushAsync();

        expect(scrollToCalls).toEqual([]);

        rendered.unmount();
    });

    it("replays offset-only initialScroll with a native scroll after data arrives post-layout", async () => {
        const { LegendList } = await import("../../src/components/LegendList?props-test-offset-async");
        const renderList = (data: Array<{ id: string; label: string }>) => (
            <LegendList
                data={data}
                estimatedItemSize={100}
                getFixedItemSize={() => 100}
                initialScrollOffset={250}
                keyExtractor={(item: { id: string }) => item.id}
                recycleItems={false}
                renderItem={({ item }: { item: { label: string } }) => <Text>{item.label}</Text>}
            />
        );

        const rendered = render(renderList([]));
        await getStateFromRender();

        await act(async () => {
            lastListProps?.onLayout?.(layoutEvent as any);
        });
        await flushAsync();

        scrollToCalls = [];
        await act(async () => {
            rendered.rerender(
                renderList(
                    Array.from({ length: 5 }, (_value, index) => ({
                        id: `item-${index}`,
                        label: `Item ${index}`,
                    })),
                ),
            );
        });
        await flushAsync();

        expect(scrollToCalls).toEqual(
            expect.arrayContaining([
                expect.objectContaining({
                    forceScroll: true,
                    isInitialScroll: true,
                    offset: 250,
                }),
            ]),
        );

        rendered.unmount();
    });

    it("does not adjust padding on mount when scroll is still at the top", async () => {
        const data = [
            { id: "item-1", label: "Alpha" },
            { id: "item-2", label: "Beta" },
        ];

        const { LegendList } = await import("../../src/components/LegendList?props-test");
        const rendered = render(
            <LegendList
                data={data}
                estimatedItemSize={100}
                keyExtractor={(item: { id: string }) => item.id}
                maintainVisibleContentPosition
                recycleItems={false}
                renderItem={({ item }: { item: { label: string } }) => <Text>{item.label}</Text>}
                style={{ paddingTop: 40 }}
            />,
        );

        await flushAsync();

        expect(requestAdjustCalls).toEqual([]);

        rendered.unmount();
    });

    it("does not render early items when initialScrollAtEnd is used on a long list", async () => {
        const data = Array.from({ length: 120 }, (_value, index) => ({
            id: `item-${index}`,
            label: `Item ${index}`,
        }));
        const observedRenderedIndices = new Set<number>();
        const longListLayoutEvent = {
            nativeEvent: { layout: { height: 300, width: 320, x: 0, y: 0 } },
        };

        const { LegendList } = await import("../../src/components/LegendList?props-test");
        const rendered = render(
            <LegendList
                data={data}
                drawDistance={200}
                estimatedItemSize={100}
                getFixedItemSize={() => 100}
                initialScrollAtEnd
                keyExtractor={(item: { id: string }) => item.id}
                recycleItems={false}
                renderItem={({ item, index }: { item: { label: string }; index: number }) => {
                    observedRenderedIndices.add(index);
                    return <Text>{item.label}</Text>;
                }}
            />,
        );

        const state = await getStateFromRender();
        await act(async () => {
            lastListProps?.onLayout?.(longListLayoutEvent as any);
        });
        await waitForTailWindow(state, data.length, observedRenderedIndices, lastListProps?.getRenderedItem);

        const renderedIndices = Array.from(observedRenderedIndices.values());

        expect(renderedIndices).toContain(data.length - 1);
        expect(renderedIndices).toContain(data.length - 2);
        expect(renderedIndices).not.toContain(0);
        expect(renderedIndices).not.toContain(1);
        expect(state.startBuffered).toBeGreaterThan(1);
        expect(state.endBuffered).toBe(data.length - 1);

        rendered.unmount();
    });

    it("warns on web when the outer height is effectively unbounded and virtualization is disabled", async () => {
        // Fakes viewport and container counts without laying out rows.
        skipLayoutInvariants();
        const consoleWarnSpy = mock(() => {});
        const originalWarn = console.warn;
        console.warn = consoleWarnSpy as any;
        const reactNative = await import("react-native");
        const previousPlatform = reactNative.Platform.OS;
        reactNative.Platform.OS = "web" as any;
        const data = Array.from({ length: 120 }, (_value, index) => ({
            id: `item-${index}`,
            label: `Item ${index}`,
        }));
        const { LegendList } = await import("../../src/components/LegendList?props-test-web-unbounded-warning");

        try {
            const rendered = render(
                <LegendList
                    data={data}
                    estimatedItemSize={100}
                    keyExtractor={(item: { id: string }) => item.id}
                    recycleItems={false}
                    renderItem={({ item }: { item: { label: string } }) => <Text>{item.label}</Text>}
                />,
            );

            const ctx = await getContextFromRender();
            const state = await getStateFromRender();

            await act(async () => {
                state.scrollLength = 12000;
                set$(ctx, "totalSize", 12000);
                set$(ctx, "numContainers", 120);
                set$(ctx, "readyToRender", true);
            });
            await flushAsync();

            expect(consoleWarnSpy).toHaveBeenCalledWith(
                "[legend-list] LegendList appears to have an unbounded outer height on web, so virtualization is effectively disabled. Set a bounded height or flex: 1 on the list container, or use useWindowScroll.",
            );

            rendered.unmount();
        } finally {
            reactNative.Platform.OS = previousPlatform;
            console.warn = originalWarn;
        }
    });

    it("does not warn on web when container allocation stays bounded", async () => {
        // Fakes viewport and container counts without laying out rows.
        skipLayoutInvariants();
        const consoleWarnSpy = mock(() => {});
        const originalWarn = console.warn;
        console.warn = consoleWarnSpy as any;
        const reactNative = await import("react-native");
        const previousPlatform = reactNative.Platform.OS;
        reactNative.Platform.OS = "web" as any;
        const data = Array.from({ length: 120 }, (_value, index) => ({
            id: `item-${index}`,
            label: `Item ${index}`,
        }));
        const { LegendList } = await import("../../src/components/LegendList?props-test-web-bounded-warning");

        try {
            const rendered = render(
                <LegendList
                    data={data}
                    estimatedItemSize={100}
                    keyExtractor={(item: { id: string }) => item.id}
                    recycleItems={false}
                    renderItem={({ item }: { item: { label: string } }) => <Text>{item.label}</Text>}
                />,
            );

            const ctx = await getContextFromRender();
            const state = await getStateFromRender();

            await act(async () => {
                state.scrollLength = 800;
                set$(ctx, "totalSize", 12000);
                set$(ctx, "numContainers", 18);
                set$(ctx, "readyToRender", true);
            });
            await flushAsync();

            expect(consoleWarnSpy).not.toHaveBeenCalled();

            rendered.unmount();
        } finally {
            reactNative.Platform.OS = previousPlatform;
            console.warn = originalWarn;
        }
    });

    it("recalculates for prop-only anchoredEndSpace anchorIndex changes", async () => {
        const data = Array.from({ length: 20 }, (_value, index) => ({
            id: `item-${index}`,
            label: `Item ${index}`,
        }));
        const keyExtractor = (item: { id: string }) => item.id;
        const renderItem = ({ item }: { item: { label: string } }) => <Text>{item.label}</Text>;
        const { LegendList } = await import("../../src/components/LegendList?props-test-anchored-recalculate");
        const renderList = (listData = data, anchorIndex = 18) => (
            <LegendList
                anchoredEndSpace={{ anchorIndex }}
                data={listData}
                estimatedItemSize={100}
                keyExtractor={keyExtractor}
                recycleItems={false}
                renderItem={renderItem}
            />
        );

        const rendered = render(renderList());
        const state = await getStateFromRender();
        const triggerCalculateItemsInView = mock(() => {});
        state.triggerCalculateItemsInView = triggerCalculateItemsInView;

        await act(async () => {
            state.scrollForNextCalculateItemsInView = { bottom: 1000, top: -1000 };
            rendered.rerender(renderList(data, 19));
        });

        expect(triggerCalculateItemsInView).toHaveBeenCalledTimes(1);
        expect(state.scrollForNextCalculateItemsInView).toBeUndefined();

        triggerCalculateItemsInView.mockClear();

        await act(async () => {
            rendered.rerender(renderList([...data, { id: "item-20", label: "Item 20" }]));
        });

        expect(triggerCalculateItemsInView).not.toHaveBeenCalled();

        rendered.unmount();
    });

    it("recomputes anchored end space when only axis or logical end padding props change", async () => {
        const data = [
            { id: "item-0", label: "Item 0" },
            { id: "item-1", label: "Item 1" },
        ];
        const onSizeChanged = mock(() => {});
        const keyExtractor = (item: { id: string }) => item.id;
        const getFixedItemSize = () => 100;
        const renderItem = ({ item }: { item: { label: string } }) => <Text>{item.label}</Text>;
        const { LegendList } = await import("../../src/components/LegendList?props-test-anchored-axis-padding");
        const renderList = ({
            anchored = true,
            horizontal = false,
            paddingBottom = 0,
            rtl = false,
        }: {
            anchored?: boolean;
            horizontal?: boolean;
            paddingBottom?: number;
            rtl?: boolean;
        }) => (
            <LegendList
                anchoredEndSpace={anchored ? { anchorIndex: 1, onSizeChanged } : undefined}
                contentContainerStyle={{ paddingBottom, paddingLeft: 10, paddingRight: 30 }}
                data={data}
                estimatedItemSize={100}
                getFixedItemSize={getFixedItemSize}
                horizontal={horizontal}
                keyExtractor={keyExtractor}
                recycleItems={false}
                renderItem={renderItem}
                rtl={rtl}
            />
        );

        const rendered = render(renderList({}));
        const ctx = await getContextFromRender();
        const state = ctx.state;
        state.scrollLength = 300;
        onSizeChanged.mockClear();

        await act(async () => {
            rendered.rerender(renderList({ paddingBottom: 20 }));
        });
        expect(onSizeChanged).toHaveBeenCalledTimes(1);
        expect(onSizeChanged).toHaveBeenLastCalledWith(180);

        onSizeChanged.mockClear();
        await act(async () => {
            rendered.rerender(renderList({ horizontal: true, paddingBottom: 20 }));
        });
        expect(onSizeChanged).toHaveBeenCalledTimes(1);
        expect(onSizeChanged).toHaveBeenLastCalledWith(170);

        onSizeChanged.mockClear();
        await act(async () => {
            rendered.rerender(renderList({ horizontal: true, paddingBottom: 20, rtl: true }));
        });
        expect(onSizeChanged).toHaveBeenCalledTimes(1);
        expect(onSizeChanged).toHaveBeenLastCalledWith(190);

        await act(async () => {
            rendered.rerender(renderList({ anchored: false, horizontal: true, paddingBottom: 20, rtl: true }));
        });
        expect(peek$(ctx, "anchoredEndSpaceSize")).toBe(0);

        rendered.unmount();
    });

    it("preserves end intent while maintenance is paused and resumes beyond the threshold", async () => {
        const { LegendList } = await import("../../src/components/LegendList?follow-pause-resume");
        const data = ["row"];
        const renderItem = () => null;
        const list = (maintainScrollAtEnd: boolean) => (
            <LegendList data={data} maintainScrollAtEnd={maintainScrollAtEnd} renderItem={renderItem} />
        );
        const rendered = render(list(true));
        const state = await getStateFromRender();
        const ctx = (handlerInstances.at(-1) as any).context as StateContext;
        state.didContainersLayout = true;
        state.didFinishInitialScroll = true;
        set$(ctx, "isFollowingEnd", true);
        state.pendingMaintainScrollAtEnd = true;
        state.maintainingScrollAtEnd = "pending-instant";
        await act(async () => {
            rendered.rerender(list(false));
        });
        expect(peek$(ctx, "isFollowingEnd")).toBe(true);
        expect(state.pendingMaintainScrollAtEnd).toBe(false);
        expect(state.maintainingScrollAtEnd).toBeUndefined();
        set$(ctx, "isWithinMaintainScrollAtEndThreshold", false);
        const maintain = spyOn(followModule, "doMaintainScrollAtEnd").mockReturnValue(true);
        await act(async () => {
            rendered.rerender(list(true));
        });
        expect(maintain).toHaveBeenCalledTimes(1);
        rendered.unmount();
    });

    it("does not reallocate unchanged pins when the default key callback is recreated", async () => {
        const { LegendList } = await import("../../src/components/LegendList?semantic-pins");
        const data = ["row"];
        const renderItem = () => null;
        const list = () => <LegendList data={data} renderItem={renderItem} />;
        const rendered = render(list());
        const calculate = spyOn(calculateModule, "calculateItemsInView").mockImplementation(() => {});
        await act(async () => {
            rendered.rerender(list());
        });
        expect(calculate).not.toHaveBeenCalled();
        rendered.unmount();
    });

    it("settles an inline metrics callback that updates parent state", async () => {
        const { LegendList } = await import("../../src/components/LegendList?metrics-inline-state");
        const data = ["row"];
        let emissions = 0;
        function Parent() {
            const [, setMetrics] = useState<unknown>();
            return (
                <LegendList
                    data={data}
                    onMetricsChange={(metrics) => {
                        emissions++;
                        if (emissions > 10) throw new Error("metrics callback render loop");
                        setMetrics(metrics);
                    }}
                    renderItem={() => null}
                />
            );
        }
        const rendered = render(<Parent />);
        await flushAsync();
        expect(emissions).toBe(1);
        rendered.unmount();
    });

    it("emits current geometry when a metrics subscriber is added", async () => {
        const { LegendList } = await import("../../src/components/LegendList?metrics-subscriber-replacement");
        const data = ["row"];
        const renderItem = () => null;
        const first = mock(() => {});
        const next = mock(() => {});
        const list = (onMetricsChange: typeof first | undefined) => (
            <LegendList data={data} onMetricsChange={onMetricsChange} renderItem={renderItem} />
        );
        const rendered = render(list(undefined));
        expect(first).not.toHaveBeenCalled();
        await act(async () => {
            rendered.rerender(list(next));
        });
        expect(next).toHaveBeenCalledTimes(1);
        expect(next).toHaveBeenCalledWith({ footerSize: 0, headerSize: 0 });
        rendered.unmount();
    });

    it("uses the latest metrics callback without resubscribing to unchanged geometry", async () => {
        const { LegendList } = await import("../../src/components/LegendList?metrics-latest-callback");
        const data = ["row"];
        const first = mock(() => {});
        const next = mock(() => {});
        const list = (onMetricsChange: typeof first) => (
            <LegendList data={data} onMetricsChange={onMetricsChange} renderItem={() => null} />
        );
        const rendered = render(list(first));
        const ctx = await getContextFromRender();
        const listeners = [...ctx.listeners.get("headerSize")!];
        const count = first.mock.calls.length;
        rendered.rerender(list(next));
        expect(first).toHaveBeenCalledTimes(count);
        expect(next).not.toHaveBeenCalled();
        expect([...ctx.listeners.get("headerSize")!]).toEqual(listeners);
        act(() => setHeaderSize(ctx, 42));
        expect(first).toHaveBeenCalledTimes(count);
        expect(next).toHaveBeenCalledTimes(1);
        expect(next).toHaveBeenCalledWith({ footerSize: 0, headerSize: 42 });
        rendered.unmount();
    });

    it("reports only header and footer size changes through onMetricsChange", async () => {
        const { LegendList } = await import("../../src/components/LegendList?metrics-header-footer");
        const onMetricsChange = mock(() => {});
        const rendered = render(
            <LegendList data={["row"]} onMetricsChange={onMetricsChange} renderItem={() => null} />,
        );
        const ctx = await getContextFromRender();
        act(() => {
            setHeaderSize(ctx, 20);
        });
        expect(onMetricsChange).toHaveBeenLastCalledWith({ footerSize: 0, headerSize: 20 });
        act(() => {
            setFooterSize(ctx, 30);
        });
        expect(onMetricsChange).toHaveBeenLastCalledWith({ footerSize: 30, headerSize: 20 });
        const calls = onMetricsChange.mock.calls.length;
        act(() => {
            for (const offset of [10, 50, 100]) updateScroll(ctx, offset, true, { fromNativeScrollEvent: true });
        });
        expect(onMetricsChange).toHaveBeenCalledTimes(calls);
        rendered.unmount();
    });

    it("owns native momentum state through begin and end callbacks", async () => {
        const { LegendList } = await import("../../src/components/LegendList?momentum-state");
        const onMomentumScrollBegin = mock(() => {});
        const rendered = render(
            <LegendList data={["row"]} onMomentumScrollBegin={onMomentumScrollBegin} renderItem={() => null} />,
        );
        const ctx = await getContextFromRender();
        const state = ctx.state;
        act(() => {
            lastListProps.onMomentumScrollBegin({ nativeEvent: {} });
        });
        expect(state.isMomentumScrolling).toBe(true);
        expect(peek$(ctx, "isScrollActive")).toBe(true);
        expect(onMomentumScrollBegin).toHaveBeenCalledTimes(1);
        act(() => {
            lastListProps.onMomentumScrollEnd({ nativeEvent: { contentOffset: { x: 0, y: 0 } } });
        });
        expect(state.isMomentumScrolling).toBe(false);
        expect(peek$(ctx, "isScrollActive")).toBe(false);
        act(() => {
            lastListProps.onInternalScrollBeginDrag({ nativeEvent: {} });
        });
        expect(peek$(ctx, "isScrollActive")).toBe(true);
        act(() => {
            lastListProps.onInternalScrollEndDrag({ nativeEvent: { contentOffset: { x: 0, y: 0 } } });
        });
        expect(peek$(ctx, "isScrollActive")).toBe(false);
        rendered.unmount();
    });

    it.each(["ios", "android"] as const)(
        "waits for the drag-to-momentum handoff before rearming on %s",
        async (platform) => {
            Platform.OS = platform;
            const { LegendList } = await import("../../src/components/LegendList?end-follow-momentum-handoff");
            const rendered = render(<LegendList data={["row"]} maintainScrollAtEnd renderItem={() => null} />);
            const ctx = await getContextFromRender();
            Object.assign(ctx.state, {
                didContainersLayout: true,
                didFinishInitialScroll: true,
                queuedInitialLayout: true,
                scroll: 800,
                scrollLength: 200,
                totalSize: 1000,
                triggerCalculateItemsInView: () => {},
            });
            set$(ctx, "totalSize", 1000);
            const frames: FrameRequestCallback[] = [];
            globalThis.requestAnimationFrame = (callback) => frames.push(callback);
            const flushFrames = () => frames.splice(0).forEach((callback) => callback(0));

            await act(async () => {
                lastListProps.onInternalScrollBeginDrag({ nativeEvent: {} });
                updateScroll(ctx, 790, true, { fromNativeScrollEvent: true });
                lastListProps.onInternalScrollEndDrag({ nativeEvent: { contentOffset: { x: 0, y: 790 } } });
                // Layout checks can run between drag-end and momentum-begin.
                updateScroll(ctx, 790, true);
                expect(ctx.state.endFollowInterrupted).toBe(true);
                lastListProps.onMomentumScrollBegin({ nativeEvent: {} });
                flushFrames();
                expect(followModule.doMaintainScrollAtEnd(ctx)).toBe(false);
                updateScroll(ctx, 600, true, { fromNativeScrollEvent: true });
                lastListProps.onMomentumScrollEnd({ nativeEvent: { contentOffset: { x: 0, y: 600 } } });
                expect(followModule.doMaintainScrollAtEnd(ctx)).toBe(false);

                // A release without momentum rearms after the bounded handoff window.
                lastListProps.onInternalScrollBeginDrag({ nativeEvent: {} });
                updateScroll(ctx, 790, true, { fromNativeScrollEvent: true });
                lastListProps.onInternalScrollEndDrag({ nativeEvent: { contentOffset: { x: 0, y: 790 } } });
                flushFrames();
                expect(ctx.state.endFollowInterrupted).toBe(true);
                await new Promise((resolve) => setTimeout(resolve, 150));
                expect(ctx.state.endFollowInterrupted).toBe(false);
                expect(peek$(ctx, "isFollowingEnd")).toBe(true);

                // Momentum that ends inside the threshold rearms when it ends.
                lastListProps.onInternalScrollBeginDrag({ nativeEvent: {} });
                lastListProps.onInternalScrollEndDrag({ nativeEvent: { contentOffset: { x: 0, y: 790 } } });
                lastListProps.onMomentumScrollBegin({ nativeEvent: {} });
                flushFrames();
                updateScroll(ctx, 790, true, { fromNativeScrollEvent: true });
                expect(ctx.state.endFollowInterrupted).toBe(true);
                lastListProps.onMomentumScrollEnd({ nativeEvent: { contentOffset: { x: 0, y: 790 } } });
                expect(ctx.state.endFollowInterrupted).toBe(false);
                expect(peek$(ctx, "isFollowingEnd")).toBe(true);
            });
            rendered.unmount();
        },
    );

    it("allocates an alwaysRender pin without changing data or extraData", async () => {
        const data = Array.from({ length: 100 }, (_, index) => ({ id: `item-${index}` }));
        const keyExtractor = (item: { id: string }) => item.id;
        const renderItem = () => null;
        const { LegendList } = await import("../../src/components/LegendList?always-render-pin-update");
        const list = (keys?: string[]) => (
            <LegendList
                alwaysRender={{ keys }}
                data={data}
                estimatedItemSize={100}
                keyExtractor={keyExtractor}
                recycleItems={false}
                renderItem={renderItem}
            />
        );
        const rendered = render(list());
        const state = await getStateFromRender();
        act(() => {
            lastListProps.onLayout(layoutEvent);
        });
        expect(state.containerItemKeys.has("item-99")).toBe(false);
        await act(async () => {
            rendered.rerender(list(["item-99"]));
        });
        expect(state.containerItemKeys.has("item-99")).toBe(true);
        expect(state.props.data).toBe(data);
        rendered.unmount();
    });

    it("clears stale precomputed scroll range when viewability is enabled", async () => {
        const data = Array.from({ length: 20 }, (_value, index) => ({
            id: `item-${index}`,
            label: `Item ${index}`,
        }));
        const keyExtractor = (item: { id: string }) => item.id;
        const renderItem = ({ item }: { item: { label: string } }) => <Text>{item.label}</Text>;
        const viewabilityConfig = { itemVisiblePercentThreshold: 50 };
        const { LegendList } = await import("../../src/components/LegendList?props-test-viewability-scroll-range");
        const renderList = (onViewableItemsChanged?: () => void) => (
            <LegendList
                data={data}
                estimatedItemSize={100}
                keyExtractor={keyExtractor}
                onViewableItemsChanged={onViewableItemsChanged}
                recycleItems={false}
                renderItem={renderItem}
                viewabilityConfig={viewabilityConfig}
            />
        );

        const rendered = render(renderList());
        const state = await getStateFromRender();

        await act(async () => {
            state.scrollForNextCalculateItemsInView = { bottom: null, top: 1000 };
            rendered.rerender(renderList(() => {}));
        });

        expect(state.scrollForNextCalculateItemsInView).toBeUndefined();

        rendered.unmount();
    });
    it("subscribes each mounted list and releases only its own screen-reader ownership", async () => {
        const removed = [mock(() => {}), mock(() => {})];
        const subscribe = mock(() => removed[subscribe.mock.calls.length - 1]);
        spyOn(screenReader, "isScreenReaderEnabled").mockReturnValue(false);
        spyOn(screenReader, "subscribeScreenReader").mockImplementation(subscribe);
        const { LegendList } = await import("../../src/components/LegendList?screen-reader-list-lifetime");
        const first = render(<LegendList data={["a"]} renderItem={() => null} />);
        const second = render(<LegendList data={["b"]} renderItem={() => null} />);
        expect(subscribe).toHaveBeenCalledTimes(2);
        first.unmount();
        expect(removed[0]).toHaveBeenCalledTimes(1);
        expect(removed[1]).not.toHaveBeenCalled();
        second.unmount();
        expect(removed[1]).toHaveBeenCalledTimes(1);
    });
    it("recomputes alignItemsAtEnd padding when the iOS top inset prop changes", async () => {
        const previous = Platform.OS;
        Platform.OS = "ios";
        try {
            const { LegendList } = await import("../../src/components/LegendList?align-end-top-inset");
            const data = [{ id: "a" }, { id: "b" }];
            const list = (top: number) => (
                <LegendList
                    alignItemsAtEnd
                    contentInset={{ bottom: 0, left: 0, right: 0, top }}
                    data={data}
                    getFixedItemSize={() => 20}
                    keyExtractor={(item) => item.id}
                    renderItem={() => null}
                />
            );
            const rendered = render(list(62));
            act(() => lastListProps.onLayout(layoutEvent));
            await flushAsync();
            const ctx = await getContextFromRender();
            expect(peek$(ctx, Signal.alignItemsAtEndPadding)).toBe(200 - 40 - 62);

            rendered.rerender(list(116));
            await flushAsync();
            expect(peek$(ctx, Signal.alignItemsAtEndPadding)).toBe(200 - 40 - 116);
            rendered.unmount();
        } finally {
            Platform.OS = previous;
        }
    });

    const startAnchorCases = [
        { name: "re-anchors an iOS list resting at its start", reanchor: true },
        { alignItemsAtEnd: true, name: "re-anchors a short alignItemsAtEnd list", reanchor: true },
        { name: "leaves a list in the middle alone", scroll: 300 },
        { dragging: true, name: "leaves a dragging list alone" },
        { momentum: true, name: "leaves a momentum-scrolling list alone" },
        { name: "leaves a list with a scroll in flight alone", scrollingTo: true },
        { horizontal: true, name: "leaves a horizontal list alone" },
        { name: "leaves a top inset override alone", override: { top: 96 } },
        { name: "leaves a bottom inset override alone", override: { bottom: 120 } },
        { name: "leaves Android alone", platform: "android" as const, scroll: 0 },
        { name: "leaves web alone", platform: "web" as const, scroll: 0 },
    ];
    for (const [before, after] of [
        [62, 116],
        [116, 62],
        [62, 0],
        [0, 96],
    ]) {
        for (const testCase of startAnchorCases) {
            it(`${testCase.name} when the top inset prop changes ${before} -> ${after}`, async () => {
                const previous = Platform.OS;
                Platform.OS = testCase.platform ?? "ios";
                try {
                    const { LegendList } = await import(
                        `../../src/components/LegendList?start-anchor-${testCase.name}`
                    );
                    const data = Array.from({ length: testCase.alignItemsAtEnd ? 2 : 50 }, (_, id) => ({ id }));
                    const list = (top: number) => (
                        <LegendList
                            alignItemsAtEnd={testCase.alignItemsAtEnd}
                            contentInset={{ bottom: 0, left: 0, right: 0, top }}
                            data={data}
                            getFixedItemSize={() => 20}
                            horizontal={testCase.horizontal}
                            keyExtractor={(item: { id: number }) => String(item.id)}
                            renderItem={() => null}
                        />
                    );
                    const rendered = render(list(before));
                    act(() => lastListProps.onLayout(layoutEvent));
                    await flushAsync();
                    const ctx = await getContextFromRender();
                    expect(scrollToCalls.filter((call) => !call.isInitialScroll)).toEqual([]);
                    ctx.state.didFinishInitialScroll = true;
                    ctx.state.contentInsetOverride = testCase.override;
                    ctx.state.isDragging = testCase.dragging;
                    ctx.state.isMomentumScrolling = testCase.momentum;
                    ctx.state.scroll = testCase.scroll ?? -before;
                    if (testCase.scrollingTo) ctx.state.scrollingTo = { animated: true, offset: 200 } as any;
                    // A real scroll into the middle runs a pass for its rows.
                    if (testCase.scroll) act(() => ctx.state.triggerCalculateItemsInView?.());
                    scrollToCalls = [];

                    rendered.rerender(list(after));
                    await flushAsync();
                    expect(scrollToCalls.map((call) => call.offset)).toEqual(testCase.reanchor ? [-after] : []);
                    if (!testCase.reanchor) expect(ctx.state.scroll).toBe(testCase.scroll ?? -before);
                    if (testCase.alignItemsAtEnd) {
                        expect(peek$(ctx, Signal.alignItemsAtEndPadding)).toBe(Math.max(0, 200 - 40 - after));
                    }
                    rendered.unmount();
                } finally {
                    Platform.OS = previous;
                }
            });
        }
    }
    it.each([
        { expected: 24, inset: 116, name: "resting at the top inset start", scroll: -116 },
        { expected: -6, inset: 116, name: "overscrolled 30 past the top inset start", scroll: -146 },
        { expected: 24, inset: 0, name: "resting at zero without an inset", scroll: 0 },
        { expected: -6, inset: 0, name: "overscrolled 30 without an inset", scroll: -30 },
    ])("compensates an iOS paddingTop change by its overscroll only while $name", async (testCase) => {
        Platform.OS = "ios";
        const { LegendList } = await import("../../src/components/LegendList?ios-padding-top-inset");
        const data = Array.from({ length: 50 }, (_, id) => ({ id }));
        const list = (paddingTop: number) => (
            <LegendList
                contentContainerStyle={{ paddingTop }}
                contentInset={{ bottom: 0, left: 0, right: 0, top: testCase.inset }}
                data={data}
                getFixedItemSize={() => 20}
                keyExtractor={(item: { id: number }) => String(item.id)}
                renderItem={() => null}
            />
        );
        const rendered = render(list(0));
        act(() => lastListProps.onLayout(layoutEvent));
        await flushAsync();
        const ctx = await getContextFromRender();
        ctx.state.scroll = testCase.scroll;
        requestAdjustCalls = [];

        rendered.rerender(list(24));
        await flushAsync();
        expect(requestAdjustCalls).toEqual([testCase.expected]);
        rendered.unmount();
    });

    it.each([
        [{}, -96],
        [{ initialScrollIndex: 0 }, -96],
        [{ initialScrollIndex: 3 }, 204],
        [{ initialScrollIndex: { index: 3, viewOffset: 24 } }, 180],
        [{ initialScrollOffset: -96 }, -96],
        [{ initialScrollOffset: 0 }, 0],
        [{ initialScrollOffset: 120 }, 120],
        [{ initialScrollAtEnd: true }, 800],
    ])("seeds an iOS initial target %j at exactly %i", async (initialProps, expected) => {
        Platform.OS = "ios";
        const { LegendList } = await import("../../src/components/LegendList?top-inset-initial-targets");
        const rendered = render(
            <LegendList
                contentInset={{ bottom: 0, left: 0, right: 0, top: 96 }}
                data={Array.from({ length: 10 }, (_, id) => ({ id }))}
                getFixedItemSize={() => 100}
                renderItem={() => null}
                {...initialProps}
            />,
        );
        const ctx = await getContextFromRender();
        // The native initial contentOffset is seeded before the first scroll event.
        if (!("initialScrollAtEnd" in initialProps)) expect(lastListProps.initialContentOffset).toBe(expected);
        act(() => lastListProps.onLayout(layoutEvent));
        await flushAsync();
        if ("initialScrollAtEnd" in initialProps)
            expect(resolveInitialScrollOffset(ctx, ctx.state.initialScroll!)).toBe(expected);
        rendered.unmount();
    });

    it("mounts empty iOS data at the resting top inset offset", async () => {
        Platform.OS = "ios";
        const { LegendList } = await import("../../src/components/LegendList?empty-top-inset-mount");
        const rendered = render(
            <LegendList contentInset={{ bottom: 0, left: 0, right: 0, top: 96 }} data={[]} renderItem={() => null} />,
        );
        expect(lastListProps.initialContentOffset).toBe(-96);
        const ctx = await getContextFromRender();
        act(() => lastListProps.onLayout(layoutEvent));
        await flushAsync();
        expect(scrollToCalls).toContainEqual(expect.objectContaining({ isInitialScroll: true, offset: -96 }));
        act(() => updateScroll(ctx, lastListProps.initialContentOffset, true, { fromNativeScrollEvent: true }));
        expect(ctx.state.scroll).toBe(-96);
        expect(getLayoutOffsets(ctx.state)).toEqual([]);
        rendered.unmount();
    });

    it.each([false, true])("keeps inset geometry after dataset replacement (initially empty: %s)", async (empty) => {
        Platform.OS = "ios";
        const { LegendList } = await import("../../src/components/LegendList?top-inset-data-replace");
        const first = [{ id: "a" }, { id: "b" }];
        const replacement = [{ id: "c" }, { id: "d" }];
        const list = (data: typeof first) => (
            <LegendList
                alignItemsAtEnd
                contentInset={{ bottom: 24, left: 0, right: 0, top: 96 }}
                data={data}
                getFixedItemSize={() => 20}
                keyExtractor={(item) => item.id}
                renderItem={() => null}
            />
        );
        const rendered = render(list(empty ? [] : first));
        act(() => lastListProps.onLayout(layoutEvent));
        await flushAsync();
        const ctx = await getContextFromRender();
        ctx.state.scroll = -96;
        rendered.rerender(list(replacement));
        await flushAsync();
        expect(peek$(ctx, Signal.alignItemsAtEndPadding)).toBe(40);
        expect(ctx.state.scroll).toBe(-96);
        expect(getLayoutOffsets(ctx.state)).toEqual([0, 20]);
        rendered.unmount();
    });

    it.each(["never", "automatic", "always"] as const)(
        "forwards iOS adjustment mode %s without changing explicit index targets",
        async (behavior) => {
            Platform.OS = "ios";
            const { LegendList } = await import("../../src/react-native?top-inset-adjustment");
            const rendered = render(
                <LegendList
                    automaticallyAdjustContentInsets={behavior === "automatic"}
                    contentInset={{ bottom: 0, left: 0, right: 0, top: 96 }}
                    contentInsetAdjustmentBehavior={behavior}
                    data={[1, 2]}
                    getFixedItemSize={() => 100}
                    initialScrollIndex={{ index: 1, viewPosition: 0 }}
                    renderItem={() => null}
                    stickyHeaderIndices={[0]}
                />,
            );
            const ctx = await getContextFromRender();
            expect(lastListProps.contentInsetAdjustmentBehavior).toBe(behavior);
            expect(lastListProps.automaticallyAdjustContentInsets).toBe(behavior === "automatic");
            expect(lastListProps.initialContentOffset).toBe(4);
            expect(ctx.state.props.stickyHeaderIndicesArr).toEqual([0]);
            rendered.unmount();
        },
    );

    it("rechecks the end-follow threshold when it changes while the list is stationary", async () => {
        const data = Array.from({ length: 20 }, (_, id) => ({ id: String(id) }));
        const { LegendList } = await import("../../src/components/LegendList?props-test-follow-threshold");
        const list = (threshold: number) => (
            <LegendList
                data={data}
                estimatedItemSize={50}
                getFixedItemSize={() => 50}
                keyExtractor={(item: { id: string }) => item.id}
                maintainScrollAtEndThreshold={threshold}
                renderItem={() => null}
            />
        );
        const rendered = render(list(0.01));
        const ctx = await getContextFromRender();
        act(() => {
            lastListProps.onLayout({ nativeEvent: { layout: { height: 500, width: 320, x: 0, y: 0 } } });
        });
        await flushAsync();
        act(() => updateScroll(ctx, 450, true));
        expect(peek$(ctx, "isWithinMaintainScrollAtEndThreshold")).toBe(false);

        rendered.rerender(list(0.1));
        expect(peek$(ctx, "isWithinMaintainScrollAtEndThreshold")).toBe(true);

        rendered.rerender(list(0.01));
        expect(peek$(ctx, "isWithinMaintainScrollAtEndThreshold")).toBe(false);

        interruptMaintainScrollAtEnd(ctx);
        expect(ctx.state.endFollowInterrupted).toBe(true);
        rendered.rerender(list(0.1));
        expect(peek$(ctx, "isWithinMaintainScrollAtEndThreshold")).toBe(true);
        expect(ctx.state.endFollowInterrupted).toBe(false);
        rendered.unmount();
    });

    it("skips data allocation for equivalent inline key extractors", async () => {
        const { LegendList } = await import("../../src/components/LegendList?inline-extractor-allocation");
        const data = [{ id: "a" }];
        const renderItem = () => null;
        const list = () => <LegendList data={data} keyExtractor={(item) => item.id} renderItem={renderItem} />;
        const rendered = render(list());
        const allocate = spyOn(allocationModule, "doInitialAllocateContainers");
        try {
            await act(async () => rendered.rerender(list()));
            expect(allocate).not.toHaveBeenCalled();
        } finally {
            allocate.mockRestore();
            rendered.unmount();
        }
    });

    it("does not recalculate all fixed sizes for an equivalent inline callback", async () => {
        const { LegendList } = await import("../../src/components/LegendList?fixed-inline-stable");
        const data = Array.from({ length: 100 }, (_, id) => ({ id }));
        const sizes = mock(() => 100);
        const list = () => <LegendList data={data} getFixedItemSize={() => sizes()} renderItem={() => null} />;
        const rendered = render(list());
        act(() => lastListProps.onLayout(layoutEvent));
        await flushAsync();
        sizes.mockClear();
        rendered.rerender(list());
        expect(sizes).not.toHaveBeenCalled();
        rendered.unmount();
    });

    it("recalculates positions when fixed sizing is enabled and disabled", async () => {
        const { LegendList } = await import("../../src/components/LegendList?fixed-size-toggle");
        const data = [{ id: "a" }, { id: "b" }, { id: "c" }];
        const fixed = (_item: { id: string }, index: number) => (index === 1 ? 150 : undefined);
        const list = (enabled: boolean) => (
            <LegendList
                data={data}
                estimatedItemSize={100}
                getFixedItemSize={enabled ? fixed : undefined}
                keyExtractor={(item) => item.id}
                renderItem={() => null}
            />
        );
        const rendered = render(list(false));
        act(() => lastListProps.onLayout(layoutEvent));
        await flushAsync();
        const ctx = await getContextFromRender();
        act(() =>
            updateItemSizesBatch(ctx, [
                { itemKey: "a", size: { height: 80, width: 320 } },
                { itemKey: "b", size: { height: 100, width: 320 } },
                { itemKey: "c", size: { height: 100, width: 320 } },
            ]),
        );
        await flushAsync();
        expect(getLayoutOffsets(ctx.state)).toEqual([0, 80, 180]);
        rendered.rerender(list(true));
        await flushAsync();
        expect(getLayoutOffsets(ctx.state)).toEqual([0, 80, 230]);
        expect(ctx.state.sizesKnown.get("a")).toBe(80);
        rendered.rerender(list(false));
        act(() => updateItemSizesBatch(ctx, [{ itemKey: "b", size: { height: 100, width: 320 } }]));
        await flushAsync();
        expect(ctx.state.sizesKnown.get("a")).toBe(80);
        expect(getLayoutOffsets(ctx.state)).toEqual([0, 80, 180]);
        rendered.unmount();
    });

    it("applies fixed sizes to measured rows reordered before the first layout", async () => {
        const { LegendList } = await import("../../src/components/LegendList?fixed-size-prelayout-reorder");
        let data = [{ id: "a" }, { id: "b" }, { id: "c" }];
        const ref = createRef<any>();
        const fixed = (item: { id: string }) => (item.id === "b" ? 150 : undefined);
        const list = (enabled: boolean) => (
            <LegendList
                data={data}
                estimatedItemSize={100}
                getFixedItemSize={enabled ? fixed : undefined}
                keyExtractor={(item) => item.id}
                ref={ref}
                renderItem={() => null}
            />
        );
        const rendered = render(list(false));
        const ctx = await getContextFromRender();
        act(() => {
            ref.current.setItemSize("a", { height: 80, width: 320 });
            ref.current.setItemSize("b", { height: 100, width: 320 });
            ref.current.setItemSize("c", { height: 100, width: 320 });
        });
        data = [data[1], data[0], data[2]];
        rendered.rerender(list(true));
        act(() => lastListProps.onLayout(layoutEvent));
        await flushAsync();
        expect(ctx.state.sizesKnown.get("a")).toBe(80);
        expect(ctx.state.sizesKnown.get("b")).toBe(150);
        expect(getLayoutOffsets(ctx.state)).toEqual([0, 150, 230]);
        rendered.unmount();
    });

    it("forces a full extraData position pass only with fixed sizing", async () => {
        const { LegendList } = await import("../../src/components/LegendList?extra-data-position-pass");
        const data = ["a", "b", "c"];
        const fixed = mock(() => 100);
        const list = (extraData: number, enabled: boolean) => (
            <LegendList
                data={data}
                estimatedItemSize={100}
                extraData={extraData}
                getFixedItemSize={enabled ? fixed : undefined}
                renderItem={() => null}
            />
        );
        const rendered = render(list(0, false));
        act(() => lastListProps.onLayout(layoutEvent));
        await flushAsync();
        const ctx = await getContextFromRender();
        const calculate = spyOn(calculateModule, "calculateItemsInView");
        try {
            rendered.rerender(list(1, false));
            await flushAsync();
            expect(calculate.mock.calls.some(([, options]) => options?.forceFullItemPositions)).toBe(false);
            rendered.rerender(list(1, true));
            await flushAsync();
            fixed.mockClear();
            calculate.mockClear();
            rendered.rerender(list(2, true));
            await flushAsync();
            expect(fixed).toHaveBeenCalledWith("a", 0, "");
            expect(getLayoutOffsets(ctx.state)).toEqual([0, 100, 200]);
            expect(calculate.mock.calls.some(([, options]) => options?.forceFullItemPositions)).toBe(true);
        } finally {
            calculate.mockRestore();
            rendered.unmount();
        }
    });

    it("anchors a prepend against the incoming spans and fixed sizes in one pass", async () => {
        const { LegendList } = await import("../../src/components/LegendList?combined-grid-update");
        const data = Array.from({ length: 100 }, (_, i) => String(i));
        const spans: unknown[] = [];
        const key = (item: string) => item;
        const list = (rows: string[], span: number) => (
            <LegendList
                data={rows}
                drawDistance={0}
                estimatedItemSize={50}
                extraData={span}
                getFixedItemSize={() => 50}
                keyExtractor={key}
                maintainVisibleContentPosition
                numColumns={2}
                overrideItemLayout={(layout, _item, _index, _columns, extra) => {
                    spans.push(extra);
                    layout.span = Number(extra);
                }}
                renderItem={() => null}
            />
        );
        const rendered = render(list(data, 1));
        act(() => lastListProps.onLayout(layoutEvent));
        await flushAsync();
        const ctx = await getContextFromRender();
        ctx.state.didContainersLayout = true;
        act(() => updateScroll(ctx, 1000, true));
        expect(ctx.state.idsInView[0]).toBe("40");
        requestAdjustCalls = [];
        spans.length = 0;
        const totals: number[] = [];
        const unsubscribe = listen$(ctx, "totalSize", (value) => totals.push(value));
        const calculate = spyOn(calculateModule, "calculateItemsInView");
        try {
            rendered.rerender(list(["-2", "-1", ...data], 2));
            expect(requestAdjustCalls).toEqual([1100]);
            expect(spans).toEqual(Array(102).fill(2));
            expect(totals).toEqual([5100]);
            expect(calculate).toHaveBeenCalledTimes(1);
        } finally {
            calculate.mockRestore();
            unsubscribe();
            rendered.unmount();
        }
    });

    it("preserves the visible anchor when extraData changes fixed sizes", async () => {
        const { LegendList } = await import("../../src/components/LegendList?fixed-mvcp-refresh");
        const data = [{ id: "a" }, { id: "b" }, { id: "c" }];
        let size = 100;
        const getFixedItemSize = (item: { id: string }) => (item.id === "a" ? size : 100);
        const list = (extraData: number) => (
            <LegendList
                data={data}
                extraData={extraData}
                getFixedItemSize={getFixedItemSize}
                keyExtractor={(item) => item.id}
                maintainVisibleContentPosition
                renderItem={() => null}
            />
        );
        const rendered = render(list(0));
        act(() => lastListProps.onLayout(layoutEvent));
        await flushAsync();
        const ctx = await getContextFromRender();
        ctx.state.didContainersLayout = true;
        ctx.state.idsInView = ["b"];
        ctx.state.scroll = 100;
        requestAdjustCalls = [];
        size = 150;
        rendered.rerender(list(1));
        expect(getLayoutOffsets(ctx.state)).toEqual([0, 150, 250]);
        expect(requestAdjustCalls).toContain(50);
        rendered.unmount();
    });

    it("does not apply a second anchor adjustment when fixed sizes shrink at the end", async () => {
        const { LegendList } = await import("../../src/components/LegendList?fixed-end-shrink");
        const data = ["a", "b", "c"];
        const list = (firstSize: number) => (
            <LegendList
                data={data}
                extraData={firstSize}
                getFixedItemSize={(item) => (item === "a" ? firstSize : 100)}
                keyExtractor={(item) => item}
                maintainScrollAtEnd
                maintainVisibleContentPosition
                renderItem={() => null}
            />
        );
        const rendered = render(list(200));
        act(() => lastListProps.onLayout(layoutEvent));
        await flushAsync();
        const ctx = await getContextFromRender();
        ctx.state.didContainersLayout = true;
        ctx.state.didFinishInitialScroll = true;
        ctx.state.scrollingTo = undefined;
        ctx.state.idsInView = ["b", "c"];
        ctx.state.scroll = ctx.state.scrollPending = 200;
        set$(ctx, "isFollowingEnd", true);
        requestAdjustCalls = [];

        rendered.rerender(list(100));
        await flushAsync();
        expect(requestAdjustCalls).toEqual([]);
        expect(ctx.state.scroll).toBe(100);
        expect(ctx.state.scrollPending).toBe(100);
        rendered.unmount();
    });

    it("follows the end when extraData refreshes fixed sizes", async () => {
        const { LegendList } = await import("../../src/components/LegendList?fixed-end-refresh");
        const data = ["a", "b", "c"];
        let size = 100;
        const getFixedItemSize = () => size;
        const list = (extraData: number) => (
            <LegendList
                data={data}
                extraData={extraData}
                getFixedItemSize={getFixedItemSize}
                maintainScrollAtEnd
                renderItem={() => null}
            />
        );
        const rendered = render(list(0));
        act(() => lastListProps.onLayout(layoutEvent));
        await flushAsync();
        const ctx = await getContextFromRender();
        ctx.state.didContainersLayout = true;
        ctx.state.didFinishInitialScroll = true;
        ctx.state.scrollingTo = undefined;
        ctx.state.scroll = 100;
        set$(ctx, "isFollowingEnd", true);
        scrollToCalls = [];
        size = 150;
        rendered.rerender(list(1));
        await flushAsync();
        expect(scrollToCalls).toContainEqual(expect.objectContaining({ index: 2, viewPosition: 1 }));
        rendered.unmount();
    });

    for (const change of ["callback", "extraData"] as const) {
        it(`refreshes offscreen fixed-size positions when extraData changes with ${change} sizing without MVCP`, async () => {
            const data = [{ id: "a" }, { id: "b" }, { id: "c" }];
            let fixedSize: number | undefined;
            const getFixedItemSize = () => fixedSize;
            const { LegendList } = await import("../../src/components/LegendList?props-test-fixed-size-positions");
            const list = (version: number) => (
                <LegendList
                    data={data}
                    drawDistance={0}
                    estimatedItemSize={100}
                    extraData={version}
                    getFixedItemSize={change === "callback" ? () => fixedSize : getFixedItemSize}
                    keyExtractor={(item: { id: string }) => item.id}
                    maintainVisibleContentPosition={false}
                    renderItem={() => null}
                />
            );
            const rendered = render(list(0));
            const ctx = await getContextFromRender();
            act(() => {
                lastListProps.onLayout({ nativeEvent: { layout: { height: 50, width: 320, x: 0, y: 0 } } });
            });
            await flushAsync();

            expect(getLayoutOffsets(ctx.state)).toEqual([0, 100, 200]);
            expect([...ctx.state.containerItemKeys.keys()]).not.toContain("c");
            expect(ctx.state.sizesKnown.has("c")).toBe(false);

            fixedSize = 150;
            rendered.rerender(list(1));
            expect(getLayoutOffsets(ctx.state)).toEqual([0, 150, 300]);
            expect(ctx.state.totalSize).toBe(450);

            fixedSize = 200;
            rendered.rerender(list(2));
            expect(getLayoutOffsets(ctx.state)).toEqual([0, 200, 400]);
            expect(ctx.state.totalSize).toBe(600);
            rendered.unmount();
        });
    }

    it("preserves measured sizes when extraData refreshes fixed sizes", async () => {
        const data = [{ id: "a" }, { id: "b" }, { id: "c" }];
        let fixedSize = 100;
        const getFixedItemSize = (item: { id: string }) => (item.id === "b" ? fixedSize : undefined);
        const { LegendList } = await import("../../src/components/LegendList?props-test-preserve-measured-sizes");
        const list = (extraData: number) => (
            <LegendList
                data={data}
                drawDistance={0}
                estimatedItemSize={100}
                extraData={extraData}
                getFixedItemSize={getFixedItemSize}
                keyExtractor={(item: { id: string }) => item.id}
                maintainVisibleContentPosition={false}
                renderItem={() => null}
            />
        );
        const rendered = render(list(0));
        const ctx = await getContextFromRender();
        act(() => {
            lastListProps.onLayout({ nativeEvent: { layout: { height: 50, width: 320, x: 0, y: 0 } } });
            updateItemSizesBatch(ctx, [
                { itemKey: "a", size: { height: 125, width: 320 } },
                { itemKey: "c", size: { height: 175, width: 320 } },
            ]);
        });
        await flushAsync();
        expect(getLayoutOffsets(ctx.state)).toEqual([0, 125, 225]);
        expect(ctx.state.sizesKnown.get("a")).toBe(125);
        expect(ctx.state.sizesKnown.get("c")).toBe(175);
        expect([...ctx.state.containerItemKeys.keys()]).not.toContain("c");

        fixedSize = 150;
        rendered.rerender(list(1));
        expect(ctx.state.sizesKnown.get("a")).toBe(125);
        expect(ctx.state.sizesKnown.get("b")).toBe(150);
        expect(ctx.state.sizesKnown.get("c")).toBe(175);
        expect(getLayoutOffsets(ctx.state)).toEqual([0, 125, 275]);
        expect(ctx.state.totalSize).toBe(450);
        rendered.unmount();
    });

    it("recalculates from a newly resolved fixed size above the non-MVCP render window", async () => {
        const data = [{ id: "a" }, { id: "b" }, { id: "c" }];
        let fixedSize: number | undefined;
        const { LegendList } = await import("../../src/components/LegendList?props-test-fixed-size-resolution");
        const rendered = render(
            <LegendList
                data={data}
                drawDistance={0}
                estimatedItemSize={100}
                getFixedItemSize={(_item, index) => (index === 0 ? fixedSize : undefined)}
                keyExtractor={(item: { id: string }) => item.id}
                maintainVisibleContentPosition={false}
                renderItem={() => null}
            />,
        );
        const ctx = await getContextFromRender();
        act(() => {
            lastListProps.onLayout({ nativeEvent: { layout: { height: 50, width: 320, x: 0, y: 0 } } });
            updateScroll(ctx, 200, true);
        });
        await flushAsync();
        expect(ctx.state.startBuffered).toBeGreaterThan(0);
        expect([...ctx.state.containerItemKeys.keys()]).not.toContain("a");
        expect(getLayoutOffsets(ctx.state)).toEqual([0, 100, 200]);

        act(() => {
            fixedSize = 150;
            expect(getKnownOrFixedItemSize(ctx, 0)).toBe(150);
            ctx.state.triggerCalculateItemsInView!();
        });
        expect(getLayoutOffsets(ctx.state)).toEqual([0, 150, 250]);
        expect(ctx.state.totalSize).toBe(350);
        rendered.unmount();
    });
});
