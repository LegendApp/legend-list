import * as React from "react";
import { Text } from "react-native";

import { Signal } from "@/state/Signal";
import * as slotSignal from "@/state/slotSignals";
import { afterEach, beforeEach, describe, expect, it, mock } from "bun:test";
import { Platform } from "../../src/platform/Platform";
import { useArr$ } from "../../src/state/state";
import type { LegendListRef } from "../../src/types.base";
import { skipLayoutInvariants } from "../helpers/layoutInvariantHarness";
import TestRenderer, { act } from "../helpers/testRenderer";
import { installFakeClock } from "../helpers/webScrollHarness";
import { registerBaseModuleMocks } from "../setup";

const layoutEvent = {
    nativeEvent: { layout: { height: 200, width: 320, x: 0, y: 0 } },
};

async function flushAsync() {
    await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 0));
    });
}

async function flushFrames(count = 4) {
    for (let i = 0; i < count; i++) {
        await flushAsync();
    }
}

async function cleanupRenderer(renderer: TestRenderer.ReactTestRenderer) {
    await act(async () => {
        renderer.unmount();
    });
}

function collectTextFromTree(node: any, values: string[] = []) {
    if (node == null) {
        return values;
    }

    if (typeof node === "string") {
        values.push(node);
        return values;
    }

    if (Array.isArray(node)) {
        for (const child of node) {
            collectTextFromTree(child, values);
        }
        return values;
    }

    if (node.children) {
        collectTextFromTree(node.children, values);
    }

    return values;
}

function getRenderedLabels(renderer: TestRenderer.ReactTestRenderer) {
    return Array.from(new Set(collectTextFromTree(renderer.toJSON()).filter((value) => value.startsWith("Item "))));
}

function createItems(count: number) {
    return Array.from({ length: count }, (_, index) => ({
        id: `item-${index}`,
        label: `Item ${index}`,
    }));
}

function expectRenderedWindow(
    renderer: TestRenderer.ReactTestRenderer,
    options: {
        absent?: string[];
        present: string[];
    },
) {
    const labels = getRenderedLabels(renderer);

    for (const expected of options.present) {
        expect(labels).toContain(expected);
    }

    for (const unexpected of options.absent ?? []) {
        expect(labels).not.toContain(unexpected);
    }
}

function expectScrollClose(ref: React.RefObject<LegendListRef | null>, expected: number) {
    expect(Math.abs((ref.current?.getState().scroll ?? 0) - expected) <= 1).toBe(true);
}

function expectScrollCallsContain(scrollCalls: number[], expected: number) {
    expect(scrollCalls.some((value) => Math.abs(value - expected) <= 1)).toBe(true);
}

function createScrollHarness() {
    const scrollCalls: number[] = [];
    let lastProps: any;
    let lastScrollOptions: { animated?: boolean; x?: number; y?: number } | undefined;

    const ScrollHarness = React.forwardRef(function ScrollHarnessComponent(props: any, ref: React.Ref<any>) {
        const currentOffsetRef = React.useRef(0);
        lastProps = props;

        React.useImperativeHandle(
            ref,
            () => ({
                flashScrollIndicators: () => {},
                getCurrentScrollOffset: () => currentOffsetRef.current,
                getScrollableNode: () => ({}),
                getScrollEventTarget: () => null,
                getScrollResponder: () => null,
                measure: (cb: (x: number, y: number, width: number, height: number) => void) => cb(0, 0, 320, 200),
                scrollTo: (options: { animated?: boolean; x?: number; y?: number }) => {
                    lastScrollOptions = options;
                    const { x = 0, y = 0 } = options;
                    const next = props.horizontal ? x : y;
                    currentOffsetRef.current = next ?? 0;
                    scrollCalls.push(currentOffsetRef.current);
                },
                scrollToEnd: () => {},
            }),
            [props.horizontal],
        );

        return <>{props.children}</>;
    });

    return {
        getLastProps: () => lastProps,
        getLastScrollOptions: () => lastScrollOptions,
        ScrollHarness,
        scrollCalls,
    };
}

