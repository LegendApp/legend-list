import { afterEach, beforeEach, expect, mock, test } from "bun:test";
import "../setup";

import * as React from "react";
import { Platform, type ScrollViewProps, StyleSheet, View, type ViewStyle } from "react-native";

import { LegendList } from "@legendapp/list/react-native";
import type { LegendListRef } from "../../src/types.react-native";
import { registerReanimatedModuleMock } from "../__mocks__/reanimated";
import TestRenderer, { act, type ReactTestRenderer } from "../helpers/testRenderer";
import { installFakeClock } from "../helpers/webScrollHarness";

type Insets = { bottom: number; left: number; right: number; top: number };
type KeyboardProps = Parameters<typeof import("../../src/integrations/keyboard").KeyboardAwareLegendList>[0];

const VIEWPORT = 700;
const ROW = 50;
const COMPOSER = 90;
const KEYBOARD = 300;

let surface!: ScrollViewProps & { onContentInsetChange(insets: Insets): void };
const writes: number[] = [];
let startKeyboard: (event: { height: number }) => void;
const Surface = React.forwardRef(function KeyboardSurface(props: typeof surface, ref) {
    surface = props;
    React.useImperativeHandle(ref, () => ({
        scrollTo({ y }: { y: number }) {
            writes.push(y);
        },
    }));
    return <View>{props.children}</View>;
});
const composer = { value: COMPOSER };

mock.module("react-native-keyboard-controller", () => ({
    KeyboardChatScrollView: Surface,
    KeyboardController: { dismiss: () => Promise.resolve(), state: () => ({ height: 0 }) },
    useKeyboardHandler: ({ onStart }: { onStart: typeof startKeyboard }) => {
        startKeyboard = onStart;
    },
}));
mock.module("@legendapp/list/reanimated", () => ({ AnimatedLegendList: LegendList }));

const system = Platform.OS;
let clock: ReturnType<typeof installFakeClock>;
let tree: ReactTestRenderer | undefined;

beforeEach(() => {
    registerReanimatedModuleMock({
        useSharedValue: <T,>(initial: T) => React.useRef({ value: initial }).current,
        View: (props: React.ComponentProps<typeof View>) => <View {...props} />,
    });
    clock = installFakeClock();
    composer.value = COMPOSER;
});

afterEach(() => {
    act(() => tree?.unmount());
    tree = undefined;
    clock.restore();
    Platform.OS = system;
});

function openChat(os: typeof Platform.OS, rows: number, props: Partial<KeyboardProps> = {}) {
    Platform.OS = os;
    const { KeyboardAwareLegendList } =
        require("../../src/integrations/keyboard") as typeof import("../../src/integrations/keyboard");
    const ref = React.createRef<LegendListRef>();
    const app = (next: Partial<KeyboardProps> = {}) => (
        <KeyboardAwareLegendList
            {...({
                alignItemsAtEnd: true,
                contentInsetEndAdjustment: composer,
                data: Array.from({ length: rows }, (_, i) => i),
                getFixedItemSize: () => ROW,
                initialScrollAtEnd: true,
                keyExtractor: String,
                maintainScrollAtEnd: true,
                recycleItems: true,
                renderItem: () => null,
                ...props,
                ...next,
            } as unknown as KeyboardProps)}
            ref={ref}
        />
    );
    act(() => {
        tree = TestRenderer.create(app());
    });
    const resize = (height: number) =>
        act(() => surface.onLayout!({ nativeEvent: { layout: { height, width: VIEWPORT } } } as never));
    resize(VIEWPORT);
    return {
        // What the keyboard controller reports: its padding covers the keyboard and the composer.
        inset: (bottom: number, right = 0) =>
            act(() => surface.onContentInsetChange({ bottom, left: 0, right, top: 0 })),
        layout: () => {
            const horizontal = !!props.horizontal;
            const styles = tree!.root
                .findAllByType(View)
                .map((view) => (StyleSheet.flatten(view.props.style) ?? {}) as ViewStyle);
            const layer = styles.find((style) => style.direction === "ltr")!;
            const extent = (horizontal ? layer.width : layer.height) as number;
            // Android places end-aligned rows up from the end of the layer.
            const starts = styles
                .filter(
                    (style) => style.position === "absolute" && (horizontal ? style.height : style.width) === "100%",
                )
                .map((style) =>
                    horizontal
                        ? (style.start as number)
                        : style.top === "100%"
                          ? extent + (style.marginTop as number)
                          : (style.top as number),
                );
            return { last: Math.max(...starts), total: ref.current!.getState().contentLength };
        },
        ref,
        resize,
        update: (next: Partial<KeyboardProps>) => act(() => tree!.update(app(next))),
    };
}

