import type * as React from "react";
import { View } from "react-native";

import { LegendList } from "@/experimental/react-native";
import { expect, test } from "bun:test";
import { sourceFor } from "../helpers/sourceFor";
import { act } from "../helpers/testingLibrary";
import TestRenderer, { type ReactTestRenderer } from "../helpers/testRenderer";

test("a scroll before the first host layout doesn't read rows removed from the data source", () => {
    const rows = Array.from({ length: 60 }, (_, i) => i);
    const dataSource = sourceFor(rows);
    let host!: { onLayout(event: object): void; onScroll(event: object): void };
    let tree!: ReactTestRenderer;
    act(() => {
        tree = TestRenderer.create(
            <LegendList
                dataSource={dataSource}
                estimatedItemSize={50}
                estimatedListSize={{ height: 400, width: 300 }}
                initialScrollIndex={40}
                recycleItems
                renderItem={({ item }) => <View testID={`row-${item}`} />}
                renderScrollComponent={(props) => {
                    host = props as unknown as typeof host;
                    return <View>{props.children as React.ReactNode}</View>;
                }}
            />,
        );
    });
    act(() => {
        rows.splice(45);
        dataSource.remove(45, 15);
    });
    act(() =>
        host.onScroll({
            nativeEvent: {
                contentOffset: { x: 0, y: 2100 },
                contentSize: { height: 3000, width: 300 },
                layoutMeasurement: { height: 400, width: 300 },
            },
        }),
    );
    act(() => host.onLayout({ nativeEvent: { layout: { height: 400, width: 300, x: 0, y: 0 } } }));
    expect(tree.root.findAllByProps({ testID: "row-44" }).length).toBeGreaterThan(0);
    act(() => tree.unmount());
});

test("keeps the mounted end rows current across edits before the host can measure", () => {
    const rows = Array.from({ length: 60 }, (_, i) => ({ id: i, text: String(i) }));
    const dataSource = sourceFor(rows, (item) => String(item.id));
    let tree!: ReactTestRenderer;
    let layout!: (event: object) => void;
    let loaded = false;
    const Controller = () => null;
    const count = (text: string) => tree.root.findAllByProps({ testID: text }).length;
    act(() => {
        tree = TestRenderer.create(
            <LegendList
                dataSource={dataSource}
                estimatedItemSize={50}
                estimatedListSize={{ height: 400, width: 300 }}
                initialScrollAtEnd
                maintainScrollAtEnd
                onLoad={() => {
                    loaded = true;
                }}
                recycleItems
                renderItem={({ item }) => <View testID={item.text} />}
                renderScrollComponent={(props) => {
                    layout = props.onLayout as typeof layout;
                    return <View>{props.children as React.ReactNode}</View>;
                }}
                synchronous={{ getController: () => Controller, getOpening: () => ({ follow: true, seed: true }) }}
            />,
        );
    });
    expect(count("59")).toBeGreaterThan(0);
    act(() => {
        rows[59] = { id: 59, text: "changed" };
        dataSource.update(59, 1, "preserve");
    });
    expect(count("changed")).toBeGreaterThan(0);
    expect(count("59")).toBe(0);
    act(() => {
        rows.splice(45);
        dataSource.remove(45, 15);
        rows.push({ id: 99, text: "added" });
        dataSource.insert(45);
    });
    expect(count("changed")).toBe(0);
    expect(count("added")).toBeGreaterThan(0);
    expect(loaded).toBe(false);
    act(() => layout({ nativeEvent: { layout: { height: 400, width: 300, x: 0, y: 0 } } }));
    expect(count("added")).toBeGreaterThan(0);
    act(() => tree.unmount());
});
