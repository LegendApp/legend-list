import * as React from "react";
import { PixelRatio, Platform, ScrollView, type ScrollViewProps, StyleSheet, View } from "react-native";

import { LegendList, type LegendListRef } from "@/experimental/react-native";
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

test("an iOS list at its start stays below its top inset", () => {
    const os = Platform.OS;
    Object.assign(Platform, { OS: "ios" });
    let host!: ScrollViewProps;
    const writes: number[] = [];
    const Host = React.forwardRef((props: ScrollViewProps, ref) => {
        host = props;
        React.useImperativeHandle(ref, () => ({ scrollTo: ({ y }: { y: number }) => writes.push(y) }));
        return <View>{props.children}</View>;
    });
    const list = React.createRef<LegendListRef>();
    const data = Array.from({ length: 200 }, (_, i) => i);
    const render = (top: number, dataKey = "a") => (
        <LegendList
            contentContainerStyle={{ paddingTop: dataKey === "b" ? 40 : 0 }}
            contentInset={{ bottom: 0, left: 0, right: 0, top }}
            data={data}
            dataKey={dataKey}
            getFixedItemSize={() => 50}
            keyExtractor={String}
            recycleItems
            ref={list}
            renderItem={() => null}
            renderScrollComponent={(props) => <Host {...props} />}
        />
    );
    const layout = { height: 700, width: 350 };
    const deliver = (y: number) =>
        act(() =>
            host.onScroll!({
                nativeEvent: {
                    contentOffset: { x: 0, y },
                    contentSize: { height: 10000, width: 350 },
                    layoutMeasurement: layout,
                },
            } as never),
        );
    let tree!: ReactTestRenderer;
    try {
        act(() => {
            tree = TestRenderer.create(render(-10));
        });
        expect(host.contentOffset).toBeUndefined();
        act(() => tree.unmount());
        act(() => {
            tree = TestRenderer.create(render(59));
        });
        expect(host.contentOffset).toEqual({ x: 0, y: -59 });
        act(() => host.onLayout!({ nativeEvent: { layout } } as never));
        act(() => host.onContentSizeChange?.(350, 10000));
        deliver(-59);
        expect(list.current!.getState().scroll).toBe(-59);
        act(() => tree.update(render(107)));
        expect(writes.at(-1)).toBe(-107);
        deliver(-107);

        deliver(300);
        writes.length = 0;
        act(() => tree.update(render(59)));
        expect(writes).toEqual([]);
        expect(list.current!.getState().scroll).toBe(300);

        act(() => tree.update(render(59, "b")));
        expect(writes.at(-1)).toBe(-59);
    } finally {
        act(() => tree?.unmount());
        Object.assign(Platform, { OS: os });
    }
});

test.each([true, false])(
    "a new iOS chat follows its first reply below a top inset (opens at end: %s)",
    (opensAtEnd) => {
        const os = Platform.OS;
        Object.assign(Platform, { OS: "ios" });
        let host!: ScrollViewProps;
        const writes: number[] = [];
        const Host = React.forwardRef((props: ScrollViewProps, ref) => {
            host = props;
            React.useImperativeHandle(ref, () => ({ scrollTo: ({ y }: { y: number }) => writes.push(y) }));
            return <View>{props.children}</View>;
        });
        const list = React.createRef<LegendListRef>();
        const render = (count: number) => (
            <LegendList
                alignItemsAtEnd
                contentInset={{ bottom: 0, left: 0, right: 0, top: 107 }}
                data={Array.from({ length: count }, (_, i) => i)}
                getFixedItemSize={() => 50}
                initialScrollAtEnd={opensAtEnd}
                keyExtractor={String}
                maintainScrollAtEnd
                maintainScrollAtEndThreshold={0}
                ref={list}
                renderItem={() => null}
                renderScrollComponent={(props) => <Host {...props} />}
            />
        );
        const layout = { height: 700, width: 350 };
        const deliver = (y: number, height: number) =>
            act(() =>
                host.onScroll!({
                    nativeEvent: {
                        contentInset: { bottom: 0, left: 0, right: 0, top: 107 },
                        contentOffset: { x: 0, y },
                        contentSize: { height, width: 350 },
                        layoutMeasurement: layout,
                    },
                } as never),
            );
        let tree!: ReactTestRenderer;
        try {
            act(() => {
                tree = TestRenderer.create(render(0));
            });
            act(() => host.onLayout!({ nativeEvent: { layout } } as never));
            // UIKit rests content that fits below the inset at the inset.
            deliver(-107, 593);
            expect(list.current!.getState().isAtEnd).toBe(true);
            act(() => tree.update(render(5)));
            expect(list.current!.getState().isAtEnd).toBe(true);
            act(() => tree.update(render(30)));
            expect(writes.at(-1)).toBe(800);
        } finally {
            act(() => tree?.unmount());
            Object.assign(Platform, { OS: os });
        }
    },
);

test.each([true, false])("settles a footer when pixel snapping moves it (end-aligned: %s)", (alignItemsAtEnd) => {
    const os = Platform.OS;
    const ratio = PixelRatio.get;
    Object.assign(Platform, { OS: "android" });
    PixelRatio.get = () => 2.625;
    const Footer = () => <View style={{ height: 10 }} />;
    const ref = React.createRef<LegendListRef>();
    let tree!: ReactTestRenderer;
    try {
        act(() => {
            tree = TestRenderer.create(
                <LegendList
                    alignItemsAtEnd={alignItemsAtEnd}
                    data={[0, 1, 2]}
                    getFixedItemSize={() => 50}
                    keyExtractor={String}
                    ListFooterComponent={Footer}
                    recycleItems
                    ref={ref}
                    renderItem={() => null}
                />,
            );
        });
        const resize = (height: number) =>
            act(() =>
                tree.root.findByType(ScrollView).props.onLayout({ nativeEvent: { layout: { height, width: 350 } } }),
            );
        resize(620.7);
        const wrapper = () => {
            let node = tree.root.findByType(Footer).parent!;
            while (!node.props.onLayout) node = node.parent!;
            return node;
        };
        const measure = (height: number) => {
            act(() => wrapper().props.onLayout({ nativeEvent: { layout: { height, width: 350 } } }));
            return StyleSheet.flatten(wrapper().props.style).top;
        };
        // The same 10 point view covers 26 or 27 pixels depending on where it lands.
        const [small, large] = [26 / 2.625, 27 / 2.625];
        const footerSize = () => ref.current!.getState().contentLength - 150;
        if (!alignItemsAtEnd) {
            // Nothing moves this footer, so even a one pixel change is real.
            for (const size of [large, small]) {
                measure(size);
                expect(footerSize()).toBeCloseTo(size);
            }
            return;
        }
        measure(small);
        const settled = measure(large);
        expect(measure(small)).toBe(settled);
        expect(measure(large)).toBe(settled);
        expect(measure(large + 1)).toBeCloseTo((settled as number) - 1);
        expect(ref.current!.getState().contentLength).toBeCloseTo(620.7);
        expect(measure(5)).toBeCloseTo(620.7 - 5);

        // The smaller reading would introduce alignment padding and move the footer again.
        resize(150 + small + 0.1);
        expect(measure(large)).toBe(150);
        expect(measure(small)).toBe(150);

        // Once the rows fill the viewport, resizing the footer cannot move its top.
        resize(120);
        expect(measure(large)).toBe(150);
        expect(measure(small)).toBe(150);
        expect(footerSize()).toBeCloseTo(small);
    } finally {
        act(() => tree?.unmount());
        PixelRatio.get = ratio;
        Object.assign(Platform, { OS: os });
    }
});