for (const os of ["ios", "android"] as const) {
    test(`${os} never lifts short rows on resize or during initial end placement`, () => {
        const { inset, layout, resize, ref } = openChat(os, 2, {
            keyboardLiftBehavior: "never",
            maintainScrollAtEnd: false,
        });
        inset(COMPOSER);
        act(() => clock.advance(100));
        writes.length = 0;
        startKeyboard({ height: KEYBOARD });
        inset(COMPOSER + KEYBOARD);
        act(() => clock.advance(100));
        expect(writes.filter((y) => y > 0)).toEqual([]);
        expect(ref.current!.getState().scroll).toBe(0);
        resize(VIEWPORT + 80);
        expect(layout().last).toBe(VIEWPORT + 80 - COMPOSER - ROW);
    });

    test(`${os} keeps short content in place while the keyboard scrolls it`, () => {
        const { inset, layout } = openChat(os, 2);
        inset(COMPOSER);
        const closed = { last: VIEWPORT - COMPOSER - ROW, total: VIEWPORT };
        expect(layout()).toEqual(closed);

        // The scroll range grows by the keyboard, but the rows don't move within the content.
        inset(COMPOSER + KEYBOARD);
        expect(layout()).toEqual({ last: closed.last, total: VIEWPORT + KEYBOARD });

        inset(COMPOSER);
        expect(layout()).toEqual(closed);
    });

    test.each([
        [COMPOSER, COMPOSER + 80],
        [COMPOSER + 80, COMPOSER],
    ])(`${os} leaves a composer resize from %d to %d over an open keyboard to the controller`, (before, after) => {
        const { inset, layout } = openChat(os, 2);
        composer.value = before;
        inset(before);
        inset(before + KEYBOARD);
        const last = VIEWPORT - before - ROW;
        expect(layout()).toEqual({ last, total: VIEWPORT + KEYBOARD });

        // The controller scrolls by the change, so only the scroll range follows it.
        composer.value = after;
        inset(after + KEYBOARD);
        expect(layout()).toEqual({ last, total: VIEWPORT + KEYBOARD + after - before });

        inset(after);
        expect(layout()).toEqual({ last: VIEWPORT - after - ROW, total: VIEWPORT });
    });

    test(`${os} takes padding for an inset the app reports itself`, () => {
        const { inset, layout, ref } = openChat(os, 2);
        inset(COMPOSER);
        inset(COMPOSER + KEYBOARD);
        act(() => ref.current!.reportContentInset({ bottom: 200 }));
        expect(layout()).toEqual({ last: VIEWPORT - 200 - ROW, total: VIEWPORT });
    });

    test(`${os} leaves content that fills the screen alone`, () => {
        const { inset, layout } = openChat(os, 40);
        inset(COMPOSER);
        expect(layout()).toEqual({ last: 39 * ROW, total: 40 * ROW + COMPOSER });
        inset(COMPOSER + KEYBOARD);
        expect(layout()).toEqual({ last: 39 * ROW, total: 40 * ROW + COMPOSER + KEYBOARD });
    });
}

test("a static iOS inset is not a keyboard lift", () => {
    const { inset, layout } = openChat("ios", 2, { contentInset: { bottom: 40, left: 0, right: 0, top: 0 } });
    inset(40 + COMPOSER);
    const last = VIEWPORT - 40 - COMPOSER - ROW;
    expect(layout()).toEqual({ last, total: VIEWPORT });
    inset(40 + COMPOSER + KEYBOARD);
    expect(layout()).toEqual({ last, total: VIEWPORT + KEYBOARD });
});

test("only the part of the keyboard above the anchored end space is a lift", () => {
    const LAST = 450;
    const SPACE = VIEWPORT - LAST;
    const { inset, layout } = openChat("ios", 2, {
        anchoredEndSpace: { anchorIndex: 1 },
        getFixedItemSize: (item: unknown) => (item ? LAST : ROW),
    } as never);
    inset(SPACE);
    inset(COMPOSER + KEYBOARD);
    expect(layout()).toEqual({ last: ROW, total: ROW + LAST + COMPOSER + KEYBOARD });
});

test("an anchored end space that opens behind the keyboard replaces the padding", () => {
    const { inset, layout, update } = openChat("ios", 2);
    inset(COMPOSER);
    inset(COMPOSER + KEYBOARD);
    // The controller reports the larger inset later.
    update({ anchoredEndSpace: { anchorIndex: 1 } } as never);
    expect(layout()).toEqual({ last: ROW, total: 2 * ROW + VIEWPORT - ROW });
});

test("rows settle above the keyboard when the anchored end space that absorbed it goes away", () => {
    const { inset, layout, update } = openChat("ios", 2, { anchoredEndSpace: { anchorIndex: 1 } } as never);
    // The space is taller than the keyboard and composer, so the controller never scrolls.
    inset(VIEWPORT - ROW);
    update({ anchoredEndSpace: undefined });
    inset(COMPOSER + KEYBOARD);
    expect(layout()).toEqual({ last: VIEWPORT - COMPOSER - KEYBOARD - ROW, total: VIEWPORT });
});

test("padding takes over from the scroll when the list resizes over an open keyboard", () => {
    const { inset, layout, resize } = openChat("ios", 2);
    inset(COMPOSER);
    inset(COMPOSER + KEYBOARD);
    resize(VIEWPORT + 80);
    expect(layout()).toEqual({ last: VIEWPORT + 80 - COMPOSER - KEYBOARD - ROW, total: VIEWPORT + 80 });
    resize(VIEWPORT);
    expect(layout()).toEqual({ last: VIEWPORT - COMPOSER - KEYBOARD - ROW, total: VIEWPORT });
    resize(VIEWPORT + 80);
    inset(COMPOSER);
    expect(layout()).toEqual({ last: VIEWPORT + 80 - COMPOSER - ROW, total: VIEWPORT + 80 });
    inset(COMPOSER + KEYBOARD);
    expect(layout()).toEqual({ last: VIEWPORT + 80 - COMPOSER - ROW, total: VIEWPORT + 80 + KEYBOARD });
});

test("a static inset beside a horizontal list is not a keyboard lift", () => {
    composer.value = 0;
    const { inset, layout } = openChat("ios", 2, {
        contentInset: { bottom: 0, left: 0, right: 20, top: 0 },
        horizontal: true,
    });
    const before = layout();
    inset(KEYBOARD, 20);
    expect(layout()).toEqual(before);
});
