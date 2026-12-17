import { beforeEach, expect, mock, test } from "bun:test";
import "../setup";
import * as React from "react";
import { Platform, ScrollView, Text, View } from "react-native";

import * as candidate from "@/experimental/react-native";
import type { LegendListRef } from "@/types.base";
import { registerReanimatedModuleMock } from "../__mocks__/reanimated";
import TestRenderer, { act, type ReactTestRenderer } from "../helpers/testRenderer";

function install() {
    mock.module("@legendapp/list/react-native", () => ({ ...candidate }));
    registerReanimatedModuleMock({ ScrollView, useAnimatedRef: () => React.useRef(null), View });
    mock.module("react-native-keyboard-controller", () => ({
        KeyboardChatScrollView: ScrollView,
        KeyboardController: { dismiss: async () => {}, state: () => ({ height: 0 }) },
        useKeyboardHandler: () => {},
    }));
}
install();
beforeEach(install);
const reanimated = await import("../../src/integrations/reanimated?independent");
mock.module("@legendapp/list/reanimated", () => reanimated);
const animated = await import("../../src/integrations/animated?independent");
const keyboard = await import("../../src/integrations/keyboard?independent");
const legacy = await import("../../src/integrations/keyboard-legacy?independent");
const sections = await import("../../src/section-list/SectionList?independent");
const data = Array.from({ length: 100 }, (_, i) => String(i));

const variants: Record<string, React.ElementType> = {
    Animated: animated.AnimatedLegendList,
    KeyboardAvoiding: legacy.KeyboardAvoidingLegendList,
    KeyboardAware: keyboard.KeyboardAwareLegendList,
    Reanimated: reanimated.AnimatedLegendList,
    Sections: sections.SectionList,
};
for (const [name, List] of Object.entries(variants)) {
    test(`${name} binds the independent ref and moves its mounted window`, () => {
        const ref = React.createRef<LegendListRef>();
        let tree!: ReactTestRenderer;
        const props = name === "Sections" ? { sections: [{ data, key: "items" }] } : { data };
        try {
            act(() => {
                tree = TestRenderer.create(
                    <List
                        {...props}
                        drawDistance={50}
                        estimatedItemSize={50}
                        getFixedItemSize={() => 50}
                        itemLayoutAnimation={name === "Reanimated" ? {} : undefined}
                        ref={ref}
                        renderItem={({ item }: { item: string }) => <Text>{item}</Text>}
                    />,
                );
            });
            expect(tree.root.findAllByType(candidate.LegendList)).toHaveLength(1);
            act(() =>
                tree.root
                    .findByType(ScrollView)
                    .props.onLayout({ nativeEvent: { layout: { height: 200, width: 320, x: 0, y: 0 } } }),
            );
            expect(ref.current?.getState().scrollLength).toBe(200);
            act(() => {
                void ref.current!.scrollToOffset({ animated: false, offset: 1500 });
            });
            const state = ref.current!.getState();
            expect(state.scroll).toBe(1500);
            expect(state.start).toBe(30);
            const labels = tree.root.findAllByType(Text).map((node) => node.props.children);
            expect(labels.some((value) => Number(value) >= 29)).toBe(true);
            expect(labels).not.toContain("0");
        } finally {
            act(() => tree?.unmount());
        }
    });
}

