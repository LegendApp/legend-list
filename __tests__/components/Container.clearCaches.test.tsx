import * as React from "react";
import { Text } from "react-native";

import { Signal } from "@/state/Signal";
import * as slotSignal from "@/state/slotSignals";
import { beforeEach, describe, expect, it, mock } from "bun:test";
import { measureContainersInLayoutEffect } from "../../src/core/measureContainersInLayoutEffect.native";
import { getContainerLayoutEffectScope } from "../../src/core/scheduleContainerLayout";
import { syncMountedContainer } from "../../src/core/syncMountedContainer";
import { type StateContext, StateProvider, set$, useArr$, useStateContext } from "../../src/state/state";
import { createImperativeHandle } from "../../src/utils/createImperativeHandle";
import { getRenderedItem as renderAssignedItem } from "../../src/utils/getRenderedItem";
import { createMockState } from "../__mocks__/createMockState";
import TestRenderer, { act } from "../helpers/testRenderer";
import { registerBaseModuleMocks } from "../setup";

type TestItem = { id: string; label: string };

let measuredHeight = 80;
const measuredHeights = new Map<number, number>();

function registerPositionViewMeasureMock() {
    mock.module("@/components/PositionView", () => {
        const PositionView = ({
            children,
            id,
            refView,
        }: {
            children: React.ReactNode;
            id: number;
            refView: React.RefObject<any>;
        }) => {
            refView.current = {
                measure: (callback: (x: number, y: number, width: number, height: number) => void) => {
                    callback(0, 0, 320, measuredHeights.get(id) ?? measuredHeight);
                },
            };

            return <>{children}</>;
        };

        return {
            PositionView,
            PositionViewSticky: PositionView,
        };
    });
}

async function flushAsync() {
    await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 0));
    });
}

function LayoutCoordinator({ children }: { children: React.ReactNode }) {
    const ctx = useStateContext();
    const [containerLayoutEpoch] = useArr$([Signal.containerLayoutEpoch]);

    React.useLayoutEffect(() => {
        const targetContainerIds = getContainerLayoutEffectScope(ctx);
        if (targetContainerIds !== undefined) {
            measureContainersInLayoutEffect(ctx, targetContainerIds);
        }
    }, [ctx, containerLayoutEpoch]);

    return children;
}

beforeEach(() => {
    mock.restore();
    registerBaseModuleMocks();
    registerPositionViewMeasureMock();
    measuredHeight = 80;
    measuredHeights.clear();
});

describe("Container assigned index", () => {
    it("refreshes retained row content and callbacks after prepend, reorder, and deletion", async () => {
        const a = { id: "a", label: "Alpha" };
        const b = { id: "b", label: "Beta" };
        const x = { id: "x", label: "Extra" };
        let ctx!: StateContext;
        const onPress = mock((_index: number) => {});
        const { Container } = await import("../../src/components/Container?retained-index");
        const getRenderedItem = (key: string, id: number, onReadIndex?: () => void) =>
            renderAssignedItem(ctx, key, id, onReadIndex);

        function Harness() {
            ctx = useStateContext();
            const initialized = React.useRef(false);
            if (!initialized.current) {
                ctx.state = createMockState({
                    idCache: ["a", "b"],
                    indexByKey: new Map([
                        ["a", 0],
                        ["b", 1],
                    ]),
                    props: {
                        data: [a, b],
                        keyExtractor: (item: TestItem) => item.id,
                        renderItem: ({ item, index }: { item: TestItem; index: number }) => (
                            <Text onPress={() => onPress(index)} testID="retained-row">{`${item.id}:${index}`}</Text>
                        ),
                    },
                });
                set$(ctx, Signal.numColumns, 1);
                set$(ctx, "containerItemKey0", "b");
                set$(ctx, slotSignal.data(0), b);
                syncMountedContainer(ctx, 0, 1, { updateLayout: false });
                initialized.current = true;
            }
            return <Container getRenderedItem={getRenderedItem} horizontal={false} id={0} itemKey="b" recycleItems />;
        }

        let renderer!: TestRenderer.ReactTestRenderer;
        await act(async () => {
            renderer = TestRenderer.create(
                <StateProvider>
                    <Harness />
                </StateProvider>,
            );
        });
        try {
            const assertRow = (index: number) => {
                const row = renderer.root.findByProps({ testID: "retained-row" });
                expect(row.props.children).toBe(`b:${index}`);
                row.props.onPress();
                expect(onPress).toHaveBeenLastCalledWith(index);
            };
            assertRow(1);
            for (const data of [[x, a, b], [b, x, a], [a, b], [b]]) {
                const index = data.indexOf(b);
                await act(async () => {
                    ctx.state.previousData = ctx.state.props.data;
                    ctx.state.props.data = data;
                    ctx.state.idCache = data.map((item) => item.id);
                    ctx.state.indexByKey = new Map(data.map((item, i) => [item.id, i]));
                    ctx.state.dataChangeEpoch++;
                    syncMountedContainer(ctx, 0, index, { updateLayout: false });
                });
                assertRow(index);
            }
        } finally {
            await act(async () => renderer.unmount());
            ctx.state.scheduledWork.dispose();
        }
    });
});

