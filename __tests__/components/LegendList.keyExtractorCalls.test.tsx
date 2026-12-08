import { Text } from "react-native";
import TestRenderer from "react-test-renderer";

import { LegendList } from "@/components/LegendList";
import { expect, mock, test } from "bun:test";
import { act } from "../helpers/testingLibrary";

test("initial load extracts each row's key once while rows measure", async () => {
    const data = Array.from({ length: 1000 }, (_, index) => String(index));
    const calls = new Map<string, number>();
    const keyExtractor = (item: string) => {
        calls.set(item, (calls.get(item) ?? 0) + 1);
        return item;
    };
    let renderer!: TestRenderer.ReactTestRenderer;
    await act(async () => {
        renderer = TestRenderer.create(
            <LegendList
                data={data}
                drawDistance={100}
                estimatedItemSize={100}
                getFixedItemSize={(item: string) => (Number(item) % 3 === 0 ? 40 : undefined)}
                keyExtractor={keyExtractor}
                recycleItems
                renderItem={({ item }) => <Text>{item}</Text>}
            />,
            // Every host measures, so rows report sizes from their layout effects as on Fabric.
            { createNodeMock: () => ({ measure: (callback: (...args: number[]) => void) => callback(0, 0, 320, 60) }) },
        );
    });
    const scroll = renderer.root.findByType("AnimatedScrollView");
    scroll.parent!.props.ref({ scrollTo: mock() });
    await act(() => scroll.props.onLayout({ nativeEvent: { layout: { height: 400, width: 320, x: 0, y: 0 } } }));
    try {
        expect(calls.size).toBeGreaterThan(5);
        expect([...calls].filter(([, count]) => count > 1)).toEqual([]);
    } finally {
        await act(() => renderer.unmount());
    }
});
