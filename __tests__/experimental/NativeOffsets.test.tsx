import * as React from "react";
import { Platform, type ScrollViewProps, View } from "react-native";

import { LegendList } from "@/experimental/react-native";
import { expect, test } from "bun:test";
import { act } from "../helpers/testingLibrary";
import TestRenderer, { type ReactTestRenderer } from "../helpers/testRenderer";

test.each([0, 36])("iOS hands a pull to refresh to the host with a %i point inset", (top) => {
    const os = Platform.OS;
    Object.assign(Platform, { OS: "ios" });
    let host!: ScrollViewProps;
    const writes: number[] = [];
    const samples: number[] = [];
    const Host = React.forwardRef((props: ScrollViewProps, ref) => {
        host = props;
        React.useImperativeHandle(ref, () => ({ scrollTo: ({ y }: { y: number }) => writes.push(y) }));
        return <View>{props.children}</View>;
    });
    let tree!: ReactTestRenderer;
    try {
        act(() => {
            tree = TestRenderer.create(
                <LegendList
                    data={Array.from({ length: 200 }, (_, i) => i)}
                    estimatedItemSize={50}
                    getFixedItemSize={() => 50}
                    keyExtractor={String}
                    onRefresh={() => {}}
                    onScroll={(e) => samples.push(e.nativeEvent.contentOffset.y)}
                    recycleItems
                    refreshing={false}
                    renderItem={() => null}
                    renderScrollComponent={(props) => <Host {...props} />}
                />,
            );
        });
        const layout = { height: 700, width: 350 };
        act(() => host.onLayout!({ nativeEvent: { layout } } as never));
        act(() => host.onContentSizeChange?.(350, 10000));
        writes.length = 0;
        act(() => host.onScrollBeginDrag!({} as never));
        const pull = [-28.3, -58, -90, -145, -80, 0].map((y) => y - top);
        function deliver(y: number) {
            act(() =>
                host.onScroll!({
                    nativeEvent: {
                        contentInset: { top },
                        contentOffset: { x: 0, y },
                        contentSize: { height: 10000, width: 350 },
                        layoutMeasurement: layout,
                    },
                } as never),
            );
        }
        for (const y of pull) deliver(y);
        expect(samples).toEqual(pull);
        expect(writes).toEqual([]);
        const bottom = [9270, 9300, 9340, 9390, 9300];
        for (const y of bottom) deliver(y);
        expect(samples).toEqual([...pull, ...bottom]);
        expect(writes).toEqual([]);
    } finally {
        act(() => tree?.unmount());
        Object.assign(Platform, { OS: os });
    }
});
