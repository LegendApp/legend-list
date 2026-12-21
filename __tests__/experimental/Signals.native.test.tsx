import * as React from "react";
import { ScrollView, View } from "react-native";

import {
    LegendList,
    useIsLastItem,
    useRecyclingEffect,
    useViewability,
    useViewabilityAmount,
} from "@/experimental/react-native";
import type { Handle } from "@/experimental/useViewport";
import { expect, spyOn, test } from "bun:test";
import { act } from "../helpers/testingLibrary";
import TestRenderer, { type ReactTestRenderer } from "../helpers/testRenderer";
import { installFakeClock } from "../helpers/webScrollHarness";

function mount(element: React.ReactElement) {
    let tree!: ReactTestRenderer;
    act(() => {
        tree = TestRenderer.create(element);
    });
    const host = () => tree.root.findByType(ScrollView).props;
    act(() => host().onLayout({ nativeEvent: { layout: { height: 200, width: 320 } } }));
    const scroll = (y: number) =>
        act(() =>
            host().onScroll({
                nativeEvent: {
                    contentOffset: { x: 0, y },
                    contentSize: { height: 10000, width: 320 },
                    layoutMeasurement: { height: 200, width: 320 },
                },
            }),
        );
    return { host, scroll, tree };
}

const rows = (length: number) => Array.from({ length }, (_, i) => i);

test("reports one empty amount when a mounted row leaves the viewport", () => {
    const amounts: string[] = [];
    const views: boolean[] = [];
    function Row({ item }: { item: number }) {
        useViewabilityAmount((t) => {
            if (item === 0) amounts.push(`${t.isViewable}/${t.sizeVisible}/${t.percentVisible}/${t.percentOfScroller}`);
        });
        useViewability((t) => {
            if (item === 0) views.push(t.isViewable);
        });
        return null;
    }
    const ref = React.createRef<Handle>();
    const { scroll, tree } = mount(
        <LegendList
            data={rows(100)}
            drawDistance={250}
            estimatedItemSize={50}
            getFixedItemSize={() => 50}
            keyExtractor={String}
            ref={ref}
            renderItem={({ item }) => <Row item={item} />}
        />,
    );
    try {
        scroll(25);
        scroll(60);
        scroll(70);
        expect(ref.current!.getState().startBuffered).toBe(0);
        expect(amounts).toEqual(["true/50/100/25", "true/25/50/12.5", "false/-1/0/0"]);
        expect(views).toEqual([true, false]);
        scroll(30);
        expect(amounts.at(-1)).toBe("true/20/40/10");
        expect(views).toEqual([true, false, true]);
    } finally {
        act(() => tree.unmount());
    }
});

test("keeps the last amount while a row waits for its minimum view time", () => {
    const clock = installFakeClock();
    let time = 1000;
    const now = spyOn(performance, "now").mockImplementation(() => time);
    const amounts: string[] = [];
    function Row({ item }: { item: number }) {
        useViewabilityAmount((t) => {
            if (item === 4) amounts.push(`${t.isViewable}/${t.sizeVisible}`);
        });
        return null;
    }
    const { scroll, tree } = mount(
        <LegendList
            data={rows(100)}
            drawDistance={250}
            estimatedItemSize={50}
            getFixedItemSize={() => 50}
            keyExtractor={String}
            renderItem={({ item }) => <Row item={item} />}
            viewabilityConfig={{ itemVisiblePercentThreshold: 50, minimumViewTime: 100 }}
        />,
    );
    try {
        scroll(10);
        expect(amounts).toEqual(["false/0", "false/10"]);
        scroll(40);
        expect(amounts).toEqual(["false/0", "false/10"]);
        time += 100;
        act(() => clock.advance(100));
        expect(amounts).toEqual(["false/0", "false/10", "true/40"]);
    } finally {
        act(() => tree.unmount());
        clock.restore();
        now.mockRestore();
    }
});

test("recycling effects follow React dependencies and always restart on a new row key", () => {
    const events: string[] = [];
    const assignments: string[] = [];
    let renders = 0;
    let effects = 0;
    function Row({ revision }: { revision: number }) {
        renders++;
        useRecyclingEffect(() => {
            effects++;
        });
        useRecyclingEffect(({ item, prevItem, prevIndex }) => {
            assignments.push(`${prevItem}@${prevIndex} -> ${item}`);
        }, []);
        useRecyclingEffect(
            ({ item, prevItem }) => {
                events.push(`${prevItem} -> ${item}:${revision}`);
                return () => {
                    events.push(`clean ${item}:${revision}`);
                };
            },
            [revision],
        );
        return null;
    }
    const list = (item: string, revision: number) => (
        <LegendList
            data={[item]}
            getFixedItemSize={() => 50}
            keyExtractor={(value) => value[0]}
            recycleItems
            renderItem={() => <Row revision={revision} />}
        />
    );
    const { tree } = mount(list("A", 0));
    try {
        expect(events).toEqual(["undefined -> A:0"]);
        act(() => tree.update(list("A2", 0)));
        expect(events).toEqual(["undefined -> A:0"]);
        act(() => tree.update(list("A3", 1)));
        expect(events).toEqual(["undefined -> A:0", "clean A:0", "undefined -> A3:1"]);
        act(() => tree.update(list("A4", 1)));
        act(() => tree.update(list("B", 1)));
        expect(assignments).toEqual(["undefined@undefined -> A", "A4@0 -> B"]);
        expect(events.slice(3)).toEqual(["clean A3:1", "A4 -> B:1"]);
        expect(effects).toBe(renders);
    } finally {
        act(() => tree.unmount());
    }
    expect(events.slice(5)).toEqual(["clean B:1"]);
});

