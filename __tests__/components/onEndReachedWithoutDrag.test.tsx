import { expect, it } from "bun:test";
import "../setup";

import * as React from "react";
import { Text } from "react-native";

import { act, render } from "../helpers/testingLibrary";

const wait = (ms: number) =>
    act(async () => {
        await new Promise((r) => setTimeout(r, ms));
    });

it("delivers onEndReached when a native list with onStartReached is scrolled without a drag", async () => {
    const { LegendList } = await import("../../src/components/LegendList");
    let scrollProps: any;
    // Stand-in for a TV ScrollView: no drag events, only onScroll.
    const ScrollSurface = React.forwardRef((props: any, ref: React.Ref<any>) => {
        scrollProps = props;
        React.useImperativeHandle(ref, () => ({ measure: () => {}, scrollTo: () => {} }));
        return <>{props.children}</>;
    });
    const starts: number[] = [];
    const ends: number[] = [];
    render(
        <LegendList
            data={Array.from({ length: 10 }, (_, id) => ({ id: String(id) }))}
            estimatedItemSize={100}
            getFixedItemSize={() => 100}
            keyExtractor={(item: { id: string }) => item.id}
            onEndReached={({ distanceFromEnd }) => ends.push(distanceFromEnd)}
            onStartReached={({ distanceFromStart }) => starts.push(distanceFromStart)}
            recycleItems={false}
            renderItem={({ item }: { item: { id: string } }) => <Text>{item.id}</Text>}
            renderScrollComponent={(props: any) => <ScrollSurface {...props} />}
            scrollEnabled={false}
        />,
    );
    await wait(50);
    act(() => scrollProps.onLayout({ nativeEvent: { layout: { height: 540, width: 300, x: 0, y: 0 } } }));
    await wait(50);
    expect(starts).toHaveLength(1);

    // Focus moves one row at a time; the list ends at y = 460.
    for (const y of [100, 200, 300, 400, 460]) {
        act(() =>
            scrollProps.onScroll({
                nativeEvent: {
                    contentOffset: { x: 0, y },
                    contentSize: { height: 1000, width: 300 },
                    layoutMeasurement: { height: 540, width: 300 },
                },
            }),
        );
        await wait(300);
    }

    expect(ends.length).toBeGreaterThan(0);
});
