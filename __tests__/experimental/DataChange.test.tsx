import * as React from "react";
import * as RN from "react-native";

import { LegendList, useListScrollSize } from "@/experimental/react-native";
import { Pool, Slots } from "@/experimental/slots";
import { type Row, Viewport } from "@/experimental/Viewport";
import type { LegendListRef } from "@/types.base";
import { afterEach, expect, jest, test } from "bun:test";
import { act } from "../helpers/testingLibrary";
import TestRenderer from "../helpers/testRenderer";

// Renders of the host scroll view, and its latest props.
let renders = 0;
let host: any;
const ScrollView = React.forwardRef((props: any, ref) => {
    renders++;
    host = props;
    React.useImperativeHandle(ref, () => ({ scrollTo: jest.fn() }));
    return React.createElement("scroll", null, props.children);
});
function renderHost(options: RN.ScrollViewProps) {
    return <ScrollView {...options} />;
}
const system = RN.Platform.OS;
afterEach(() => void Object.assign(RN.Platform, { OS: system }));

type Item = { id: string; type?: string };
const items = (prefix: string, count: number, type?: string) =>
    Array.from({ length: count }, (_, i): Item => ({ id: `${prefix}${i}`, type }));
const layout = (height: number, width = 300) =>
    act(() => host.onLayout({ nativeEvent: { layout: { height, width } } }));
const shown = (tree: TestRenderer.ReactTestRenderer) =>
    tree.root.findAll((node) => (node.type as unknown) === "cell").map((node) => node.props.id as string);
const Cell = React.memo(({ id }: Item) => React.createElement("cell", { id }));

test.each([true, false])("a replacement keeps the order of the recycled views (forward=%p)", (forward) => {
    const view = new Viewport<string>();
    view.drawLimit = Infinity;
    const inputs = (prefix: string) => ({
        data: Array.from({ length: 200 }, (_, i) => prefix + i),
        drawDistance: 100,
        getFixedItemSize: () => 50,
        keyExtractor: String,
        native: true,
        recycleItems: true,
    });
    view.update({ height: 400, inputs: inputs("a") });
    for (const observed of forward ? [600, 1000] : [1400, 1000]) view.update({ observed });
    const order = () => view.frame.rows.map((row) => row.slot).join();
    const before = order();
    view.update({ height: 400, inputs: inputs("b") });
    expect(view.frame.rows[0].key).toStartWith("b");
    // The replacement can mount fewer buffered rows. The rest keep their views in the same order.
    expect(before).toContain(order());
});

test.each([true, false])("new data renders the host once and never mixes old rows with it (recycle=%p)", (recycle) => {
    const ref = React.createRef<LegendListRef>();
    const mixed: string[] = [];
    const list = (next: Item[], extra = 0) => {
        const known = new Set(next.map((item) => item.id));
        return (
            <LegendList
                data={next}
                dataVersion={extra}
                getFixedItemSize={() => 100}
                keyExtractor={(item: Item) => item.id}
                recycleItems={recycle}
                ref={ref}
                renderItem={({ item }: { item: Item }) => {
                    if (!known.has(item.id)) mixed.push(item.id);
                    return <Cell {...item} />;
                }}
                renderScrollComponent={renderHost}
            />
        );
    };
    let data = items("a", 20);
    let tree!: TestRenderer.ReactTestRenderer;
    act(() => {
        tree = TestRenderer.create(list(data));
    });
    layout(500);
    const change = (next: Item[], extra?: number) => {
        data = next;
        renders = 0;
        act(() => tree.update(list(data, extra)));
        const { start, end } = ref.current!.getState();
        for (const item of data.slice(Math.max(0, start), end + 1)) expect(shown(tree)).toContain(item.id);
        return renders;
    };
    // Only the row layer renders again to place the rows.
    expect(change([...data, ...items("b", 3)])).toBe(1);
    expect(change([...data.slice(1)])).toBe(1);
    change(items("c", 30));
    change(items("c", 30), 1);
    change([]);
    change(items("d", 8));
    expect(mixed).toEqual([]);
    act(() => tree.unmount());
});

