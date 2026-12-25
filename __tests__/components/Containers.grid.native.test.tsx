import "../setup";

import * as React from "react";
import { View } from "react-native";

import { afterEach, expect, it } from "bun:test";
import { Platform } from "../../src/platform/Platform";
import { act } from "../helpers/testRenderer";
import { mountList } from "./LegendList.showImmediately.cases";

const platform = Platform.OS;
afterEach(() => {
    Platform.OS = platform;
});

it("moves contiguous grid rows together on a child-only resize and keeps recycled cells in item order", async () => {
    const resize = new Map<string, (height: number) => void>();
    function Cell({ item }: { item: string }) {
        const [height, setHeight] = React.useState(100);
        resize.set(item, setHeight);
        return <View style={{ height }} testID={item} />;
    }
    const list = await mountList("android", {
        data: Array.from({ length: 100 }, (_, i) => String(i)),
        drawDistance: 250,
        estimatedItemSize: 100,
        estimatedListSize: { height: 300, width: 250 },
        getFixedItemSize: undefined,
        maintainScrollAtEnd: true,
        numColumns: 2,
        recycleItems: true,
        renderItem: ({ item }) => <Cell item={item} />,
        showImmediately: false,
    });
    function layout() {
        const tree = list.tree();
        const root = (Array.isArray(tree) ? tree : [tree]).find(
            (node) => node?.type === "AnimatedView" && node.children?.length,
        )!;
        return {
            cells: root.children!.map((cell: any) => ({
                height: cell.children[0].props.style.height,
                index: Number(cell.children[0].props.testID),
                ...Object.assign({}, ...cell.props.style),
            })),
            layer: root.props.style,
        };
    }
    try {
        list.mount();
        list.layout(300);
        list.measureRows(() => 100);
        list.extent(5000);
        list.tick();
        act(() => {
            resize.get("0")!(50);
            resize.get("1")!(50);
        });
        // The child commit precedes delivery of either parent's onLayout.
        const { cells, layer } = layout();
        expect(layer).toMatchObject({ alignItems: "flex-start", flexDirection: "row", flexWrap: "wrap" });
        expect(cells.slice(0, 3).map((cell) => cell.height)).toEqual([50, 50, 100]);
        for (const cell of cells) {
            expect(cell).toMatchObject({ left: 0, maxWidth: "50%", position: "relative", top: 0 });
        }
        list.measureRows((key) => (Number(key) < 2 ? 50 : undefined));
        list.extent(4950);
        list.emitScroll(430);
        list.tick();
        const next = layout();
        const first = next.cells[0].index;
        expect(first).toBeGreaterThan(0);
        expect(next.layer.paddingTop).toBe(first * 50 - 50);
        expect(next.cells.map((cell) => cell.index)).toEqual(next.cells.map((_, i) => first + i));
        list.rerender({ getFixedItemSize: () => 100 });
        list.tick();
        expect(layout().cells.every((cell) => cell.position === "absolute")).toBe(true);
    } finally {
        list.unmount();
    }
});
