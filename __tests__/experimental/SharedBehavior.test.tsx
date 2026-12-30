import * as React from "react";
import { Text } from "react-native";

import type { LegendListRef, ViewToken } from "@/types.base";
import { describe, expect, spyOn, test } from "bun:test";
import { createRecordingScrollHost, listImplementations, mountList } from "../helpers/sharedListHarness";
import { sourceFor } from "../helpers/sourceFor";
import { act } from "../helpers/testingLibrary";

// Public behavior that the original and the independent list must share. See docs/experimental-shared-tests.md.
const rows = (length: number, prefix = "row") => Array.from({ length }, (_, i) => `${prefix}${i}`);
const renderText = ({ item }: { item: string }) => <Text>{item}</Text>;
const fixed = () => 50;

describe.each(listImplementations)("$name list", ({ LegendList }) => {
    const list = (props: Partial<React.ComponentProps<typeof LegendList>> & { data: readonly unknown[] }) => (
        <LegendList
            drawDistance={0}
            estimatedItemSize={50}
            getFixedItemSize={fixed}
            keyExtractor={String}
            recycleItems
            renderItem={renderText as never}
            {...(props as object)}
        />
    );

    test("a jump beyond two native viewports requests light rendering even without measured speed", async () => {
        for (const offset of [800, 801]) {
            const ref = React.createRef<LegendListRef>();
            const changes: string[] = [];
            const mounted = await mountList(
                list({
                    data: rows(2000),
                    experimental_adaptiveRender: { onChange: (mode) => changes.push(mode) },
                    ref,
                }),
                { height: 400 },
            );
            try {
                await mounted.layout();
                await mounted.scroll(offset);
                expect(ref.current!.getState().scrollVelocity).toBe(0);
                expect(changes).toEqual(offset === 800 ? [] : ["light"]);
            } finally {
                await mounted.unmount();
            }
        }
    });

    test("velocity weights recent movement across irregular frames and resets on reversal", async () => {
        const ref = React.createRef<LegendListRef>();
        const mounted = await mountList(list({ data: rows(2000), ref }));
        let now = 1000;
        const clock = spyOn(Date, "now").mockImplementation(() => now);
        const timer = spyOn(performance, "now").mockImplementation(() => now);
        try {
            await mounted.layout();
            await mounted.scroll(100);
            expect(ref.current!.getState().scrollVelocity).toBe(0);
            // Speeds of 1, 4, 1, 0.5 and 1 px/ms. Only the most recent four segments count.
            for (const [elapsed, offset, expected] of [
                [16, 116, 1],
                [64, 372, 2.738],
                [16, 388, 2.068],
                [32, 404, 1.579],
                [16, 420, 1.5],
                [16, 388, -2],
            ]) {
                now += elapsed;
                await mounted.scroll(offset);
                expect(ref.current!.getState().scrollVelocity).toBeCloseTo(expected, 3);
            }
            now += 1001;
            expect(ref.current!.getState().scrollVelocity).toBe(0);
            await mounted.scroll(500);
            expect(ref.current!.getState().scrollVelocity).toBe(0);
            now += 16;
            await mounted.scroll(532);
            expect(ref.current!.getState().scrollVelocity).toBe(2);
        } finally {
            clock.mockRestore();
            timer.mockRestore();
            await mounted.unmount();
        }
    });

    test("a slowing iOS fling prepares the next swipe without a native adapter", async () => {
        const ref = React.createRef<LegendListRef>();
        const mounted = await mountList(list({ data: rows(2000), drawDistance: 250, ref }), { height: 800 });
        let now = 1000;
        const clock = spyOn(Date, "now").mockImplementation(() => now);
        const timer = spyOn(performance, "now").mockImplementation(() => now);
        try {
            await mounted.layout();
            // Wait for the normal post-paint draw distance before the reader starts moving.
            await act(async () => {
                await Bun.sleep(160);
            });
            const event = { nativeEvent: { contentOffset: { x: 0, y: 0 } } };
            await act(async () => mounted.host().props.onScrollBeginDrag(event));
            await mounted.scroll(100);
            await act(async () => mounted.host().props.onMomentumScrollBegin(event));
            for (const offset of [300, 500, 700, 750, 800, 850, 900]) {
                now += offset === 750 ? 160 : 16;
                await mounted.scroll(offset);
            }
            const state = ref.current!.getState();
            expect(state.start).toBe(18);
            const lead = (state.endBuffered + 1) * 50 - state.scroll - state.scrollLength;
            expect(lead).toBeGreaterThanOrEqual(600);
            expect(lead).toBeLessThanOrEqual(800);
        } finally {
            clock.mockRestore();
            timer.mockRestore();
            await mounted.unmount();
        }
    });

    test("lastItemKeys reports the tail on data and column changes, last key first", async () => {
        const ref = React.createRef<LegendListRef>();
        const mounted = await mountList(list({ data: rows(40), ref }));
        try {
            await mounted.layout();
            const tails: string[][] = [];
            const stop = ref.current!.getState().listen("lastItemKeys", (keys) => tails.push(keys));
            await mounted.scroll(50);
            expect(tails).toEqual([]);
            const data = [...rows(40), "new"];
            await mounted.update(list({ data, ref }));
            await mounted.update(list({ data: [...rows(40), "replacement"], ref }));
            await mounted.update(list({ data, numColumns: 3, ref }));
            await mounted.update(list({ data, numColumns: 2, ref }));
            await mounted.update(list({ data: ["first"], numColumns: 2, ref }));
            await mounted.update(list({ data: [], numColumns: 2, ref }));
            stop();
            await mounted.update(list({ data, numColumns: 2, ref }));
            expect(tails).toEqual([
                ["new"],
                ["replacement"],
                ["new", "row39", "row38"],
                ["new", "row39"],
                ["first"],
                [],
            ]);
        } finally {
            await mounted.unmount();
        }
    });

    test("lastItemKeys follows source batches even when the last key stays the same", async () => {
        const sourceRows = rows(40);
        const source = sourceFor(sourceRows);
        const ref = React.createRef<LegendListRef>();
        const mounted = await mountList(
            <LegendList
                dataSource={source}
                estimatedItemSize={50}
                getFixedItemSize={fixed}
                recycleItems
                ref={ref}
                renderItem={({ item }) => <Text>{item}</Text>}
            />,
        );
        try {
            await mounted.layout();
            const tails: string[][] = [];
            const stop = ref.current!.getState().listen("lastItemKeys", (keys) => tails.push(keys));
            await act(async () =>
                source.batch(() => {
                    sourceRows.push("a");
                    source.insert(sourceRows.length - 1);
                    sourceRows.push("b");
                    source.insert(sourceRows.length - 1);
                }),
            );
            await act(async () => {
                sourceRows.unshift("start");
                source.insert(0, 1);
            });
            await act(async () => {
                sourceRows[0] = "start";
                source.update(0, 1, "preserve");
            });
            await act(async () => {
                sourceRows.splice(source.getLength() - 1, 1);
                source.remove(source.getLength() - 1);
            });
            stop();
            expect(tails).toEqual([["b"], ["b"], ["a"]]);
        } finally {
            await mounted.unmount();
        }
    });

    test("a same-size edit gives renderItem the updated row type", async () => {
        const sourceRows = [{ id: "a", kind: "text" }];
        const source = sourceFor(sourceRows, (item) => item.id);
        const mounted = await mountList(
            <LegendList
                dataSource={source}
                estimatedItemSize={50}
                getFixedItemSize={fixed}
                getItemType={(item) => item.kind}
                recycleItems
                renderItem={({ item, type }) => <Text>{`${item?.kind}/${type}`}</Text>}
            />,
        );
        try {
            await mounted.layout();
            expect(mounted.texts()).toEqual(["text/text"]);
            await act(async () => {
                sourceRows[0] = { id: "a", kind: "photo" };
                source.update(0, 1, "preserve");
            });
            await mounted.flush();
            expect(mounted.texts()).toEqual(["photo/photo"]);
        } finally {
            await mounted.unmount();
        }
    });

    test("renders the rows in the viewport and not the far end of a long list", async () => {
        const mounted = await mountList(list({ data: rows(200) }));
        await mounted.layout();
        try {
            const texts = mounted.texts();
            expect(texts).toEqual(expect.arrayContaining(rows(8)));
            expect(texts).not.toContain("row199");
            expect(texts.length).toBeLessThan(60);
        } finally {
            await mounted.unmount();
        }
    });

    test("renders later rows after the user scrolls", async () => {
        const mounted = await mountList(list({ data: rows(200) }));
        await mounted.layout();
        try {
            await mounted.scroll(5000);
            expect(mounted.texts()).toEqual(expect.arrayContaining(["row100", "row107"]));
        } finally {
            await mounted.unmount();
        }
    });

    test("renders header, footer and empty components and swaps the empty component for rows", async () => {
        const chrome = {
            ListEmptyComponent: <Text>empty</Text>,
            ListFooterComponent: <Text>footer</Text>,
            ListHeaderComponent: () => <Text>header</Text>,
        };
        const mounted = await mountList(list({ data: [], ...chrome }));
        await mounted.layout();
        try {
            expect(mounted.texts()).toEqual(expect.arrayContaining(["header", "empty", "footer"]));
            await mounted.update(list({ data: rows(2), ...chrome }));
            await mounted.flush();
            const texts = mounted.texts();
            expect(texts).toEqual(expect.arrayContaining(["header", "row0", "row1", "footer"]));
            expect(texts).not.toContain("empty");
        } finally {
            await mounted.unmount();
        }
    });

    test("never mounts the empty component while opening with data", async () => {
        let mounts = 0;
        const Empty = () => {
            mounts++;
            return <Text>empty</Text>;
        };
        const mounted = await mountList(list({ data: rows(2), ListEmptyComponent: Empty }));
        await mounted.layout();
        try {
            expect(mounts).toBe(0);
            await mounted.update(list({ data: [], ListEmptyComponent: Empty }));
            await mounted.flush();
            expect(mounted.texts()).toEqual(["empty"]);
        } finally {
            await mounted.unmount();
        }
    });

    test.each([true, false])(
        "follows a data source between empty and populated (empty component: %s)",
        async (shown) => {
            const items: string[] = [];
            const dataSource = sourceFor(items);
            // The parent never renders again, so only the subscription can move the list between the two states.
            const mounted = await mountList(
                list({
                    data: undefined,
                    dataSource,
                    keyExtractor: undefined,
                    ListEmptyComponent: shown ? <Text>empty</Text> : undefined,
                    ListFooterComponent: <Text>footer</Text>,
                    ListHeaderComponent: <Text>header</Text>,
                } as never),
            );
            await mounted.layout();
            const empty = shown ? ["header", "empty", "footer"] : ["header", "footer"];
            const sorted = () => mounted.texts().sort();
            try {
                for (let round = 0; round < 2; round++) {
                    expect(sorted()).toEqual([...empty].sort());
                    await act(async () => {
                        items.push(...rows(2));
                        dataSource.insert(0, 2);
                    });
                    await mounted.flush();
                    expect(sorted()).toEqual(["footer", "header", "row0", "row1"]);
                    await act(async () => {
                        items.length = 0;
                        dataSource.remove(0, 2);
                    });
                    await mounted.flush();
                }
                expect(sorted()).toEqual([...empty].sort());
            } finally {
                await mounted.unmount();
            }
        },
    );

    test("renders separators between rows but not after the last row", async () => {
        const Separator = ({ leadingItem }: { leadingItem: string }) => <Text>{`after-${leadingItem}`}</Text>;
        const mounted = await mountList(list({ data: rows(3), ItemSeparatorComponent: Separator as never }));
        await mounted.layout();
        try {
            const separators = mounted.texts().filter((text) => text.startsWith("after-"));
            expect(separators.sort()).toEqual(["after-row0", "after-row1"]);
        } finally {
            await mounted.unmount();
        }
    });

    test("shows appended rows and replaced row contents", async () => {
        const mounted = await mountList(list({ data: rows(3) }));
        await mounted.layout();
        try {
            await mounted.update(list({ data: rows(5) }));
            await mounted.flush();
            expect(mounted.texts()).toEqual(expect.arrayContaining(["row3", "row4"]));
            await mounted.update(list({ data: rows(5, "next") }));
            await mounted.flush();
            expect(mounted.texts()).toEqual(expect.arrayContaining(rows(5, "next")));
            expect(mounted.texts()).not.toContain("row0");
        } finally {
            await mounted.unmount();
        }
    });

    test("rerenders rows when extraData changes", async () => {
        const render = (suffix: string) =>
            list({
                data: rows(2),
                extraData: suffix,
                renderItem: (({ item, extraData }: { item: string; extraData: string }) => (
                    <Text>{`${item}-${extraData}`}</Text>
                )) as never,
            });
        const mounted = await mountList(render("a"));
        await mounted.layout();
        try {
            expect(mounted.texts()).toEqual(expect.arrayContaining(["row0-a", "row1-a"]));
            await mounted.update(render("b"));
            await mounted.flush();
            expect(mounted.texts()).toEqual(expect.arrayContaining(["row0-b", "row1-b"]));
        } finally {
            await mounted.unmount();
        }
    });

    // Ported from __tests__/components/LegendList.keyExtractorCalls.test.tsx.
    test("extracts each row's key once on initial load", async () => {
        const calls = new Map<string, number>();
        const keyExtractor = (item: string) => {
            calls.set(item, (calls.get(item) ?? 0) + 1);
            return item;
        };
        const mounted = await mountList(
            list({
                data: rows(1000),
                drawDistance: 100,
                getFixedItemSize: ((item: string) => (Number(item.slice(3)) % 3 === 0 ? 40 : undefined)) as never,
                keyExtractor: keyExtractor as never,
            }),
            { rowHeight: 60 },
        );
        await mounted.layout();
        try {
            expect(calls.size).toBeGreaterThan(5);
            expect([...calls].filter(([, count]) => count > 1)).toEqual([]);
        } finally {
            await mounted.unmount();
        }
    });

    test("calls onEndReached once when the user scrolls near the end", async () => {
        const reached: number[] = [];
        const mounted = await mountList(
            list({
                data: rows(40),
                onEndReached: ({ distanceFromEnd }: { distanceFromEnd: number }) => reached.push(distanceFromEnd),
                onEndReachedThreshold: 0.5,
            }),
        );
        await mounted.layout();
        try {
            expect(reached).toEqual([]);
            await mounted.scroll(1500);
            await mounted.scroll(1550);
            expect(reached.length).toBe(1);
        } finally {
            await mounted.unmount();
        }
    });

    // Ported from __tests__/components/LegendList.edgeLoop.test.tsx.
    for (const edge of ["end", "start"] as const) {
        test(`does not loop ${edge} callbacks when they rerender with a new data array and no new rows`, async () => {
            let calls = 0;
            function App() {
                const [, setCount] = React.useState(0);
                const onReached = () => {
                    calls++;
                    if (calls <= 30) setCount((value) => value + 1);
                };
                return list({
                    data: ["0", "1"].slice(),
                    onEndReached: edge === "end" ? onReached : undefined,
                    onStartReached: edge === "start" ? onReached : undefined,
                });
            }
            const mounted = await mountList(<App />, { height: 800 });
            await mounted.layout();
            try {
                await mounted.flush(20);
                expect(calls).toBe(1);
            } finally {
                await mounted.unmount();
            }
        });
    }

    test("reports the initially visible rows to onViewableItemsChanged", async () => {
        const reports: string[][] = [];
        const mounted = await mountList(
            list({
                data: rows(50),
                onViewableItemsChanged: (({ viewableItems }: { viewableItems: ViewToken<string>[] }) =>
                    reports.push(viewableItems.map((token) => token.key))) as never,
                viewabilityConfig: { itemVisiblePercentThreshold: 50 },
            }),
        );
        await mounted.layout();
        try {
            await mounted.flush(10);
            expect(reports.at(-1)).toEqual(rows(8));
        } finally {
            await mounted.unmount();
        }
    });

    test("scrolls the host to a row's offset through ref.scrollToIndex", async () => {
        const ref = React.createRef<LegendListRef>();
        const host = createRecordingScrollHost();
        const mounted = await mountList(
            list({ data: rows(100), ref, renderScrollComponent: host.renderScrollComponent } as never),
        );
        await mounted.layout();
        try {
            await act(async () => {
                void ref.current!.scrollToIndex({ animated: false, index: 20 });
            });
            await mounted.flush(10);
            expect(host.writes.map((options) => options.y)).toContain(1000);
        } finally {
            await mounted.unmount();
        }
    });

    test("starts at initialScrollIndex", async () => {
        const host = createRecordingScrollHost();
        const mounted = await mountList(
            list({
                data: rows(100),
                initialScrollIndex: 30,
                renderScrollComponent: host.renderScrollComponent,
            } as never),
        );
        await mounted.layout();
        try {
            await mounted.flush(10);
            // Either list may land through the host's initial contentOffset or an imperative write.
            const offsets = [mounted.host().props.contentOffset?.y, ...host.writes.map((options) => options.y)];
            expect(offsets).toContain(1500);
            expect(mounted.texts()).toContain("row30");
        } finally {
            await mounted.unmount();
        }
    });

    test("lays rows out horizontally", async () => {
        const mounted = await mountList(list({ data: rows(100), horizontal: true }));
        await mounted.layout();
        try {
            const texts = mounted.texts();
            expect(texts).toEqual(expect.arrayContaining(rows(6)));
            expect(texts).not.toContain("row99");
            expect(mounted.host().props.horizontal).toBe(true);
            await mounted.scroll(2500, true);
            expect(mounted.texts()).toContain("row52");
        } finally {
            await mounted.unmount();
        }
    });

    test("forwards scroll events to onScroll", async () => {
        const offsets: number[] = [];
        const mounted = await mountList(
            list({
                data: rows(100),
                onScroll: ((event: { nativeEvent: { contentOffset: { y: number } } }) =>
                    offsets.push(event.nativeEvent.contentOffset.y)) as never,
            }),
        );
        await mounted.layout();
        try {
            await mounted.scroll(120);
            expect(offsets).toContain(120);
        } finally {
            await mounted.unmount();
        }
    });
});