describe("Container clearCaches measurement", () => {
    it("passes its physical container id to the render lookup", async () => {
        const data: TestItem[] = [{ id: "a", label: "Alpha" }];
        const getRenderedItem = mock(() => null);
        const { Container } = await import("../../src/components/Container?container-render-assignment-id");

        function Harness() {
            const ctx = useStateContext();
            const didInitialize = React.useRef(false);

            if (!didInitialize.current) {
                ctx.state = createMockState({
                    props: {
                        data,
                        keyExtractor: (item: TestItem) => item.id,
                    },
                });
                set$(ctx, slotSignal.column(7), 1);
                set$(ctx, slotSignal.span(7), 1);
                set$(ctx, slotSignal.data(7), data[0]);
                set$(ctx, "containerItemKey7", "a");
                set$(ctx, "containerPosition7", 0);
                set$(ctx, Signal.numColumns, 1);
                didInitialize.current = true;
            }

            return (
                <Container
                    getRenderedItem={getRenderedItem}
                    horizontal={false}
                    id={7}
                    itemKey="a"
                    recycleItems={false}
                />
            );
        }

        let renderer: TestRenderer.ReactTestRenderer;
        await act(async () => {
            renderer = TestRenderer.create(
                <StateProvider>
                    <Harness />
                </StateProvider>,
            );
        });

        expect(getRenderedItem).toHaveBeenCalledWith("a", 7, expect.any(Function), expect.any(Object));

        await act(async () => {
            renderer!.unmount();
        });
    });

    it("remeasures mounted containers from the layout effect after clearCaches", async () => {
        const data: TestItem[] = [{ id: "a", label: "Alpha" }];
        const sizesAtRecalculate: Array<number | undefined> = [];
        let ctxReady: StateContext | undefined;
        let handleReady: ReturnType<typeof createImperativeHandle> | undefined;
        const { Container } = await import("../../src/components/Container?clear-caches-sync-measure");

        function Harness() {
            const ctx = useStateContext();
            const didInitialize = React.useRef(false);

            if (!didInitialize.current) {
                ctx.state = createMockState({
                    averageSizes: { "": { avg: 80, num: 1 } },
                    didContainersLayout: true,
                    endBuffered: 0,
                    idCache: ["a"],
                    indexByKey: new Map([["a", 0]]),
                    positions: [0],
                    props: {
                        data,
                        estimatedItemSize: 100,
                        keyExtractor: (item: TestItem) => item.id,
                    },
                    sizes: new Map([["a", 80]]),
                    sizesKnown: new Map([["a", 80]]),
                    startBuffered: 0,
                    totalSize: 80,
                    triggerCalculateItemsInView: () => {
                        sizesAtRecalculate.push(ctx.state.sizesKnown.get("a"));
                    },
                });
                set$(ctx, slotSignal.column(0), 1);
                set$(ctx, slotSignal.span(0), 1);
                set$(ctx, slotSignal.data(0), data[0]);
                set$(ctx, "containerItemKey0", "a");
                set$(ctx, "containerPosition0", 0);
                set$(ctx, Signal.numColumns, 1);
                set$(ctx, "numContainers", 1);
                set$(ctx, "totalSize", 80);
                didInitialize.current = true;
            }

            React.useLayoutEffect(() => {
                ctxReady = ctx;
                handleReady = createImperativeHandle(ctx);
            }, [ctx]);

            return (
                <LayoutCoordinator>
                    <Container
                        getRenderedItem={() => ({
                            index: 0,
                            item: data[0],
                            renderedItem: <Text>{data[0].label}</Text>,
                        })}
                        horizontal={false}
                        id={0}
                        itemKey="a"
                        recycleItems={false}
                    />
                </LayoutCoordinator>
            );
        }

        let renderer: TestRenderer.ReactTestRenderer;
        await act(async () => {
            renderer = TestRenderer.create(
                <StateProvider>
                    <Harness />
                </StateProvider>,
            );
        });
        await flushAsync();

        expect(ctxReady?.state.sizesKnown.get("a")).toBe(80);

        sizesAtRecalculate.length = 0;
        measuredHeight = 140;

        await act(async () => {
            handleReady?.clearCaches();
        });

        expect(sizesAtRecalculate).toEqual([undefined]);
        expect(ctxReady?.state.sizesKnown.get("a")).toBe(140);

        await act(async () => {
            renderer!.unmount();
        });
    });

    it("removes the mounted container layout trigger when the container unmounts", async () => {
        const data: TestItem[] = [{ id: "a", label: "Alpha" }];
        let ctxReady: StateContext | undefined;
        const { Container } = await import("../../src/components/Container?clear-caches-trigger-cleanup");

        function Harness() {
            const ctx = useStateContext();
            const didInitialize = React.useRef(false);

            if (!didInitialize.current) {
                ctx.state = createMockState({
                    didContainersLayout: true,
                    endBuffered: 0,
                    idCache: ["a"],
                    indexByKey: new Map([["a", 0]]),
                    positions: [0],
                    props: {
                        data,
                        keyExtractor: (item: TestItem) => item.id,
                    },
                    sizes: new Map([["a", 80]]),
                    sizesKnown: new Map([["a", 80]]),
                    startBuffered: 0,
                    totalSize: 80,
                });
                set$(ctx, slotSignal.column(0), 1);
                set$(ctx, slotSignal.span(0), 1);
                set$(ctx, slotSignal.data(0), data[0]);
                set$(ctx, "containerItemKey0", "a");
                set$(ctx, "containerPosition0", 0);
                set$(ctx, Signal.numColumns, 1);
                set$(ctx, "totalSize", 80);
                didInitialize.current = true;
            }

            React.useLayoutEffect(() => {
                ctxReady = ctx;
            }, [ctx]);

            return (
                <LayoutCoordinator>
                    <Container
                        getRenderedItem={() => ({
                            index: 0,
                            item: data[0],
                            renderedItem: <Text>{data[0].label}</Text>,
                        })}
                        horizontal={false}
                        id={0}
                        itemKey="a"
                        recycleItems={false}
                    />
                </LayoutCoordinator>
            );
        }

        let renderer: TestRenderer.ReactTestRenderer;
        await act(async () => {
            renderer = TestRenderer.create(
                <StateProvider>
                    <Harness />
                </StateProvider>,
            );
        });

        expect(ctxReady?.viewRefs.size).toBe(1);
        expect(ctxReady?.viewRefs.get(0)?.triggerLayout).toBeFunction();

        await act(async () => {
            renderer!.unmount();
        });

        expect(ctxReady?.viewRefs.size).toBe(0);
    });

    it("updates a non-pending layout-effect measurement while batching pending containers", async () => {
        const data: TestItem[] = [
            { id: "a", label: "Alpha" },
            { id: "b", label: "Beta" },
        ];
        let ctxReady: StateContext | undefined;
        measuredHeights.set(0, 175);
        measuredHeights.set(1, 220);
        const { Container } = await import("../../src/components/Container?non-pending-seed-batch");

        function Harness() {
            const ctx = useStateContext();
            const didInitialize = React.useRef(false);

            if (!didInitialize.current) {
                ctx.state = createMockState({
                    averageSizes: { "": { avg: 100, num: 2 } },
                    didContainersLayout: true,
                    endBuffered: 1,
                    idCache: ["a", "b"],
                    indexByKey: new Map([
                        ["a", 0],
                        ["b", 1],
                    ]),
                    positions: [0, 100],
                    props: {
                        data,
                        estimatedItemSize: 100,
                        keyExtractor: (item: TestItem) => item.id,
                    },
                    sizes: new Map([
                        ["a", 100],
                        ["b", 100],
                    ]),
                    sizesKnown: new Map([
                        ["a", 100],
                        ["b", 100],
                    ]),
                    startBuffered: 0,
                    totalSize: 200,
                    userScrollAnchorReset: { keys: new Set(["b"]) },
                });
                set$(ctx, slotSignal.column(0), 1);
                set$(ctx, slotSignal.column(1), 1);
                set$(ctx, slotSignal.span(0), 1);
                set$(ctx, slotSignal.span(1), 1);
                set$(ctx, slotSignal.data(0), data[0]);
                set$(ctx, slotSignal.data(1), data[1]);
                set$(ctx, "containerItemKey0", "a");
                set$(ctx, "containerItemKey1", "b");
                set$(ctx, "containerPosition0", 0);
                set$(ctx, "containerPosition1", 100);
                set$(ctx, Signal.numColumns, 1);
                set$(ctx, "numContainers", 2);
                set$(ctx, "totalSize", 200);
                ctx.state.containerItemKeys.set("a", 0);
                ctx.state.containerItemKeys.set("b", 1);
                didInitialize.current = true;
            }

            React.useLayoutEffect(() => {
                ctxReady = ctx;
            }, [ctx]);

            const getRenderedItem = (itemKey: string) => {
                const index = itemKey === "a" ? 0 : 1;
                const item = data[index];
                return {
                    index,
                    item,
                    renderedItem: <Text>{item.label}</Text>,
                };
            };

            return (
                <LayoutCoordinator>
                    <Container
                        getRenderedItem={getRenderedItem}
                        horizontal={false}
                        id={0}
                        itemKey="a"
                        recycleItems={false}
                    />
                    <Container
                        getRenderedItem={getRenderedItem}
                        horizontal={false}
                        id={1}
                        itemKey="b"
                        recycleItems={false}
                    />
                </LayoutCoordinator>
            );
        }

        let renderer: TestRenderer.ReactTestRenderer;
        await act(async () => {
            renderer = TestRenderer.create(
                <StateProvider>
                    <Harness />
                </StateProvider>,
            );
        });

        expect(ctxReady?.state.sizesKnown.get("a")).toBe(175);
        expect(ctxReady?.state.sizesKnown.get("b")).toBe(220);
        expect(ctxReady?.state.userScrollAnchorReset?.keys.has("b") ?? false).toBe(false);

        await act(async () => {
            renderer!.unmount();
        });
    });
});
