import * as React from "react";
import { ScrollView, Text } from "react-native";

import { LegendList, type LegendListRef } from "@/experimental/react-native";
import { Viewport } from "@/experimental/Viewport";
import { beforeAll, describe, expect, test } from "bun:test";
import { knownRegression } from "../helpers/knownRegression";
import { act } from "../helpers/testingLibrary";
import TestRenderer, { type ReactTestRenderer } from "../helpers/testRenderer";
import { installFakeClock } from "../helpers/webScrollHarness";

// React Test Renderer and the app can resolve distinct versions of the React types.
type NodeType = Parameters<ReactTestRenderer["root"]["findByType"]>[0];
const rows = (length: number) => Array.from({ length }, (_, i) => i);

function fixedEdit(numColumns: number, edit: "append" | "prepend" | "update") {
    const view = new Viewport<{ id: number; revision: number }>();
    const item = (id: number) => ({ id, revision: 0 });
    const data = rows(10000).map(item);
    let calls = 0;
    const inputs = {
        data,
        drawDistance: 250,
        estimatedItemSize: 50,
        getFixedItemSize: ({ id }: { id: number }) => {
            calls++;
            return id & 1 ? 60 : 40;
        },
        keyExtractor: ({ id }: { id: number }) => String(id),
        maintainVisibleContentPosition: true,
        numColumns,
    };
    view.update({ height: 500, inputs });
    view.update({ target: { index: 9500 } });
    view.update({ target: { index: 240 } });
    const next = data.slice();
    if (edit === "prepend") next.unshift(item(-2), item(-1));
    else if (edit === "append") next.push(item(10000));
    else for (const i of [240, 5240]) next[i] = { id: i, revision: 1 };
    calls = 0;
    view.update({ height: 500, inputs: { ...inputs, data: next } });
    return { calls, first: next[view.start], mounted: view.frame.rows.length, scroll: view.scroll };
}

for (const columns of [1, 2]) {
    for (const edit of ["prepend", "append", "update"] as const) {
        const label = `${columns} column(s), ${edit} after a far seek`;
        describe(label, () => {
            let result: ReturnType<typeof fixedEdit>;
            beforeAll(() => {
                result = fixedEdit(columns, edit);
            });
            test("keeps the visible row", () => {
                expect(result.mounted).toBeGreaterThan(0);
                expect(result.first).toEqual({ id: 240, revision: edit === "update" ? 1 : 0 });
                expect(result.scroll).toBe((edit === "prepend" ? 242 : 240) * (columns === 1 ? 50 : 30));
            });
            knownRegression("sizes at most four windows", () => {
                expect(result.calls).toBeLessThanOrEqual(4 * result.mounted);
            });
        });
    }
}

const layout = { nativeEvent: { layout: { height: 200, width: 200 } } };
const scroll = (x: number, y: number, length = 100) => ({
    nativeEvent: {
        contentOffset: { x, y },
        contentSize: { height: length * 50, width: 5000 },
        layoutMeasurement: layout.nativeEvent.layout,
    },
});
const size = () => 50;

test("a chat prepend, a streamed tail and repeated reading stay inside the cell budget", () => {
    let mounts = 0,
        live = 0,
        peak = 0,
        renders = 0;
    function Message({ item }: { item: string }) {
        renders++;
        React.useLayoutEffect(() => {
            mounts++;
            peak = Math.max(peak, ++live);
            return () => {
                live--;
            };
        }, []);
        return <Text>{item}</Text>;
    }
    const ref = React.createRef<LegendListRef>();
    const render = ({ item }: { item: string }) => <Message item={item} />;
    const key = (item: string) => item.split(":")[0]!;
    const app = (messages: string[]) => (
        <LegendList
            data={messages}
            drawDistance={100}
            estimatedItemSize={50}
            getFixedItemSize={size}
            keyExtractor={key}
            maintainScrollAtEnd
            maintainVisibleContentPosition
            recycleItems
            ref={ref}
            renderItem={render}
        />
    );
    let data = rows(100).map(String);
    let tree!: ReactTestRenderer;
    act(() => {
        tree = TestRenderer.create(app(data));
    });
    const host = () => tree.root.findByType(ScrollView as unknown as NodeType).props;
    try {
        act(() => host().onLayout(layout));
        const move = (index: number) => act(() => host().onScroll(scroll(0, index * 50, data.length)));
        move(96);
        const before = renders;
        data = [...rows(20).map((i) => String(i - 20)), ...data];
        act(() => tree.update(app(data)));
        expect(ref.current!.getState().start).toBe(116);
        expect(renders - before).toBeLessThanOrEqual(10);
        const after = renders;
        for (let revision = 1; revision <= 6; revision++) {
            data = [...data.slice(0, -1), `99:${revision}`];
            act(() => tree.update(app(data)));
            expect(ref.current!.getState().isAtEnd).toBe(true);
            expect(tree.root.findAllByType(Text as unknown as NodeType).map((row) => row.props.children)).toContain(
                `99:${revision}`,
            );
        }
        expect(renders - after).toBeLessThanOrEqual(6);
        const read = () => {
            for (let i = 115; i >= 96; i--) move(i);
            for (let i = 97; i <= 116; i++) move(i);
        };
        read();
        const warm = mounts,
            prior = renders;
        read();
        expect(peak).toBeLessThanOrEqual(12);
        expect(mounts).toBe(warm);
        expect(renders - prior).toBeLessThanOrEqual(48);
    } finally {
        act(() => tree.unmount());
    }
    expect(live).toBe(0);
});