test.each(["ios", "android"])("a refilled pool that returns to its old size shows every row (%s)", (os) => {
    Object.assign(RN.Platform, { OS: os });
    const list = (data: Item[]) => (
        <LegendList
            data={data}
            estimatedListSize={{ height: 700, width: 300 }}
            getFixedItemSize={() => 100}
            getItemType={(item: Item) => item.type}
            keyExtractor={(item: Item) => item.id}
            recycleItems
            renderItem={renderItem}
            renderScrollComponent={renderHost}
            showImmediately
        />
    );
    const renderItem = ({ item }: { item: Item }) => <Cell {...item} />;
    let tree!: TestRenderer.ReactTestRenderer;
    act(() => {
        tree = TestRenderer.create(list([...items("a", 6, "x"), ...items("b", 1, "y")]));
    });
    layout(700);
    act(() => tree.update(list([])));
    act(() => tree.update(list([...items("c", 1, "y"), ...items("d", 1, "x")])));
    expect(shown(tree).sort()).toEqual(["c0", "d0"]);
    act(() => tree.unmount());
});

test("data and a header that change before layout are placed when the host is measured", () => {
    const ref = React.createRef<LegendListRef>();
    const list = (data: Item[], header: boolean) => (
        <LegendList
            data={data}
            getFixedItemSize={() => 100}
            initialScrollIndex={5}
            keyExtractor={(item: Item) => item.id}
            ListHeaderComponent={header ? <Cell id="header" /> : undefined}
            recycleItems
            ref={ref}
            renderItem={({ item }: { item: Item }) => <Cell {...item} />}
            renderScrollComponent={renderHost}
        />
    );
    let tree!: TestRenderer.ReactTestRenderer;
    act(() => {
        tree = TestRenderer.create(list(items("a", 20), false));
    });
    act(() => tree.update(list(items("b", 20), true)));
    expect(shown(tree)).toContain("header");
    layout(300);
    const rows = shown(tree);
    expect(rows.some((id) => id.startsWith("a"))).toBe(false);
    for (const id of ["b5", "b6", "b7"]) expect(rows).toContain(id);
    act(() => tree.unmount());
});

test.each([true, false])("iOS reserves the exact window for fixed sizes (columns=%p)", (columns) => {
    const view = new Viewport<string>();
    view.drawLimit = 50;
    const slots = new Slots(view);
    slots.assign(
        view.update({
            height: 400,
            inputs: {
                data: Array.from({ length: 300 }, (_, i) => String(i)),
                drawDistance: 250,
                // The estimate is wrong, and the sizes are known.
                estimatedItemSize: 20,
                getFixedItemSize: () => 100,
                ios: true,
                keyExtractor: String,
                native: true,
                numColumns: columns ? 2 : 1,
                recycleItems: true,
            },
        }),
    );
    const reserved = slots.signals.length;
    expect(reserved).toBeLessThanOrEqual(columns ? 25 : 13);
    view.drawLimit = Infinity;
    for (const observed of [800, 1100, 1400]) slots.assign(view.update({ observed }));
    expect(slots.signals.length).toBe(reserved);
});

test.each(["dataKey", "dataVersion"])("rows of an array edited in place stay with their renderer (%s)", (prop) => {
    const data = items("a", 20);
    const mixed: string[] = [];
    let rendered = 0;
    const list = (value: number, renderItem: (props: { item: Item }) => React.ReactElement) => (
        <LegendList
            data={data}
            getFixedItemSize={() => 100}
            keyExtractor={(item: Item) => item.id}
            recycleItems
            renderItem={renderItem}
            renderScrollComponent={renderHost}
            {...{ [prop]: value }}
        />
    );
    const renderer = () => {
        const known = new Set(data.map((item) => item.id));
        return ({ item }: { item: Item }) => {
            rendered++;
            if (!known.has(item.id)) mixed.push(item.id);
            return <Cell {...item} />;
        };
    };
    let tree!: TestRenderer.ReactTestRenderer;
    let current = renderer();
    act(() => {
        tree = TestRenderer.create(list(0, current));
    });
    layout(500);
    data.splice(0, 20, ...items("b", 20));
    current = renderer();
    act(() => tree.update(list(1, current)));
    expect(shown(tree)).toContain("b0");
    expect(mixed).toEqual([]);
    // The renderer can read values outside the rows, so a new key or version runs it again.
    rendered = 0;
    act(() => tree.update(list(2, current)));
    expect(rendered).toBe(shown(tree).length);
    act(() => tree.unmount());
});