test("does not deliver the previous item's viewability to a recycled row", () => {
    const delivered: string[] = [];
    function Row({ item }: { item: number }) {
        useViewabilityAmount((t) => delivered.push(`${item}:${t.key}:${t.sizeVisible}`));
        useViewability((t) => delivered.push(`${item}:${t.key}:${t.isViewable}`));
        return null;
    }
    const ref = React.createRef<Handle>();
    const { scroll, tree } = mount(
        <LegendList
            data={rows(100)}
            drawDistance={0}
            estimatedItemSize={50}
            getFixedItemSize={() => 50}
            keyExtractor={String}
            recycleItems
            ref={ref}
            renderItem={({ item }) => <Row item={item} />}
        />,
    );
    try {
        for (let y = 10; y <= 500; y += 10) scroll(y);
        expect(ref.current!.getState().start).toBe(10);
        expect(delivered.some((entry) => entry.startsWith("0:0:"))).toBe(true);
        expect(delivered.some((entry) => entry.startsWith("14:14:"))).toBe(true);
        const stale = delivered.filter((entry) => {
            const [item, key] = entry.split(":");
            return item !== key;
        });
        expect(stale).toEqual([]);
    } finally {
        act(() => tree.unmount());
    }
});

function countNative(extra: Record<string, unknown>) {
    const counts = { hooks: 0, list: 0 };
    const Probe = () => {
        useIsLastItem();
        counts.hooks++;
        return null;
    };
    const Header = () => {
        counts.list++;
        return null;
    };
    const ref = React.createRef<Handle>();
    const { scroll, tree } = mount(
        <LegendList
            data={rows(300)}
            drawDistance={100}
            estimatedItemSize={50}
            getFixedItemSize={() => 50}
            keyExtractor={String}
            ListHeaderComponent={Header}
            recycleItems
            ref={ref}
            renderItem={() => <Probe />}
            {...extra}
        />,
    );
    const Separator = extra.ItemSeparatorComponent;
    const measured = () =>
        Separator
            ? tree.root
                  .findAll((node) => node.type === View && node.props.children?.type === Separator)
                  .filter((node) => node.props.onLayout)
                  .map((node) => node.props.children.props.leadingItem)
            : [];
    try {
        const initial = measured();
        const before = { ...counts };
        for (let y = 5; y <= 1500; y += 5) scroll(y);
        return {
            hooks: counts.hooks - before.hooks,
            initial,
            list: counts.list - before.list,
            start: ref.current!.getState().startBuffered,
        };
    } finally {
        act(() => tree.unmount());
    }
}

test("a recycled list's separators do not render the list or row hook users as the first row changes", () => {
    const Separator = () => null;
    const plain = countNative({});
    const separated = countNative({ ItemSeparatorComponent: Separator });
    expect(plain.list).toBe(0);
    expect(separated.list).toBe(0);
    expect(separated.hooks).toBe(plain.hooks);
    // Only the row that is first when its cell renders reports the separator size.
    expect(separated.initial).toEqual([0]);
    expect(separated.start).toBe(plain.start);
});

test("the first row's separator size joins the estimate", () => {
    const Separator = () => null;
    const ref = React.createRef<Handle>();
    const { tree } = mount(
        <LegendList
            data={rows(100)}
            estimatedItemSize={50}
            ItemSeparatorComponent={Separator}
            keyExtractor={String}
            recycleItems
            ref={ref}
            renderItem={() => null}
        />,
    );
    try {
        const [first, ...rest] = tree.root.findAll(
            (node) => node.type === View && node.props.children?.type === Separator,
        );
        expect(first.props.children.props.leadingItem).toBe(0);
        expect(rest.every((node) => !node.props.onLayout)).toBe(true);
        act(() => first.props.onLayout({ nativeEvent: { layout: { height: 10, width: 320 } } }));
        expect(ref.current!.getState().positionAtIndex(10)).toBe(600);
    } finally {
        act(() => tree.unmount());
    }
});
