import { beforeEach, expect, mock, test } from "bun:test";
import "../setup";
import * as React from "react";
import { ScrollView, Text, View } from "react-native";

import * as candidate from "@/experimental/LegendList.native";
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