function IntegrationContainer({
    getRenderedItem,
    id,
}: {
    getRenderedItem: (key: string, containerId: number) => any;
    id: number;
}) {
    const [data, itemKey, extraData] = useArr$([slotSignal.data(id), `containerItemKey${id}`, Signal.extraData]);
    const renderedItemInfo = React.useMemo(
        () => (itemKey !== undefined ? getRenderedItem(itemKey, id) : null),
        [data, extraData, getRenderedItem, itemKey],
    );
    return <>{renderedItemInfo?.renderedItem ?? null}</>;
}

function IntegrationListComponent(props: any) {
    const [numContainersPooled = 0] = useArr$(["numContainersPooled"]);
    const contentOffset =
        props.initialContentOffset !== undefined
            ? props.horizontal
                ? { x: props.initialContentOffset, y: 0 }
                : { x: 0, y: props.initialContentOffset }
            : undefined;
    const renderedItems = props.canRender
        ? Array.from({ length: numContainersPooled }, (_, id) => (
              <IntegrationContainer getRenderedItem={props.getRenderedItem} id={id} key={id} />
          ))
        : null;

    if (!props.renderScrollComponent) {
        return <>{renderedItems}</>;
    }

    return props.renderScrollComponent({
        children: renderedItems,
        contentContainerStyle: props.contentContainerStyle,
        contentOffset,
        horizontal: props.horizontal,
        onLayout: props.onLayout,
        onScroll: props.onScroll,
        ref: props.refScrollView,
        style: props.style,
    });
}

function registerIntegrationListComponentMock() {
    mock.module("@/components/ListComponent", () => ({
        ListComponent: IntegrationListComponent,
    }));
}

async function loadLegendList(importKey: string) {
    return import(`../../src/components/LegendList?${importKey}`);
}

async function renderInitialScrollScenario(options: {
    data: Array<{ id: string; label: string }>;
    importKey: string;
    legendListProps?: Record<string, unknown>;
    platform?: "ios" | "android" | "web";
    strictMode?: boolean;
}) {
    const previousPlatform = Platform.OS;
    Platform.OS = options.platform ?? "ios";
    const { ScrollHarness, getLastProps, getLastScrollOptions, scrollCalls } = createScrollHarness();
    const { LegendList } = await loadLegendList(options.importKey);
    const ref = React.createRef<LegendListRef>();

    const renderList = (data: Array<{ id: string; label: string }>, legendListProps = options.legendListProps) => {
        const list = (
            <LegendList
                data={data}
                drawDistance={0}
                estimatedItemSize={100}
                getFixedItemSize={() => 100}
                keyExtractor={(item: { id: string }) => item.id}
                ref={ref}
                renderItem={({ item }: { item: { label: string } }) => <Text>{item.label}</Text>}
                renderScrollComponent={(props) => <ScrollHarness {...props} />}
                {...legendListProps}
            />
        );
        return options.strictMode ? <React.StrictMode>{list}</React.StrictMode> : list;
    };

    let renderer: TestRenderer.ReactTestRenderer;
    await act(async () => {
        renderer = TestRenderer.create(renderList(options.data));
    });
    await flushFrames();

    const fireLayout = async () => {
        await act(async () => {
            getLastProps()?.onLayout?.(layoutEvent as any);
        });
        await flushFrames(12);
    };

    const rerender = async (
        data: Array<{ id: string; label: string }>,
        legendListProps = options.legendListProps,
        frames = 12,
    ) => {
        await act(async () => {
            renderer!.update(renderList(data, legendListProps));
        });
        await flushFrames(frames);
    };

    const cleanup = async () => {
        Platform.OS = previousPlatform;
        await cleanupRenderer(renderer!);
    };

    return {
        cleanup,
        fireLayout,
        getLastProps,
        getLastScrollOptions,
        ref,
        renderer: renderer!,
        rerender,
        scrollCalls,
    };
}