function nested(key: "parent" | "shared" | "implicit") {
    const handles = new Map<number, LegendListRef>();
    const data = rows(100);
    const cell = ({ item }: { item: number }) => <Text>{item}</Text>;
    const inner = ({ item }: { item: number }) => (
        <LegendList
            data={data}
            dataKey={key === "parent" ? String(item) : key === "shared" ? "shared" : undefined}
            drawDistance={0}
            estimatedItemSize={50}
            getFixedItemSize={size}
            horizontal
            keyExtractor={String}
            recycleItems
            ref={(ref) => {
                if (ref) handles.set(item, ref);
                else handles.delete(item);
            }}
            renderItem={cell}
        />
    );
    let tree!: ReactTestRenderer;
    act(() => {
        tree = TestRenderer.create(
            <LegendList
                data={data}
                drawDistance={0}
                estimatedItemSize={50}
                getFixedItemSize={size}
                keyExtractor={String}
                recycleItems
                renderItem={inner}
            />,
        );
    });
    const hosts = () => tree.root.findAllByType(ScrollView as unknown as NodeType).map((row) => row.props);
    try {
        act(() => hosts()[0].onLayout(layout));
        const before = new Map(handles);
        for (const host of hosts().slice(1)) {
            act(() => host.onLayout(layout));
            act(() => host.onScroll(scroll(150, 0)));
        }
        const prior = [...before.values()].map((handle) => handle.getState().scroll);
        act(() => hosts()[0].onScroll(scroll(0, 1000)));
        const reused = [...handles].filter(([index, handle]) => index >= 20 && [...before.values()].includes(handle));
        return { offsets: reused.map(([, handle]) => handle.getState().scroll), prior };
    } finally {
        act(() => tree.unmount());
    }
}
for (const key of ["parent", "shared", "implicit"] as const) {
    describe(`nested horizontal lists with ${key} data key`, () => {
        let result: ReturnType<typeof nested>;
        beforeAll(() => {
            result = nested(key);
        });
        test("scrolling recycles the horizontal lists", () => {
            expect(result.offsets.length).toBeGreaterThan(0);
            expect(result.prior.length).toBeGreaterThan(0);
            for (const offset of result.prior) expect(offset).toBe(150);
        });
        test("only an explicit shared key carries horizontal position to another parent", () => {
            expect(result.offsets).toEqual(result.offsets.map(() => (key === "shared" ? 150 : 0)));
        });
    });
}

// Home shows five tokens with 16 more buffered. Holder
// details arrive separately and change just two descriptors.
test("Home holder details update only the two affected rows of the 21 mounted tokens", () => {
    const data = rows(23).map((id) => ({ holders: 0, id }));
    const keyExtractor = (item: (typeof data)[number]) => String(item.id);
    const calls: number[] = [];
    const renderItem = ({ item }: { item: (typeof data)[number] }) => {
        calls.push(item.id);
        return <Text>{`${item.id}:${item.holders}`}</Text>;
    };
    const app = (tokens: typeof data) => (
        <LegendList
            data={tokens}
            drawDistance={350}
            estimatedItemSize={50}
            getFixedItemSize={size}
            keyExtractor={keyExtractor}
            recycleItems
            renderItem={renderItem}
        />
    );
    let tree!: ReactTestRenderer;
    const clock = installFakeClock();
    try {
        act(() => {
            tree = TestRenderer.create(app(data));
        });
        act(() =>
            tree.root
                .findByType(ScrollView as unknown as NodeType)
                .props.onLayout({ nativeEvent: { layout: { height: 250, width: 390 } } }),
        );
        act(() => clock.advance(320));
        const labels = () => tree.root.findAllByType(Text as unknown as NodeType).map((row) => row.props.children);
        expect(labels()).toHaveLength(21);
        expect(calls).toHaveLength(21);
        calls.length = 0;
        const next = data.map((row) => (row.id === 1 || row.id === 4 ? { ...row, holders: 7 } : row));
        act(() => tree.update(app(next)));
        expect(labels()).toEqual(expect.arrayContaining(["1:7", "4:7", "3:0"]));
        expect(calls.sort()).toEqual([1, 4]);
    } finally {
        act(() => tree?.unmount());
        clock.restore();
    }
});

test("a fixed size callback follows both new indexes and changed payloads after a far seek", () => {
    const data = rows(10000).map((id) => ({ extra: 0, id }));
    const rowSize = (item: (typeof data)[number], index: number) => 40 + (index % 3) * 10 + item.extra;
    const inputs = {
        data,
        estimatedItemSize: 50,
        getFixedItemSize: rowSize,
        keyExtractor: (item: (typeof data)[number]) => String(item.id),
        maintainVisibleContentPosition: true,
    };
    const view = new Viewport<(typeof data)[number]>();
    view.update({ height: 500, inputs });
    view.update({ target: { index: 9500 } });
    const next = [{ extra: 12, id: -1 }, ...data];
    next[400] = { ...next[400], extra: 37 };
    view.update({ height: 500, inputs: { ...inputs, data: next } });
    expect(next[view.start].id).toBe(9500);
    const expected = next.slice(0, 9501).reduce((sum, row, i) => sum + rowSize(row, i), 0);
    expect(view.geometry.offset(9501)).toBe(expected);
    expect(view.scroll).toBe(expected);
});