test("mounts the estimated native window immediately and forwards host props without list data", () => {
    const ref = React.createRef<LegendListRef>();
    let gestures = 0;
    let tree!: ReactTestRenderer;
    try {
        act(() => {
            tree = TestRenderer.create(
                <candidate.LegendList
                    accessibilityLabel="Results"
                    data={data}
                    drawDistance={0}
                    estimatedItemSize={50}
                    estimatedListSize={{ height: 175, width: 320 }}
                    initialScrollIndex={10}
                    onUserScroll={() => gestures++}
                    ref={ref}
                    renderItem={({ item }) => <Text>{item}</Text>}
                    showImmediately
                />,
            );
        });
        expect(tree.root.findAllByType(Text).map((node) => node.props.children)).toEqual(["10", "11", "12", "13"]);
        const host = tree.root.findByType(ScrollView);
        expect(host.props.accessibilityLabel).toBe("Results");
        expect(host.props.data).toBeUndefined();
        expect(host.props.initialScrollIndex).toBeUndefined();
        act(() => {
            host.props.onScrollBeginDrag({});
            host.props.onScroll({ nativeEvent: { contentOffset: { y: 580 } } });
            host.props.onScrollEndDrag({});
            host.props.onMomentumScrollBegin({});
            host.props.onScroll({ nativeEvent: { contentOffset: { y: 640 } } });
            host.props.onMomentumScrollEnd({});
        });
        expect(gestures).toBe(1);
        act(() => {
            void ref.current?.scrollToOffset({ animated: false, offset: 800 });
        });
        expect(gestures).toBe(1);
    } finally {
        act(() => tree?.unmount());
    }
});

test("Reanimated uses native momentum without allocating a synthetic Android callback", () => {
    const saved = Platform.OS;
    let tree!: ReactTestRenderer;
    Object.assign(Platform, { OS: "android" });
    const handler = {
        workletEventHandler: {
            eventNames: ["onScroll", "onMomentumScrollBegin", "onMomentumScrollEnd"],
            worklet: () => {},
        },
    };
    try {
        act(() => {
            tree = TestRenderer.create(
                <reanimated.AnimatedLegendList data={data} onScroll={handler as never} renderItem={() => null} />,
            );
        });
        const list = tree.root.findByType(candidate.LegendList);
        expect(list.props.onProgrammaticMomentumInternal).toBeUndefined();
    } finally {
        act(() => tree?.unmount());
        Object.assign(Platform, { OS: saved });
    }
});

test("Reanimated skips item layout transitions only in the render that applies a scroll correction", async () => {
    const ref = React.createRef<LegendListRef>();
    const transition = { duration: 200 };
    let tree!: ReactTestRenderer;
    const rows = () =>
        new Map(
            tree.root
                .findAll((node) => node.type === View && "layout" in node.props)
                .map((node) => [node.findByType(Text).props.children as string, node.props.layout]),
        );
    try {
        act(() => {
            tree = TestRenderer.create(
                <reanimated.AnimatedLegendList
                    data={data}
                    drawDistance={100}
                    estimatedItemSize={50}
                    itemLayoutAnimation={transition as never}
                    keyExtractor={(item: string) => item}
                    recycleItems
                    ref={ref}
                    renderItem={({ item }: { item: string }) => <Text>{item}</Text>}
                />,
            );
        });
        const host = () => tree.root.findByType(ScrollView).props;
        act(() => host().onLayout({ nativeEvent: { layout: { height: 200, width: 320, x: 0, y: 0 } } }));
        act(() => {
            void ref.current!.scrollToOffset({ animated: false, offset: 600 });
        });
        // The acknowledged jump settles on the next frame.
        await act(async () => {
            host().onScroll({ nativeEvent: { contentOffset: { x: 0, y: 600 } } });
            await new Promise((resolve) => setTimeout(resolve, 20));
        });
        expect(ref.current!.getState().scroll).toBe(600);
        for (let i = 0; i < 30; i++) act(() => ref.current!.setItemSize(String(i), { height: 50, width: 320 }));
        // Growing a row above the anchor moves every mounted row and corrects the scroll by the same amount.
        act(() => ref.current!.setItemSize("5", { height: 150, width: 320 }));
        expect(ref.current!.getState().scroll).toBe(700);
        expect(rows().get("13")).toBeUndefined();
        expect(rows().get("16")).toBeUndefined();
        // A row below the anchor moves only its followers and keeps the scroll position.
        act(() => ref.current!.setItemSize("14", { height: 80, width: 320 }));
        expect(ref.current!.getState().scroll).toBe(700);
        expect(rows().get("16")).toBe(transition);
    } finally {
        act(() => tree?.unmount());
    }
});
