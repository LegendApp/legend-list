import * as React from "react";
import { Platform, ScrollView, StyleSheet, View } from "react-native";

import { LegendList, type LegendListRef } from "@/experimental/react-native";
import { afterEach, expect, test } from "bun:test";
import { act } from "../helpers/testingLibrary";
import TestRenderer, { type ReactTestRenderer } from "../helpers/testRenderer";
import { installFakeClock } from "../helpers/webScrollHarness";

const defaultOS = Platform.OS;
afterEach(() => {
    Object.assign(Platform, { OS: defaultOS });
});

const data = Array.from({ length: 1000 }, (_, i) => i);
const size = (item: number) => 60 + ((item * 37) % 80);
let footers = 0;
const Footer = () => {
    footers++;
    return null;
};

function mount(recycleItems: boolean, os: string) {
    Object.assign(Platform, { OS: os });
    const clock = installFakeClock();
    const ref = React.createRef<LegendListRef>();
    const writes: { committed: number; y: number }[] = [];
    let renders = 0;
    let tree!: ReactTestRenderer;
    const committed = () =>
        tree.root.findAll((node) => (node.type as unknown) === View && node.props.style?.direction)[0].props.style
            .height as number;
    const Host = React.forwardRef((props: React.ComponentProps<typeof ScrollView>, handle) => {
        renders++;
        React.useImperativeHandle(handle, () => ({
            scrollTo: ({ y }: { y: number }) => writes.push({ committed: committed(), y }),
        }));
        return <ScrollView {...props} />;
    });
    act(() => {
        tree = TestRenderer.create(
            <LegendList
                data={data}
                estimatedItemSize={100}
                getFixedItemSize={size}
                keyExtractor={String}
                ListFooterComponent={Footer}
                recycleItems={recycleItems}
                ref={ref}
                renderItem={() => null}
                renderScrollComponent={(props) => <Host {...props} />}
            />,
        );
    });
    const host = () => tree.root.findByType(ScrollView).props;
    act(() => host().onLayout({ nativeEvent: { layout: { height: 800, width: 320 } } }));
    act(() => clock.advance(500));
    return {
        committed,
        footer: () =>
            tree.root
                .findAll((node) => (node.type as unknown) === View && Array.isArray(node.props.style))
                .map((node) => StyleSheet.flatten(node.props.style).top)[0],
        ref,
        renders: () => renders,
        scroll(y: number) {
            act(() =>
                host().onScroll({
                    nativeEvent: {
                        contentOffset: { x: 0, y },
                        contentSize: { height: committed(), width: 320 },
                        layoutMeasurement: { height: 800, width: 320 },
                    },
                }),
            );
        },
        unmount() {
            act(() => tree.unmount());
            clock.restore();
        },
        writes,
    };
}

test.each([
    [true, "ios"],
    [false, "ios"],
    [true, "android"],
    [false, "android"],
])("a new total commits at once without rendering the host or footer (recycled %p, %s)", (recycled, os) => {
    const list = mount(recycled, os);
    try {
        const renders = list.renders();
        const edges = footers;
        const { contentLength } = list.ref.current!.getState();
        for (let y = 100; y <= 20_000; y += 100) {
            list.scroll(y);
            const total = list.ref.current!.getState().contentLength;
            expect(list.committed()).toBe(total);
            expect(list.footer()).toBe(total);
        }
        expect(list.ref.current!.getState().contentLength).not.toBe(contentLength);
        expect(list.renders()).toBe(renders);
        expect(footers).toBe(edges);
    } finally {
        list.unmount();
    }
});

test("Android waits for a lagging extent without reading rows ahead of their layout", () => {
    Object.assign(Platform, { OS: "android" });
    const clock = installFakeClock();
    const enqueue = globalThis.queueMicrotask;
    const jobs: (() => void)[] = [];
    const ref = React.createRef<LegendListRef>();
    let tree!: ReactTestRenderer;
    const drain = () => act(() => jobs.splice(0).forEach((job) => job()));
    const Host = React.forwardRef((props: React.ComponentProps<typeof ScrollView>, handle) => {
        React.useImperativeHandle(handle, () => ({ scrollTo() {} }));
        return <ScrollView {...props} />;
    });
    globalThis.queueMicrotask = (job) => jobs.push(job);
    try {
        act(() => {
            tree = TestRenderer.create(
                <LegendList
                    data={data}
                    keyExtractor={String}
                    recycleItems
                    ref={ref}
                    renderItem={() => null}
                    renderScrollComponent={(props) => <Host {...props} />}
                />,
            );
        });
        const host = () => tree.root.findByType(ScrollView).props;
        act(() => host().onLayout({ nativeEvent: { layout: { height: 600, width: 320 } } }));
        drain();
        act(() => clock.advance(500));
        const total = () => ref.current!.getState().contentLength;
        const before = total();
        act(() => host().onContentSizeChange(320, before - 50));
        const row = tree.root.find(
            (node) => (node.type as unknown) === View && !!node.props.onLayout && node.props.style?.top === 0,
        ).props;
        row.ref({
            measure: (read: (x: number, y: number, width: number, height: number) => void) => read(0, 0, 320, 180),
        });
        act(() => row.onLayout({ nativeEvent: { layout: { height: 180, width: 320 } } }));
        act(() => void ref.current!.scrollToEnd({ animated: true }));
        expect(total()).toBe(before);
        drain();
        expect(total()).toBeGreaterThan(before);
    } finally {
        act(() => tree.unmount());
        globalThis.queueMicrotask = enqueue;
        clock.restore();
    }
});
