import * as React from "react";
import { Platform, ScrollView, View } from "react-native";

import { LegendList } from "@/experimental/react-native";
import type { Handle } from "@/experimental/useViewport";
import type { SynchronousScrollControllerProps } from "@/types.react-native";
import { expect, test } from "bun:test";
import { act } from "../helpers/testingLibrary";
import TestRenderer, { type ReactTestRenderer } from "../helpers/testRenderer";
import { installFakeClock } from "../helpers/webScrollHarness";

for (const os of ["android", "ios"] as const) {
    test.each(["stationary window", "queued window", "momentum end", "scroll event"] as const)(
        `${os} keeps the fling position when a row above it grows (%s)`,
        (action) => {
            const clock = installFakeClock();
            const previous = Platform.OS;
            Platform.OS = os;
            const ref = React.createRef<Handle>();
            const writes: number[] = [];
            let controller!: SynchronousScrollControllerProps;
            let tree!: ReactTestRenderer;
            function Controller(props: SynchronousScrollControllerProps) {
                controller = props;
                return null;
            }
            try {
                const live = action === "scroll event";
                const data = Array.from({ length: 500 }, (_, i) => i);
                act(() => {
                    tree = TestRenderer.create(
                        <LegendList
                            data={data}
                            drawDistance={50}
                            estimatedItemSize={50}
                            getFixedItemSize={(item) => (item === 93 ? 170 : 50)}
                            initialScrollIndex={100}
                            keyExtractor={String}
                            onScroll={live ? () => {} : undefined}
                            recycleItems
                            ref={ref}
                            renderItem={({ item }) => <View testID={String(item)} />}
                            synchronous={{ getController: () => Controller }}
                        />,
                    );
                });
                const host = tree.root.findByType(ScrollView);

                const fake = { scrollTo: ({ y }: { y: number }) => writes.push(y) };
                host.props.ref.current = fake;
                act(() => host.props.onLayout({ nativeEvent: { layout: { height: 400, width: 320, x: 0, y: 0 } } }));
                act(() => clock.advance(600));
                const state = () => ref.current!.getState();
                const pos = state().scroll;
                expect(pos).toBe(5000);
                const sample = (y: number) => ({
                    nativeEvent: {
                        contentOffset: { x: 0, y },
                        contentSize: { height: 25000, width: 320 },
                        layoutMeasurement: { height: 400, width: 320 },
                    },
                });
                const event = sample(pos);
                act(() => host.props.onScrollBeginDrag(event));
                act(() => host.props.onScrollEndDrag(event));
                act(() => host.props.onMomentumScrollBegin(event));
                writes.length = 0;
                expect(controller.suppressScrollEvents).toBe(!live);
                const report = (at: number, content: number, before = 150) =>
                    controller.onWindow!({
                        after: 100,
                        before,
                        content,
                        currentOffset: at,
                        offset: at,
                        speed: -1,
                        viewport: 400,
                    });
                act(() => report(4900, 25000));
                expect(state().sizeAtIndex(93)).toBeUndefined();

                // Extending the window reveals row 93 above the screen. It is 120 points taller than expected.
                const stationary = action === "stationary window";
                act(() => {
                    if (stationary) return report(4900, 25000, 320);
                    report(4800, 25000);
                    // Another event can reach JS before Fabric mounts the shifted rows.
                    if (action === "momentum end") host.props.onMomentumScrollEnd(sample(4790));
                    if (action === "scroll event") host.props.onScroll(sample(4780));
                    if (action === "queued window") report(4790, 25000);
                });
                expect(state().contentLength).toBe(25120);
                // A live scroll event advances the offset. A duplicate window or momentum end cannot undo the shift.
                expect(state().scroll).toBe((stationary ? 4900 : live ? 4780 : 4800) + 120);
                // Native places the row at the live position. A scrollTo would cancel the fling.
                expect(writes).toEqual([]);
                if (action !== "queued window") return;
                // A pending event can include another small height change, still prior to the correction.
                act(() => report(4770, 25010));
                expect(state().scroll).toBe(4920);
                act(() => report(4860, 25120));
                expect(state().scroll).toBe(4860);
                expect(writes).toEqual([]);
            } finally {
                act(() => tree?.unmount());
                clock.restore();
                Platform.OS = previous;
            }
        },
    );
}