test("rows follow a new host width and stay in place for a new end inset", () => {
    Object.assign(RN.Platform, { OS: "ios" });
    const list = (inset: number) => (
        <LegendList
            alignItemsAtEnd
            contentInset={{ bottom: inset }}
            data={rows}
            getFixedItemSize={() => 100}
            keyExtractor={(item: Item) => item.id}
            recycleItems
            renderItem={renderItem}
            renderScrollComponent={renderHost}
        />
    );
    const Size = () => React.createElement("size", { width: useListScrollSize().width });
    const renderItem = () => <Size />;
    const rows = items("a", 20);
    let tree!: TestRenderer.ReactTestRenderer;
    act(() => {
        tree = TestRenderer.create(list(0));
    });
    layout(500);
    layout(500, 200);
    const sizes = tree.root.findAll((node) => (node.type as unknown) === "size");
    expect(new Set(sizes.map((node) => node.props.width))).toEqual(new Set([200]));
    // The row layer is 2000 px tall. Rows count from its start or, with a margin, from its end.
    const positions = () =>
        tree.root
            .findAll((node) => typeof node.type === "string" && node.props.style?.position === "absolute")
            .map(({ props: { style } }) => (style.top === "100%" ? 2000 + style.marginTop : style.top));
    const before = positions();
    expect(before).toContain(300);
    act(() => tree.update(list(60)));
    // The inset is outside the row layer, so rows placed from either side stay where they were.
    expect(positions()).toEqual(before);
    act(() => tree.unmount());
});

test("slots added by a row's layout effect before the pool subscribes are shown", () => {
    const slots = new Slots<Item>();
    const frame = (count: number) => ({
        generation: 1,
        rows: items("a", count).map((item, index) => ({
            index,
            item,
            key: item.id,
            slot: index,
            top: index,
        })) as Row<Item>[],
        total: count,
    });
    const Growing = ({ id }: Item) => {
        React.useLayoutEffect(() => slots.assign(frame(3)), []);
        return <Cell id={id} />;
    };
    slots.assign(frame(1));
    let tree!: TestRenderer.ReactTestRenderer;
    act(() => {
        tree = TestRenderer.create(<Pool render={(row) => <Growing {...row.item!} />} slots={slots} />);
    });
    expect(shown(tree)).toEqual(["a0", "a1", "a2"]);
    act(() => tree.unmount());
});

test("viewability uses the own position of a header pinned by the list", () => {
    // Without native Animated events the list writes the pinned position into the row.
    const animated = RN.Animated as { attachNativeEvent?: unknown };
    const { attachNativeEvent } = animated;
    animated.attachNativeEvent = undefined;
    const seen: number[][] = [];
    const list = (
        <LegendList
            data={items("a", 200)}
            getFixedItemSize={() => 100}
            keyExtractor={(item: Item) => item.id}
            onViewableItemsChanged={({ viewableItems }) => seen.push(viewableItems.map((token) => token.index))}
            recycleItems
            renderItem={({ item }: { item: Item }) => <Cell {...item} />}
            renderScrollComponent={renderHost}
            stickyHeaderIndices={[0, 100]}
            viewabilityConfig={{ itemVisiblePercentThreshold: 50 }}
        />
    );
    let tree!: TestRenderer.ReactTestRenderer;
    act(() => {
        tree = TestRenderer.create(list);
    });
    layout(500);
    const contentSize = { height: 20_000, width: 300 };
    const layoutMeasurement = { height: 500, width: 300 };
    act(() => host.onScroll({ nativeEvent: { contentOffset: { x: 0, y: 2000 }, contentSize, layoutMeasurement } }));
    // The header is mounted and drawn at the top, but its own row is 2000 above.
    expect(shown(tree)).toContain("a0");
    expect(seen.at(-1)).toEqual([20, 21, 22, 23, 24]);
    act(() => tree.unmount());
    animated.attachNativeEvent = attachNativeEvent;
});
