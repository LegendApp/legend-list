import * as React from "react";
import { Platform, ScrollView, View } from "react-native";

import { LegendList } from "@/experimental/react-native";
import type { Handle } from "@/experimental/useViewport";
import { afterEach, beforeEach, expect, test } from "bun:test";
import { act } from "../helpers/testingLibrary";
import TestRenderer, { type ReactTestRenderer } from "../helpers/testRenderer";
import { installFakeClock } from "../helpers/webScrollHarness";

const system = Platform.OS;
let clock: ReturnType<typeof installFakeClock>;
let tree: ReactTestRenderer | undefined;

beforeEach(() => {
    clock = installFakeClock();
});

afterEach(() => {
    act(() => tree?.unmount());
    tree = undefined;
    clock.restore();
    Platform.OS = system;
});

const ROWS = 500;

function startFling(os: typeof Platform.OS, bottom: number, owner: "list" | "scroll") {
    Platform.OS = os;
    const ref = React.createRef<Handle>();
    const data = Array.from({ length: ROWS }, (_, i) => i);
    const app = (rows: number[]) => (
        <LegendList
            {...{ anchoredEndSpaceOwnerInternal: owner }}
            data={rows}
            drawDistance={250}
            estimatedItemSize={50}
            initialScrollIndex={100}
            keyExtractor={String}
            maintainVisibleContentPosition
            onScroll={() => {}}
            recycleItems
            ref={ref}
            renderItem={({ item }) => <View testID={String(item)} />}
        />
    );
    act(() => {
        tree = TestRenderer.create(app(data));
    });
    const host = tree!.root.findByType(ScrollView);
    host.props.ref.current = { scrollTo() {} };
    act(() => host.props.onLayout({ nativeEvent: { layout: { height: 400, width: 320, x: 0, y: 0 } } }));
    act(() => ref.current!.reportContentInset({ bottom }));
    act(() => clock.advance(600));
    const event = (y: number, height: number) => ({
        nativeEvent: {
            contentOffset: { x: 0, y },
            contentSize: { height, width: 320 },
            layoutMeasurement: { height: 400, width: 320 },
        },
    });
    const state = () => ref.current!.getState();
    expect(state().scroll).toBe(5000);
    expect(state().contentLength).toBe(25000 + bottom);
    act(() => host.props.onContentSizeChange(320, 25000));
    act(() => host.props.onScrollBeginDrag(event(5000, 25000)));
    act(() => host.props.onScrollEndDrag(event(5000, 25000)));
    act(() => host.props.onMomentumScrollBegin(event(5000, 25000)));
    const scroll = (y: number, height: number) => {
        act(() => host.props.onScroll(event(y, height)));
        return state().scroll;
    };
    expect(scroll(4900, 25000)).toBe(4900);
    return { data, ref, scroll, show: (rows: number[]) => act(() => tree!.update(app(rows))), state };
}

// UIKit insets and Android padding stay outside contentSize, while the list's total includes them.
for (const [os, bottom, owner] of [
    ["ios", 0, "list"],
    ["ios", 90, "list"],
    ["ios", 90, "scroll"],
    ["android", 0, "list"],
    ["android", 90, "list"],
    ["android", 90, "scroll"],
] as const) {
    test(`${os} follows a fling after a row above it grows with an end inset of ${bottom} (${owner})`, () => {
        const { ref, scroll, state } = startFling(os, bottom, owner);
        // Row 95 is above the screen. Growing by less than the inset must not make later events look old.
        act(() => ref.current!.setItemSize("95", { height: 80, width: 320 }));
        expect(state().contentLength).toBe(25030 + bottom);
        expect(state().scroll).toBe(4930);

        // An event sent before native mounts the taller row still has the old height and offset.
        expect(scroll(4899, 25000)).toBe(4930);
        // The first events for the new height carry the fling on.
        expect(scroll(4912, 25030)).toBe(4912);
        expect(scroll(4860, 25030)).toBe(4860);
    });

    test(`${os} follows a fling after an older row arrives with an end inset of ${bottom} (${owner})`, () => {
        const { data, scroll, show, state } = startFling(os, bottom, owner);
        show([-1, ...data]);
        expect(state().contentLength).toBe(25050 + bottom);
        expect(state().scroll).toBe(4950);
        expect(scroll(4890, 25000)).toBe(4950);
        for (let y = 4930; y > 4500; y -= 30) expect(scroll(y, 25050)).toBe(y);
    });
}
