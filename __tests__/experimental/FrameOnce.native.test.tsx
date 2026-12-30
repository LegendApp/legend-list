import * as React from "react";
import { Animated, ScrollView } from "react-native";

import { Controls } from "@/experimental/Controls";
import { LegendList, type LegendListRef } from "@/experimental/react-native";
import { afterAll, afterEach, beforeAll, expect, spyOn, test } from "bun:test";
import { act } from "../helpers/testingLibrary";
import TestRenderer, { type ReactTestRenderer } from "../helpers/testRenderer";
import { installFakeClock } from "../helpers/webScrollHarness";

const commit = spyOn(Controls.prototype, "commit");
const animated: { interpolate?: unknown } = Animated.Value.prototype;
beforeAll(() => {
    // The shared mock has no interpolation, which pinned headers need.
    animated.interpolate = () => 0;
});
afterEach(() => commit.mockClear());
afterAll(() => {
    commit.mockRestore();
    delete animated.interpolate;
});

const data = Array.from({ length: 500 }, (_, i) => i);
const size = (item: number) => 60 + ((item * 37) % 80);

const never = new Promise(() => {});
function Suspend(): React.ReactNode {
    throw never;
}

function mount(recycleItems: boolean, sticky: boolean, follow = false) {
    const clock = installFakeClock();
    const ref = React.createRef<LegendListRef>();
    const writes: number[] = [];
    // A new handle on every render detaches the host while child layout effects run.
    const Host = React.forwardRef((props: React.ComponentProps<typeof ScrollView>, handle) => {
        React.useImperativeHandle(handle, () => ({ scrollTo: ({ y }: { y: number }) => writes.push(y) }));
        return <ScrollView {...props} />;
    });
    const element = (mode: "hidden" | "visible" = "visible") => (
        <React.Suspense fallback={null}>
            <LegendList
                data={data}
                estimatedItemSize={100}
                getFixedItemSize={size}
                keyExtractor={String}
                maintainScrollAtEnd={follow}
                onScroll={() => {}}
                recycleItems={recycleItems}
                ref={ref}
                renderItem={() => null}
                renderScrollComponent={(props) => <Host {...props} />}
                stickyHeaderIndices={sticky ? [0, 20, 40] : undefined}
            />
            {mode === "hidden" && <Suspend />}
        </React.Suspense>
    );
    let tree!: ReactTestRenderer;
    act(() => {
        tree = TestRenderer.create(element());
    });
    const host = () => tree.root.findByType(ScrollView).props;
    act(() => host().onLayout({ nativeEvent: { layout: { height: 800, width: 320 } } }));
    act(() => clock.advance(500));
    const event = (y: number) => ({
        nativeEvent: {
            contentOffset: { x: 0, y },
            contentSize: { height: ref.current!.getState().contentLength, width: 320 },
            layoutMeasurement: { height: 800, width: 320 },
        },
    });
    return {
        ref,
        render: (mode?: "hidden" | "visible") => tree.update(element(mode)),
        scroll: (y: number) => host().onScroll(event(y)),
        unmount() {
            act(() => tree.unmount());
            clock.restore();
        },
        writes,
    };
}

const cases = [
    [true, false],
    [true, true],
    [false, false],
    [false, true],
];

test.each(cases)("an unrelated render does not run a frame again (recycled %p, sticky %p)", (recycled, sticky) => {
    const list = mount(recycled, sticky);
    try {
        for (let y = 100; y <= 5000; y += 100) act(() => list.scroll(y));
        commit.mockClear();
        act(() => list.render());
        expect(commit).not.toHaveBeenCalled();
    } finally {
        list.unmount();
    }
});

test.each(cases)(
    "the list runs a frame it renders, with its host attached (recycled %p, sticky %p)",
    (recycled, sticky) => {
        const list = mount(recycled, sticky);
        try {
            for (const [index, first] of ["command", "render"].entries()) {
                for (let y = 100; y <= 5000; y += 100) act(() => list.scroll(y));
                const { length } = list.writes;
                const offset = 9000 + index * 3000;
                act(() => {
                    if (first === "render") list.render();
                    void list.ref.current!.scrollToOffset({ animated: false, offset });
                    if (first === "command") list.render();
                });
                expect(list.writes.slice(length)).toEqual([offset]);
            }
        } finally {
            list.unmount();
        }
    },
);

test.each(cases)("revealing a hidden list restores its end (recycled %p, sticky %p)", (recycled, sticky) => {
    const list = mount(recycled, sticky, true);
    try {
        const end = list.ref.current!.getState().contentLength - 800;
        for (let y = end - 2000; y <= end; y += 100) act(() => list.scroll(y));
        act(() => list.render());
        act(() => list.render("hidden"));
        const { length } = list.writes;
        act(() => list.render());
        // Rows found on the way refine the end.
        expect(list.writes.slice(length)).toEqual([list.ref.current!.getState().contentLength - 800]);
    } finally {
        list.unmount();
    }
});