beforeEach(() => {
    mock.restore();
    registerBaseModuleMocks();
    registerIntegrationListComponentMock();
    Platform.OS = "ios";
});

afterEach(() => {
    Platform.OS = "ios";
});

describe("LegendList initial scroll integration", () => {
    for (const platform of ["ios", "android", "web"] as const) {
        it(`follows an append during the final initial dispatch after a shrink on ${platform}`, async () => {
            // Known gap: the append re-arms bootstrap from offset 0, so rows 0-2 render
            // while the view is still at 1300 until the bootstrap pass runs.
            skipLayoutInvariants();
            const scenario = await renderInitialScrollScenario({
                data: createItems(18),
                importKey: `append-during-initial-dispatch-${platform}`,
                legendListProps: {
                    initialScrollAtEnd: true,
                    maintainScrollAtEnd: { animated: true, on: { dataAppend: true } },
                },
                platform,
            });
            await scenario.fireLayout();
            expectScrollClose(scenario.ref, 1600);
            const clock = installFakeClock();
            try {
                // A shrink is not owned by append-only maintenance, so bootstrap
                // rearms the preserved target and dispatches a new initial scroll.
                const callsBeforeShrink = scenario.scrollCalls.length;
                await scenario.rerender(createItems(15), undefined, 0);
                for (let frame = 0; frame < 10 && scenario.scrollCalls.length === callsBeforeShrink; frame++) {
                    await act(async () => clock.tick());
                }
                expect(scenario.scrollCalls.length).toBeGreaterThan(callsBeforeShrink);
                expect(scenario.getLastScrollOptions()).toMatchObject({ animated: false, y: 1300 });

                // Append before delivering the final initial scroll's onScroll.
                await scenario.rerender(createItems(21), undefined, 0);
                await act(async () => {
                    scenario.getLastProps().onScroll({ nativeEvent: { contentOffset: { x: 0, y: 1300 } } });
                    clock.advance(1200);
                });
                expect(scenario.getLastScrollOptions()).toMatchObject({ animated: true, y: 1900 });
                await act(async () => {
                    scenario.getLastProps().onScroll({ nativeEvent: { contentOffset: { x: 0, y: 1900 } } });
                });
                expectScrollClose(scenario.ref, 1900);
                expectRenderedWindow(scenario.renderer, { present: ["Item 20"] });
            } finally {
                clock.restore();
                await scenario.cleanup();
            }
        });

        it(`follows overlapping appends after initial end scrolling on ${platform}`, async () => {
            const scenario = await renderInitialScrollScenario({
                data: createItems(18),
                importKey: `rapid-append-${platform}`,
                legendListProps: { initialScrollAtEnd: true, maintainScrollAtEnd: { animated: true } },
                platform,
            });
            await scenario.fireLayout();
            expectScrollClose(scenario.ref, 1600);
            const clock = installFakeClock();
            try {
                for (const count of [21, 24, 27, 30]) {
                    await scenario.rerender(createItems(count), undefined, 0);
                    await act(async () => {
                        clock.tick();
                    });
                }
                await act(async () => {
                    clock.advance(1200);
                });
                expectScrollCallsContain(scenario.scrollCalls, 2800);
                expect(scenario.getLastScrollOptions()?.animated).toBe(true);
                await act(async () => {
                    scenario.getLastProps().onScroll({ nativeEvent: { contentOffset: { x: 0, y: 2800 } } });
                });
                expectScrollClose(scenario.ref, 2800);
                expectRenderedWindow(scenario.renderer, { present: ["Item 29"] });
            } finally {
                clock.restore();
                await scenario.cleanup();
            }
        });
    }

    it("renders the expected window for fixed-size initialScrollIndex", async () => {
        const data = createItems(10);
        const scenario = await renderInitialScrollScenario({
            data,
            importKey: "initial-scroll-render-index-window",
            legendListProps: {
                initialScrollIndex: 5,
            },
        });

        await scenario.fireLayout();

        expectScrollClose(scenario.ref, 500);
        expectRenderedWindow(scenario.renderer, {
            absent: ["Item 0", "Item 9"],
            present: ["Item 5", "Item 6"],
        });

        await scenario.cleanup();
    });

    it("renders the centered target window for object initialScrollIndex", async () => {
        const data = createItems(10);
        const scenario = await renderInitialScrollScenario({
            data,
            importKey: "initial-scroll-render-index-centered",
            legendListProps: {
                initialScrollIndex: { index: 5, viewPosition: 0.5 },
            },
        });

        await scenario.fireLayout();

        expect(Math.abs((scenario.ref.current?.getState().scroll ?? 0) - 450) <= 1).toBe(true);
        expect(scenario.ref.current?.getState().startBuffered).toBe(4);
        expectRenderedWindow(scenario.renderer, {
            absent: ["Item 0", "Item 9"],
            present: ["Item 5", "Item 6"],
        });

        await scenario.cleanup();
    });

    it("applies viewOffset on object initialScrollIndex and renders the adjusted window", async () => {
        const data = createItems(10);
        const scenario = await renderInitialScrollScenario({
            data,
            importKey: "initial-scroll-render-index-centered-offset",
            legendListProps: {
                initialScrollIndex: { index: 5, viewOffset: 25, viewPosition: 0.5 },
            },
        });

        await scenario.fireLayout();

        expectScrollClose(scenario.ref, 425);
        expect(scenario.ref.current?.getState().startBuffered).toBe(4);
        expectRenderedWindow(scenario.renderer, {
            absent: ["Item 0", "Item 9"],
            present: ["Item 5", "Item 6"],
        });

        await scenario.cleanup();
    });

    it("clamps a centered end-facing initialScrollIndex to the tail window", async () => {
        const data = createItems(10);
        const scenario = await renderInitialScrollScenario({
            data,
            importKey: "initial-scroll-render-index-centered-tail-clamped",
            legendListProps: {
                initialScrollIndex: { index: 9, viewPosition: 0.5 },
            },
        });

        await scenario.fireLayout();

        expectScrollClose(scenario.ref, 800);
        expectRenderedWindow(scenario.renderer, {
            absent: ["Item 0", "Item 1"],
            present: ["Item 8", "Item 9"],
        });

        await scenario.cleanup();
    });

    it("issues initialScrollOffset as a raw absolute content offset request", async () => {
        const { ScrollHarness, getLastProps, scrollCalls } = createScrollHarness();
        const { LegendList } = await loadLegendList("initial-scroll-integration-offset");
        const ref = React.createRef<LegendListRef>();
        const data = Array.from({ length: 20 }, (_, index) => ({ id: `item-${index}` }));

        let renderer: any;
        await act(async () => {
            renderer = TestRenderer.create(
                <LegendList
                    data={data}
                    estimatedItemSize={100}
                    getFixedItemSize={() => 100}
                    initialScrollOffset={250}
                    keyExtractor={(item: { id: string }) => item.id}
                    ref={ref}
                    renderItem={({ item }: { item: { id: string } }) => <Text>{item.id}</Text>}
                    renderScrollComponent={(props) => <ScrollHarness {...props} />}
                />,
            );
        });

        await flushAsync();

        expect(getLastProps()?.contentOffset?.y).toBe(250);

        await act(async () => {
            getLastProps()?.onLayout?.(layoutEvent as any);
        });
        await flushFrames(6);

        expect(scrollCalls.some((value) => Math.abs(value - 250) <= 1)).toBe(true);
        expect(ref.current?.getState().scroll).toBe(250);

        await cleanupRenderer(renderer);
    });

    it("renders the expected window for offset-only initial scrolls", async () => {
        const data = createItems(10);
        const scenario = await renderInitialScrollScenario({
            data,
            importKey: "initial-scroll-render-offset-window",
            legendListProps: {
                initialScrollOffset: 250,
            },
        });

        await scenario.fireLayout();

        expect(Math.abs((scenario.ref.current?.getState().scroll ?? 0) - 250) <= 1).toBe(true);
        expectRenderedWindow(scenario.renderer, {
            absent: ["Item 0", "Item 9"],
            present: ["Item 2", "Item 3"],
        });

        await scenario.cleanup();
    });

    it("keeps oversized initialScrollOffset as the raw request when the scroller reports that offset back", async () => {
        const data = createItems(10);
        const scenario = await renderInitialScrollScenario({
            data,
            importKey: "initial-scroll-render-offset-clamped-tail",
            legendListProps: {
                initialScrollOffset: 950,
            },
        });

        expect(scenario.getLastProps()?.contentOffset?.y).toBe(950);

        await scenario.fireLayout();

        expectScrollClose(scenario.ref, 950);

        await scenario.cleanup();
    });

    it("renders the tail window for initialScrollAtEnd", async () => {
        const data = createItems(10);
        const scenario = await renderInitialScrollScenario({
            data,
            importKey: "initial-scroll-render-at-end-window",
            legendListProps: {
                initialScrollAtEnd: true,
            },
        });

        await scenario.fireLayout();

        expect(Math.abs((scenario.ref.current?.getState().scroll ?? 0) - 800) <= 1).toBe(true);
        expectRenderedWindow(scenario.renderer, {
            absent: ["Item 0", "Item 1"],
            present: ["Item 8", "Item 9"],
        });

        await scenario.cleanup();
    });

    it("keeps initialScrollAtEnd at the origin when the content already fits", async () => {
        const data = createItems(2);
        const scenario = await renderInitialScrollScenario({
            data,
            importKey: "initial-scroll-render-at-end-short-content",
            legendListProps: {
                initialScrollAtEnd: true,
            },
        });

        await scenario.fireLayout();

        expect(scenario.ref.current?.getState().scroll).toBe(0);
        expect(getRenderedLabels(scenario.renderer)).toEqual(["Item 1", "Item 0"]);

        await scenario.cleanup();
    });

    it("renders from the origin for zero-valued initial targets", async () => {
        const data = createItems(10);
        const scenario = await renderInitialScrollScenario({
            data,
            importKey: "initial-scroll-render-origin-zero",
            legendListProps: {
                initialScrollIndex: 0,
            },
        });

        await scenario.fireLayout();

        expect(scenario.ref.current?.getState().scroll).toBe(0);
        expectRenderedWindow(scenario.renderer, {
            absent: ["Item 5", "Item 9"],
            present: ["Item 0", "Item 1"],
        });

        await scenario.cleanup();
    });

    it("re-targets initialScrollAtEnd when data arrives after mount", async () => {
        const { ScrollHarness, getLastProps, scrollCalls } = createScrollHarness();
        const { LegendList } = await loadLegendList("initial-scroll-integration-end");
        const ref = React.createRef<LegendListRef>();

        const renderList = (data: Array<{ id: string }>) => (
            <LegendList
                data={data}
                estimatedItemSize={100}
                getFixedItemSize={() => 100}
                initialScrollAtEnd
                keyExtractor={(item: { id: string }) => item.id}
                ref={ref}
                renderItem={({ item }: { item: { id: string } }) => <Text>{item.id}</Text>}
                renderScrollComponent={(props) => <ScrollHarness {...props} />}
            />
        );

        let renderer: any;
        await act(async () => {
            renderer = TestRenderer.create(renderList([]));
        });
        await flushAsync();

        await act(async () => {
            getLastProps()?.onLayout?.(layoutEvent as any);
        });
        await flushAsync();

        const items = Array.from({ length: 5 }, (_, index) => ({ id: `item-${index}` }));
        await act(async () => {
            renderer.update(renderList(items));
        });
        await flushFrames(12);

        await act(async () => {
            getLastProps()?.onLayout?.(layoutEvent as any);
        });
        await flushFrames(12);

        expect(scrollCalls.some((value) => value > 200)).toBe(true);
        expect((ref.current?.getState().scroll ?? 0) > 200).toBe(true);

        await cleanupRenderer(renderer);
    });

    it("renders the tail window when initialScrollAtEnd data arrives after mount", async () => {
        const scenario = await renderInitialScrollScenario({
            data: [],
            importKey: "initial-scroll-render-at-end-async-window",
            legendListProps: {
                initialScrollAtEnd: true,
            },
        });

        await scenario.fireLayout();
        await scenario.rerender(createItems(5));

        expect(Math.abs((scenario.ref.current?.getState().scroll ?? 0) - 300) <= 1).toBe(true);
        expectRenderedWindow(scenario.renderer, {
            absent: ["Item 0"],
            present: ["Item 3", "Item 4"],
        });

        await scenario.cleanup();
    });

    it("preserves a fresh dataKey transition across a render before parent layout effects", async () => {
        const firstVisible = mock(() => {});
        const initialData = createItems(5).map((item) => ({ ...item, id: `initial-${item.id}` }));
        const nextData = createItems(10).map((item) => ({ ...item, id: `next-${item.id}` }));
        const scenario = await renderInitialScrollScenario({
            data: initialData,
            importKey: "initial-scroll-render-at-end-data-key-replacement",
            legendListProps: {
                dataKey: "initial",
                getFixedItemSize: () => 100,
                initialScrollOffset: 300,
                onFirstVisibleItemChanged: firstVisible,
                viewabilityConfig: { startOffset: 110 },
            },
            platform: "ios",
            strictMode: true,
        });

        await scenario.fireLayout();
        expectScrollClose(scenario.ref, 300);

        await scenario.rerender(nextData, {
            dataKey: "next",
            getFixedItemSize: () => 100,
            initialScrollOffset: 800,
            onFirstVisibleItemChanged: firstVisible,
            viewabilityConfig: { startOffset: 110 },
        });

        expectScrollClose(scenario.ref, 800);
        expectScrollCallsContain(scenario.scrollCalls, 800);
        expect(firstVisible.mock.calls.at(-1)?.[0]).toMatchObject({ index: 9 });

        await scenario.cleanup();
    });

    for (const recycleItems of [false, true]) {
        for (const target of ["end", "unread", "jump"] as const) {
            it(`allocates the destination window on web dataset switches (${target}, recycling ${recycleItems})`, async () => {
                const allocated: number[] = [];
                const dataA = createItems(151).map((item) => ({ ...item, id: `a-${item.id}` }));
                const dataB = createItems(19).map((item) => ({ ...item, id: `b-${item.id}` }));
                const props = (dataKey: string) => ({
                    dataKey,
                    initialScrollAtEnd: target === "end",
                    initialScrollIndex:
                        target === "end" ? undefined : dataKey === "a" ? (target === "unread" ? 75 : 130) : 10,
                    recycleItems,
                    renderItem: ({ index, item }: { index: number; item: { id: string; label: string } }) => {
                        if (item.id.startsWith("a-")) allocated.push(index);
                        return <Text>{item.label}</Text>;
                    },
                });
                const scenario = await renderInitialScrollScenario({
                    data: dataB,
                    importKey: `dataset-switch-${target}-${recycleItems}`,
                    legendListProps: props("b"),
                    platform: "web",
                });
                try {
                    await scenario.fireLayout();
                    for (const dataKey of ["a", "b", "a"]) {
                        allocated.length = 0;
                        await scenario.rerender(dataKey === "a" ? dataA : dataB, props(dataKey));
                        if (dataKey === "a") {
                            const index = target === "end" ? 150 : target === "unread" ? 75 : 130;
                            expect(allocated.length).toBeGreaterThan(0);
                            expect(Math.min(...allocated)).toBeGreaterThan(index - 10);
                            expectScrollClose(scenario.ref, target === "end" ? 14900 : index * 100);
                        }
                    }
                    const fresh = await renderInitialScrollScenario({
                        data: dataA,
                        importKey: `dataset-switch-fresh-${target}-${recycleItems}`,
                        legendListProps: props("a"),
                        platform: "web",
                    });
                    try {
                        await fresh.fireLayout();
                        const switched = scenario.ref.current!.getState();
                        const mounted = fresh.ref.current!.getState();
                        expect(switched.scroll).toBe(mounted.scroll);
                        expect(switched.startBuffered).toBe(mounted.startBuffered);
                        expect(switched.endBuffered).toBe(mounted.endBuffered);
                    } finally {
                        await fresh.cleanup();
                    }
                } finally {
                    await scenario.cleanup();
                }
            });
        }
    }

    it("renders the target window when initialScrollIndex becomes available with data", async () => {
        const scenario = await renderInitialScrollScenario({
            data: [],
            importKey: "initial-scroll-render-late-index-async-window",
            legendListProps: {
                initialScrollIndex: undefined,
            },
        });

        await scenario.fireLayout();
        await scenario.rerender(createItems(5), {
            initialScrollIndex: 2,
        });

        expectScrollClose(scenario.ref, 200);
        expectRenderedWindow(scenario.renderer, {
            absent: ["Item 0"],
            present: ["Item 2", "Item 3"],
        });

        await scenario.cleanup();
    });

    it("renders from the latest initialScrollIndex when empty data is replaced", async () => {
        const scenario = await renderInitialScrollScenario({
            data: [],
            importKey: "initial-scroll-render-replaced-index-async-window",
            legendListProps: {
                initialScrollIndex: 1,
            },
        });

        await scenario.fireLayout();
        await scenario.rerender(createItems(5), {
            initialScrollIndex: 3,
        });

        expectScrollClose(scenario.ref, 300);
        expectRenderedWindow(scenario.renderer, {
            absent: ["Item 0"],
            present: ["Item 3", "Item 4"],
        });

        await scenario.cleanup();
    });

    it("keeps async initialScrollAtEnd at the origin when the arriving data fits in view", async () => {
        const scenario = await renderInitialScrollScenario({
            data: [],
            importKey: "initial-scroll-render-at-end-async-short-content",
            legendListProps: {
                initialScrollAtEnd: true,
            },
        });

        await scenario.fireLayout();
        await scenario.rerender(createItems(2));

        expect(scenario.ref.current?.getState().scroll).toBe(0);
        expect(getRenderedLabels(scenario.renderer)).toEqual(["Item 1", "Item 0"]);

        await scenario.cleanup();
    });

    it("replays offset-only initialScroll when data arrives after mount", async () => {
        const { ScrollHarness, getLastProps } = createScrollHarness();
        const { LegendList } = await loadLegendList("initial-scroll-integration-offset-async");
        const ref = React.createRef<LegendListRef>();

        const renderList = (data: Array<{ id: string }>) => (
            <LegendList
                data={data}
                estimatedItemSize={100}
                getFixedItemSize={() => 100}
                initialScrollOffset={250}
                keyExtractor={(item: { id: string }) => item.id}
                ref={ref}
                renderItem={({ item }: { item: { id: string } }) => <Text>{item.id}</Text>}
                renderScrollComponent={(props) => <ScrollHarness {...props} />}
            />
        );

        let renderer: any;
        await act(async () => {
            renderer = TestRenderer.create(renderList([]));
        });
        await flushAsync();

        await act(async () => {
            getLastProps()?.onLayout?.(layoutEvent as any);
        });
        await flushFrames(6);

        const items = Array.from({ length: 5 }, (_, index) => ({ id: `item-${index}` }));
        await act(async () => {
            renderer.update(renderList(items));
        });
        await flushFrames(12);

        await act(async () => {
            getLastProps()?.onLayout?.(layoutEvent as any);
        });
        await flushFrames(6);

        expect(Math.abs((ref.current?.getState().scroll ?? 0) - 250) <= 1).toBe(true);

        await cleanupRenderer(renderer);
    });

    it("settles Android initialScrollAtEnd without native scroll events and still renders the tail window", async () => {
        const data = createItems(10);
        const scenario = await renderInitialScrollScenario({
            data,
            importKey: "initial-scroll-render-at-end-android-silent",
            legendListProps: {
                initialScrollAtEnd: true,
            },
            platform: "android",
        });

        await scenario.fireLayout();

        expect(scenario.scrollCalls.length).toBeGreaterThan(0);
        expectScrollClose(scenario.ref, 800);
        expectRenderedWindow(scenario.renderer, {
            absent: ["Item 0", "Item 1"],
            present: ["Item 8", "Item 9"],
        });

        await scenario.cleanup();
    });

    it("settles Android initialScrollIndex without native scroll events and still renders the target window", async () => {
        const data = createItems(10);
        const scenario = await renderInitialScrollScenario({
            data,
            importKey: "initial-scroll-render-index-android-silent",
            legendListProps: {
                initialScrollIndex: 5,
            },
            platform: "android",
        });

        await scenario.fireLayout();

        expectScrollClose(scenario.ref, 500);
        expectRenderedWindow(scenario.renderer, {
            absent: ["Item 0", "Item 9"],
            present: ["Item 5", "Item 6"],
        });

        await scenario.cleanup();
    });

    it("settles Android initialScrollOffset to the observed target window without native scroll events", async () => {
        const data = createItems(10);
        const scenario = await renderInitialScrollScenario({
            data,
            importKey: "initial-scroll-render-offset-android-silent",
            legendListProps: {
                initialScrollOffset: 250,
            },
            platform: "android",
        });

        await scenario.fireLayout();

        expectScrollCallsContain(scenario.scrollCalls, 249);
        expectScrollCallsContain(scenario.scrollCalls, 250);
        expectScrollClose(scenario.ref, 250);
        expectRenderedWindow(scenario.renderer, {
            absent: ["Item 0", "Item 9"],
            present: ["Item 2", "Item 3"],
        });

        await scenario.cleanup();
    });

    it("renders the correct horizontal window for fixed-size initialScrollIndex", async () => {
        const data = createItems(10);
        const scenario = await renderInitialScrollScenario({
            data,
            importKey: "initial-scroll-render-index-horizontal-window",
            legendListProps: {
                horizontal: true,
                initialScrollIndex: 5,
            },
        });

        await scenario.fireLayout();

        expectScrollClose(scenario.ref, 500);
        expectRenderedWindow(scenario.renderer, {
            absent: ["Item 0", "Item 1"],
            present: ["Item 5", "Item 6", "Item 7"],
        });

        await scenario.cleanup();
    });

    it("renders the horizontal tail window for initialScrollAtEnd", async () => {
        const data = createItems(10);
        const scenario = await renderInitialScrollScenario({
            data,
            importKey: "initial-scroll-render-at-end-horizontal-window",
            legendListProps: {
                horizontal: true,
                initialScrollAtEnd: true,
            },
        });

        await scenario.fireLayout();

        expectScrollClose(scenario.ref, 680);
        expectRenderedWindow(scenario.renderer, {
            absent: ["Item 0", "Item 1"],
            present: ["Item 7", "Item 8", "Item 9"],
        });

        await scenario.cleanup();
    });
});
