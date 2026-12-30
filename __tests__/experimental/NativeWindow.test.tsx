import * as React from "react";
import { Platform, Text } from "react-native";

import { useViewability as independentViewability } from "@/experimental/react-native";
import { useViewability as originalViewability } from "@/react-native";
import type { LegendListRef, SynchronousScrollControllerProps } from "@/types.react-native";
import { describe, expect, mock, test } from "bun:test";
import { listImplementations } from "../helpers/sharedListHarness";
import { act } from "../helpers/testingLibrary";
import TestRenderer, { type ReactTestInstance, type ReactTestRenderer } from "../helpers/testRenderer";

// Native render windows and scroll delivery, driven through the same synchronous adapter on both lists.
// The reference is the original list's SynchronousScroll at 8f7df3713.
type Window = Parameters<NonNullable<SynchronousScrollControllerProps["onWindow"]>>[0];

const HEIGHT = 400;
const ROW = 50;
const rows = (length: number) => Array.from({ length }, (_, i) => `row${i}`);
const hooks = { independent: independentViewability, original: originalViewability };

function window(currentOffset: number, offset = currentOffset, before = 100, after = 300): Window {
    return { after, before, content: 200 * ROW, currentOffset, offset, speed: 2, viewport: HEIGHT };
}

describe.each(listImplementations)("$name list", ({ LegendList, name }) => {
    const useViewability = hooks[name];

    async function mount(
        platform: "ios" | "android" | "macos",
        props: Record<string, unknown> = {},
        adapter?: { getController: () => React.ComponentType<SynchronousScrollControllerProps> | undefined },
    ) {
        const previous = Platform.OS;
        Platform.OS = platform;
        let controller: SynchronousScrollControllerProps | undefined;
        function Controller(next: SynchronousScrollControllerProps) {
            React.useLayoutEffect(() => {
                controller = next;
            });
            return null;
        }
        const synchronous = adapter ?? { getController: () => Controller };
        let size = ROW;
        const ref = React.createRef<LegendListRef>();
        const element = (next: Record<string, unknown>) => (
            <LegendList
                data={rows(200)}
                drawDistance={250}
                estimatedItemSize={ROW}
                keyExtractor={String}
                recycleItems
                ref={ref}
                renderItem={({ item }) => <Text>{item}</Text>}
                synchronous={synchronous}
                {...(next as object)}
            />
        );
        let current = props;
        let renderer!: ReactTestRenderer;
        const consoleError = console.error;
        console.error = (...args: unknown[]) => {
            if (typeof args[0] === "string" && args[0].startsWith("react-test-renderer is deprecated")) return;
            consoleError(...args);
        };
        try {
            await act(async () => {
                renderer = TestRenderer.create(element(props), {
                    createNodeMock: () => ({
                        measure: (callback: (...values: number[]) => void) => callback(0, 0, 320, size),
                    }),
                });
            });
        } finally {
            console.error = consoleError;
        }
        const flush = (frames = 4) =>
            act(async () => {
                for (let i = 0; i < frames; i++) await new Promise((resolve) => setTimeout(resolve, 0));
            });
        // The scroll host keeps its drag callbacks when JS scroll delivery is detached.
        const host = (): ReactTestInstance => {
            const hosts = renderer.root.findAll(
                (node) =>
                    typeof node.type === "string" &&
                    typeof node.props.onLayout === "function" &&
                    typeof node.props.onScrollEndDrag === "function",
            );
            return hosts[hosts.length - 1];
        };
        const layout = async (height = HEIGHT) => {
            await act(async () =>
                host().props.onLayout({ nativeEvent: { layout: { height, width: 320, x: 0, y: 0 } } }),
            );
            await flush();
        };
        const scroll = async (offset: number, content = 200 * ROW) => {
            await act(async () =>
                host().props.onScroll({
                    nativeEvent: {
                        contentInset: { bottom: 0, left: 0, right: 0, top: 0 },
                        contentOffset: { x: 0, y: offset },
                        contentSize: { height: content, width: 320 },
                        layoutMeasurement: { height: HEIGHT, width: 320 },
                    },
                }),
            );
            await flush();
        };
        const mounted = () =>
            renderer.root
                .findAll(
                    (node) => typeof node.type === "string" && /^legend-list-sync-row:\d+/.test(node.props.nativeID),
                )
                .map((node) => Number(node.props.nativeID.split(":")[1]))
                .sort((a, b) => a - b);
        const texts = () =>
            renderer.root
                .findAllByType(Text as never)
                .map((node) => node.props.children)
                .filter((value) => typeof value === "string");
        await layout();
        return {
            get controller() {
                return controller;
            },
            flush,
            host,
            layout,
            // Late native layout reports the new size for every row it measures.
            async measureRows(next: number, indices: number[]) {
                size = next;
                const row = (n: ReactTestInstance) =>
                    indices.some((i) => n.props.nativeID === `legend-list-sync-row:${i}`);
                await act(async () => {
                    // The mocked View drops refs. Attach a measurable native view to each row.
                    const view = {
                        measure: (callback: (...values: number[]) => void) => callback(0, 0, 320, next),
                    };
                    for (const node of renderer.root.findAll(
                        (n) => typeof n.type !== "string" && typeof n.props.ref === "function" && row(n),
                    ))
                        node.props.ref(view);
                    for (const node of renderer.root.findAll(
                        (n) => typeof n.type === "string" && typeof n.props.onLayout === "function" && row(n),
                    ))
                        node.props.onLayout({ nativeEvent: { layout: { height: next, width: 320, x: 0, y: 0 } } });
                });
                await flush();
            },
            mounted,
            get props() {
                return current;
            },
            ref,
            renderer,
            scroll,
            texts,
            async unmount() {
                await act(async () => renderer.unmount());
                Platform.OS = previous;
            },
            async update(next: Record<string, unknown>) {
                current = next;
                await act(async () => renderer.update(element(next)));
                await flush();
            },
        };
    }

    test.if(name === "independent")("iOS confirms a measured opening before silencing scroll events", async () => {
        const onLoad = mock(() => {});
        const list = await mount("ios", { estimatedItemSize: 40, initialScrollIndex: 199, onLoad });
        try {
            await list.measureRows(ROW, list.mounted());
            const content = list.ref.current!.getState().contentLength;
            const end = content - HEIGHT;
            expect(end).toBeGreaterThan(200 * 40 - HEIGHT);
            expect(onLoad).not.toHaveBeenCalled();
            expect(list.ref.current!.getState().scroll).toBe(end);
            expect(list.controller!.suppressScrollEvents).toBe(false);
            await list.scroll(end, content);
            expect(onLoad).toHaveBeenCalledTimes(1);
            expect(list.mounted()).toContain(199);
            expect(list.controller!.suppressScrollEvents).toBe(true);
            expect(list.host().props.onScroll).toBeUndefined();
        } finally {
            await list.unmount();
        }
    });

    test("iOS renders the live viewport when a second swipe overtakes a preparation and a queued window", async () => {
        const onScroll = mock(() => {});
        const list = await mount("ios", { onScroll });
        try {
            const c = list.controller!;
            await list.scroll(1000);
            const before = onScroll.mock.calls.length;
            await act(async () => c.onPrepareScroll(2000, 1000));
            const read = mock(() => 4000);
            if (c.readOffsetRef) c.readOffsetRef.current = read;
            await act(async () => c.onPrepareScroll(null));
            for (let i = 80; i < 88; i++) expect(list.mounted()).toContain(i);
            expect(read).toHaveBeenCalledWith(c.generation, HEIGHT);

            read.mockImplementation(() => 6000);
            await act(async () => c.onWindow!(window(1100, 1600)));
            for (let i = 120; i < 128; i++) expect(list.mounted()).toContain(i);
            expect(list.ref.current!.getState().scroll).toBe(1000);
            expect(onScroll.mock.calls.length).toBe(before);
        } finally {
            await list.unmount();
        }
    });

    test("a late iOS measurement renders the viewport UIKit has reached", async () => {
        const list = await mount("ios", { onScroll: () => {} });
        try {
            const c = list.controller!;
            await act(async () => c.onWindow!(window(3000)));
            const before = list.mounted();
            expect(before).toContain(60);
            if (c.readOffsetRef) c.readOffsetRef.current = () => 6000;
            await list.measureRows(51, before);
            const state = list.ref.current!.getState();
            const mounted = list.mounted();
            // Unmounted rows can have estimated positions without a measured size.
            expect(mounted).toContain(120);
            for (let i = 110; i < 135; i++) {
                if (state.positionAtIndex(i) < 6000 + HEIGHT && state.positionAtIndex(i + 1) > 6000)
                    expect(mounted).toContain(i);
            }
            expect(state.scroll).toBe(0);
        } finally {
            await list.unmount();
        }
    });

    test.if(name === "independent")(
        "a late native window cannot remove the visible rows after a resize during an Android fling",
        async () => {
            const list = await mount("android", { onScroll: mock(() => {}) });
            try {
                const fire = async (event: string, y: number, height = 10_000) =>
                    act(async () =>
                        list.host().props[event]({
                            nativeEvent: {
                                contentOffset: { x: 0, y },
                                contentSize: { height, width: 320 },
                                layoutMeasurement: { height: HEIGHT, width: 320 },
                            },
                        }),
                    );
                const resize = (height: number) =>
                    act(async () => list.ref.current!.setItemSize("row58", { height, width: 320 }));
                await fire("onScrollBeginDrag", 3000);
                await fire("onScroll", 3000);
                await fire("onScrollEndDrag", 3000);
                await fire("onMomentumScrollBegin", 3000);
                await fire("onScroll", 2990);
                await resize(50);
                await resize(1050);
                const state = () => list.ref.current!.getState();
                expect(state().scroll).toBe(3990);
                const windowRange = () => [state().startBuffered, state().endBuffered];
                const kept = windowRange();
                expect(list.mounted()).toContain(65);
                await act(async () => list.controller!.onWindow!(window(2970)));
                expect(windowRange()).toEqual(kept);
                await fire("onScroll", 2970);
                expect(state().scroll).toBe(3990);
                await act(async () => list.controller!.onWindow!({ ...window(2970), content: 11_000 }));
                await fire("onScroll", 2970, 11_000);
                expect(state().scroll).toBe(2970);
            } finally {
                await list.unmount();
            }
        },
    );

    // The original list reads the live offset on another path.
    test.if(name === "independent")(
        "iOS without scroll events still renders the live viewport after an instant scroll",
        async () => {
            const list = await mount("ios");
            try {
                const c = list.controller!;
                await act(async () => void list.ref.current!.scrollToOffset({ animated: false, offset: 3000 }));
                // The reader takes over. No scroll event ever confirms the write.
                await act(async () =>
                    list.host().props.onScrollBeginDrag?.({ nativeEvent: { contentOffset: { x: 0, y: 3000 } } }),
                );
                await act(async () => c.onWindow!(window(3000)));
                const before = list.mounted();
                expect(before).toContain(60);
                if (c.readOffsetRef) c.readOffsetRef.current = () => 6000;
                await list.measureRows(51, before);
                expect(list.mounted()).toContain(120);
            } finally {
                await list.unmount();
            }
        },
    );

    test("Android releases temporary jump rows before repeating the same feed walk", async () => {
        const list = await mount("android");
        try {
            const c = list.controller!;
            const walk = async () => {
                let peak = 0;
                for (const y of [1000, 2000, 3000, 4000]) {
                    await act(async () => c.onWindow!(window(y, y, 250, 250)));
                    const mounted = list.mounted();
                    expect(mounted).toContain(y / ROW);
                    expect(mounted).toContain((y + HEIGHT) / ROW - 1);
                    peak = Math.max(peak, mounted.length);
                }
                return peak;
            };
            const peak = await walk();
            if (c.prepareCommands) {
                await act(async () => c.onPrepareScroll(0, 4000));
                // Both visible screens fit in the ordinary pool without a second draw buffer.
                const prepared = list.mounted();
                for (let i = 0; i < HEIGHT / ROW; i++) {
                    expect(prepared).toContain(i);
                    expect(prepared).toContain(80 + i);
                }
                expect(prepared.length).toBeLessThanOrEqual(peak);
                await act(async () => c.onPrepareScroll(null, 0));
            } else {
                await act(async () => c.onWindow!(window(0, 0, 250, 250)));
            }
            expect(list.mounted()).toContain(0);
            expect(list.mounted().length).toBeLessThanOrEqual(peak);
            expect(await walk()).toBeLessThanOrEqual(peak);
        } finally {
            await list.unmount();
        }
    });

    describe.each(["ios", "android"] as const)("on %s", (platform) => {
        test("requests native windows and detaches JS scroll delivery when nothing observes scrolling", async () => {
            const list = await mount(platform);
            try {
                const c = list.controller!;
                expect(c.windowDistance).toBe(250);
                expect(c.estimatedSize).toBe(ROW);
                expect(!!c.prepareCommands).toBe(name === "independent" && platform === "android");
                expect(c.generation).toBeNumber();
                expect(c.onWindow).toBeFunction();
                expect(c.suppressScrollEvents).toBe(true);
                expect(list.host().props.onScroll).toBeUndefined();
            } finally {
                await list.unmount();
            }
        });

        test("restores scroll samples for each observer and keeps requesting windows", async () => {
            const list = await mount(platform);
            try {
                for (const observer of [
                    { onScroll: () => {} },
                    { onEndReached: () => {} },
                    { onStartReached: () => {} },
                    { onViewableItemsChanged: () => {} },
                    { onFirstVisibleItemChanged: () => {} },
                    { onMetricsChange: () => {} },
                    { onUserScroll: () => {} },
                    { maintainScrollAtEnd: true },
                    { onStickyHeaderChange: () => {} },
                    { snapToIndices: [0, 10] },
                    { automaticallyAdjustKeyboardInsets: true },
                ]) {
                    await list.update(observer);
                    expect(list.controller!.windowDistance).toBe(250);
                    expect(list.controller!.onWindow).toBeFunction();
                    expect(list.controller!.suppressScrollEvents).toBe(false);
                    expect(list.host().props.onScroll).toBeFunction();
                }
                await list.update({});
                expect(list.controller!.suppressScrollEvents).toBe(true);
                expect(list.host().props.onScroll).toBeUndefined();
            } finally {
                await list.unmount();
            }
        });

        test("restores scroll samples while a row observer is mounted", async () => {
            const tokens = mock(() => {});
            function Observed({ item, observe }: { item: string; observe: boolean }) {
                return observe ? <Watching item={item} /> : <Text>{item}</Text>;
            }
            function Watching({ item }: { item: string }) {
                useViewability(tokens);
                return <Text>{item}</Text>;
            }
            const renderItem =
                (observe: boolean) =>
                ({ item }: { item: string }) => <Observed item={item} observe={observe && item === "row1"} />;
            const list = await mount(platform, { extraData: false, renderItem: renderItem(false) });
            try {
                expect(list.controller!.suppressScrollEvents).toBe(true);
                await list.update({ extraData: true, renderItem: renderItem(true) });
                expect(list.controller!.windowDistance).toBe(250);
                expect(list.controller!.suppressScrollEvents).toBe(false);
                expect(list.host().props.onScroll).toBeFunction();
                await list.update({ extraData: false, renderItem: renderItem(false) });
                expect(list.controller!.suppressScrollEvents).toBe(true);
                expect(list.host().props.onScroll).toBeUndefined();
            } finally {
                await list.unmount();
            }
        });

        test("restores scroll samples during an imperative jump and ignores windows until it lands", async () => {
            const list = await mount(platform);
            try {
                const c = list.controller!;
                expect(c.suppressScrollEvents).toBe(true);
                await act(async () => {
                    void list.ref.current!.scrollToOffset({ animated: true, offset: 3000 });
                });
                expect(list.controller!.suppressScrollEvents).toBe(false);
                expect(list.host().props.onScroll).toBeFunction();
                // A window sampled before the jump must not replace its destination.
                await act(async () => list.controller!.onWindow!(window(8000)));
                expect(list.mounted()).not.toContain(160);
                await list.scroll(3000);
                await list.flush(40);
                expect(list.controller!.suppressScrollEvents).toBe(true);
                expect(list.host().props.onScroll).toBeUndefined();
            } finally {
                await list.unmount();
            }
        });

        test("prepares rows from a native window without reporting the proposed offset as motion", async () => {
            const onScroll = mock(() => {});
            const onViewableItemsChanged = mock(() => {});
            const onFirstVisibleItemChanged = mock(() => {});
            const list = await mount(platform, { onFirstVisibleItemChanged, onScroll, onViewableItemsChanged });
            try {
                await list.scroll(2950);
                await list.flush(10);
                const counts = () => [
                    onScroll.mock.calls.length,
                    onViewableItemsChanged.mock.calls.length,
                    onFirstVisibleItemChanged.mock.calls.length,
                ];
                const before = counts();
                expect(list.mounted()).not.toContain(80);
                // Read the rows before a timer runs. A later pass of the original list can drop the window.
                act(() => list.controller!.onWindow!(window(2950, 3500, 0)));
                const prepared = list.mounted();
                await list.flush(10);
                // The proposed viewport and its buffers.
                for (const mounted of name === "independent" ? [prepared, list.mounted()] : [prepared]) {
                    for (const index of [75, 80, 83]) expect(mounted).toContain(index);
                    expect(mounted).not.toContain(0);
                }
                expect(counts()).toEqual(before);
                expect(list.ref.current!.getState().scroll).toBe(2950);
            } finally {
                await list.unmount();
            }
        });

        test("prepares windows while scroll delivery is detached and retains the confirmed viewport", async () => {
            const list = await mount(platform);
            try {
                await act(async () => list.controller!.onWindow!(window(5000, 5600)));
                await list.flush();
                const prepared = list.mounted();
                for (const index of [110, 119, 125]) expect(prepared).toContain(index);
                expect(prepared).not.toContain(10);
                // The retained sample spans the actual viewport even when the step exceeds the leading buffer.
                await list.measureRows(ROW + 10, prepared);
                expect(list.ref.current!.getState().sizeAtIndex(115)).toBe(ROW + 10);
                const retained = list.mounted();
                expect(retained).toContain(100);
                expect(retained).not.toContain(10);
            } finally {
                await list.unmount();
            }
        });

        const edits = ["prepend", "resize"].map((edit) => ({ edit, report: false }));
        if (platform === "ios" && name === "independent")
            edits.push(...edits.map(({ edit }) => ({ edit, report: true })));
        test.each(edits)(
            "$edit between window requests shifts the live finger position by the size change (onScroll $report)",
            async ({ edit, report }) => {
                const list = await mount(platform, { maintainVisibleContentPosition: true, onScroll: () => {} });
                // Fabric moves the scroll view by the change in its first visible child's origin.
                function origin() {
                    const host = list.host();
                    if (!host.props.maintainVisibleContentPosition) return 0;
                    const marker = host.findAll((n) => {
                        const s = n.props.style;
                        return (
                            typeof n.type === "string" && s?.position === "absolute" && s.width === 0 && s.height === 0
                        );
                    })[0]?.props.style;
                    return (marker?.top ?? 0) + (marker?.transform?.[0]?.translateY ?? 0);
                }
                try {
                    await list.measureRows(ROW, list.mounted());
                    await list.scroll(1000);
                    await list.measureRows(ROW, list.mounted());
                    const options = { maintainVisibleContentPosition: true, onScroll: report ? () => {} : undefined };
                    await list.update(options);
                    expect(list.controller!.suppressScrollEvents).toBe(!report);
                    await act(async () =>
                        list.host().props.onScrollBeginDrag({ nativeEvent: { contentOffset: { y: 1000 } } }),
                    );
                    await act(async () => list.controller!.onWindow!(window(1000, 1000, 200)));
                    await list.flush();
                    const before = origin();
                    // Native travels another 100 points within the buffer, before another report reaches JS.
                    const live = 1100;
                    if (edit === "prepend") {
                        await list.update({
                            data: ["new0", "new1", ...rows(200)],
                            ...options,
                        });
                    } else {
                        await list.measureRows(ROW + 25, [18]);
                        expect(list.ref.current!.getState().sizeAtIndex(18)).toBe(ROW + 25);
                    }
                    const corrected = live + (origin() - before);
                    expect(corrected).toBe(live + (edit === "prepend" ? 2 * ROW : 25));
                    await act(async () =>
                        list.host().props.onScrollEndDrag({ nativeEvent: { contentOffset: { y: corrected } } }),
                    );
                    await list.flush();
                    expect(list.ref.current!.getState().scroll).toBe(corrected);
                } finally {
                    await list.unmount();
                }
            },
        );

        test("accepts a new controller window after clearing the layout cache", async () => {
            const list = await mount(platform);
            try {
                await act(async () => list.ref.current!.clearCaches());
                await list.flush();
                await act(async () => list.controller!.onWindow!(window(5000)));
                await list.flush();
                expect(list.mounted()).toContain(100);
            } finally {
                await list.unmount();
            }
        });

        test("ignores windows from a replaced data generation", async () => {
            const list = await mount(platform);
            try {
                const stale = list.controller!;
                await list.update({ dataVersion: 1 });
                expect(list.controller!.generation).not.toBe(stale.generation);
                await act(async () => stale.onWindow!(window(5000)));
                await list.flush();
                expect(list.mounted()).not.toContain(100);
                await act(async () => list.controller!.onWindow!(window(5000)));
                await list.flush();
                expect(list.mounted()).toContain(100);
            } finally {
                await list.unmount();
            }
        });

        test("keeps a prepared window through late row measurements", async () => {
            const list = await mount(platform);
            try {
                await act(async () => list.controller!.onWindow!(window(5000)));
                await list.flush();
                const prepared = list.mounted();
                expect(prepared).toContain(100);
                await list.measureRows(60, prepared);
                expect(list.ref.current!.getState().sizeAtIndex(100)).toBe(60);
                const measured = list.mounted();
                expect(measured).not.toContain(0);
                expect(Math.max(...measured)).toBeGreaterThan(100);
            } finally {
                await list.unmount();
            }
        });

        test("a late window from the previous height cannot move a quiet list", async () => {
            const list = await mount(platform);
            try {
                await list.layout(HEIGHT + 200);
                const before = list.ref.current!.getState();
                await act(async () => list.controller!.onWindow!(window(5000)));
                await list.flush();
                const after = list.ref.current!.getState();
                expect(after.scroll).toBe(before.scroll);
                expect(after.distanceFromEnd).toBe(before.distanceFromEnd);
            } finally {
                await list.unmount();
            }
        });

        test("an ignored window does not change the observed position during preparation", async () => {
            const list = await mount(platform);
            try {
                await act(async () => list.controller!.onPrepareScroll(4000, 0));
                await list.flush();
                const distance = list.ref.current!.getState().distanceFromEnd;
                await act(async () => list.controller!.onWindow!(window(5000)));
                await list.flush();
                expect(list.ref.current!.getState().distanceFromEnd).toBe(distance);
            } finally {
                await list.unmount();
            }
        });

        test("discards a window sample once the viewport resizes", async () => {
            // An observed position keeps the fallback the same on both lists.
            const list = await mount(platform, { onScroll: () => {} });
            try {
                act(() => list.controller!.onWindow!(window(5000)));
                expect(list.mounted()).toContain(100);
                await list.layout(HEIGHT + 200);
                await list.measureRows(ROW, list.mounted());
                // Without a valid sample the window returns to the last observed position.
                expect(list.mounted()).toContain(0);
                act(() => list.controller!.onWindow!({ ...window(5000), viewport: HEIGHT + 200 }));
                expect(list.mounted()).toContain(110);
                if (name === "independent") {
                    await list.flush();
                    expect(list.mounted()).toContain(110);
                }
            } finally {
                await list.unmount();
            }
        });

        test("records the landing of a native jump as the confirmed position", async () => {
            const list = await mount(platform);
            try {
                await act(async () => list.controller!.onPrepareScroll(4000, 0));
                await list.flush();
                expect(list.mounted()).toContain(80);
                await act(async () => list.controller!.onPrepareScroll(null, 4000));
                await list.flush(40);
                const landed = list.mounted();
                expect(landed).toContain(80);
                expect(landed).not.toContain(0);
            } finally {
                await list.unmount();
            }
        });

        test("falls back to JS scroll delivery without windows when the adapter has no controller", async () => {
            const unavailable = { getController: () => undefined, getScrollViewNativeID: () => "unavailable" };
            const list = await mount(platform, { nativeID: "chat-view" }, unavailable);
            try {
                expect(list.controller).toBeUndefined();
                expect(list.host().props.nativeID).toBe("chat-view");
                expect(list.host().props.onScroll).toBeFunction();
                await list.scroll(5000);
                expect(list.mounted()).toEqual([]);
                expect(list.texts()).toContain("row100");
            } finally {
                await list.unmount();
            }
        });

        test("keeps JS scroll delivery without windows at zero draw distance", async () => {
            const list = await mount(platform, { drawDistance: 0 });
            try {
                expect(list.controller!.windowDistance ?? 0).toBe(0);
                expect(list.controller!.suppressScrollEvents ?? false).toBe(false);
                expect(list.host().props.onScroll).toBeFunction();
            } finally {
                await list.unmount();
            }
        });
    });

    test("macOS coast refill keeps the observed rows when the release offset is stale", async () => {
        const list = await mount("macos");
        try {
            await list.scroll(3000);
            const controller = list.controller!;
            const release = { ...window(1000), epoch: controller.generation };
            await act(async () => controller.onWindow!(release));
            expect(list.mounted()).toContain(60);
            expect(list.mounted()).not.toContain(20);
        } finally {
            await list.unmount();
        }
    });

    test("keeps macOS on JS scroll delivery without native windows", async () => {
        const list = await mount("macos");
        try {
            expect(list.controller!.windowDistance ?? 0).toBe(0);
            expect(list.controller!.suppressScrollEvents ?? false).toBe(false);
            expect(list.host().props.onScroll).toBeFunction();
        } finally {
            await list.unmount();
        }
    });
});
