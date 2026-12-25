import * as React from "react";
import { Platform } from "react-native";

import { LegendList } from "@/experimental/react-native";
import type { SynchronousScrollControllerProps } from "@/types.react-native";
import { afterEach, expect, test } from "bun:test";
import { act } from "../helpers/testingLibrary";
import TestRenderer from "../helpers/testRenderer";

const saved = Platform.OS;
afterEach(() => {
    Object.assign(Platform, { OS: saved });
});

const height = 400;

// UIKit applies a scroll command a frame after React sends it. Until then a live read returns the offset from before.
function mount(props: object = {}) {
    Object.assign(Platform, { OS: "ios" });
    const ref = React.createRef<any>();
    const sizes = new Map<number, number>();
    const host = { offset: 0, writes: [] as number[] };
    let surface: any;
    let controller!: SynchronousScrollControllerProps;
    let tree: any;
    const Host = React.forwardRef((next: any, forwarded) => {
        surface = next;
        React.useImperativeHandle(forwarded, () => ({ scrollTo: ({ y }: { y: number }) => host.writes.push(y) }));
        return next.children;
    });
    function Controller(next: SynchronousScrollControllerProps) {
        React.useLayoutEffect(() => {
            controller = next;
            if (next.readOffsetRef) next.readOffsetRef.current = () => host.offset;
        });
        return null;
    }
    const synchronous = { getController: () => Controller };
    act(() => {
        tree = TestRenderer.create(
            <LegendList
                data={Array.from({ length: 1000 }, (_, index) => index)}
                drawDistance={250}
                estimatedItemSize={50}
                keyExtractor={String}
                recycleItems
                ref={ref}
                renderItem={() => null}
                renderScrollComponent={(next: any) => <Host {...next} />}
                synchronous={synchronous}
                {...props}
            />,
        );
    });
    const state = () => ref.current.getState();
    const mounted = (): number[] =>
        tree.root
            .findAll(
                (node: any) =>
                    typeof node.type === "string" && /^legend-list-sync-row:\d+/.test(node.props.nativeID ?? ""),
            )
            .map((node: any) => Number(node.props.nativeID.split(":")[1]));
    const measure = () => {
        for (;;) {
            const missing = mounted().filter((index) => state().sizeAtIndex(index) === undefined);
            if (!missing.length) return;
            for (const index of missing)
                act(() => ref.current.setItemSize(String(index), { height: sizes.get(index) ?? 50, width: 320 }));
        }
    };
    const scroll = (offset: number) => {
        host.offset = offset;
        act(() =>
            surface.onScroll?.({
                nativeEvent: {
                    contentOffset: { y: offset },
                    contentSize: { height: state().contentLength },
                    layoutMeasurement: { height },
                },
            }),
        );
    };
    act(() => surface.onLayout({ nativeEvent: { layout: { height, width: 320 } } }));
    measure();
    return {
        get controller() {
            return controller;
        },
        covered() {
            const end = host.offset + height;
            let bottom = host.offset;
            for (const index of mounted().sort((a, b) => a - b)) {
                const top = state().positionAtIndex(index);
                if (top <= bottom) bottom = Math.max(bottom, top + state().sizeAtIndex(index));
            }
            return bottom >= end;
        },
        host,
        measure,
        mounted,
        resize: (index: number, size: number) =>
            act(() => ref.current.setItemSize(String(index), { height: size, width: 320 })),
        scroll,
        sizes,
        state,
        unmount: () => act(() => tree.unmount()),
    };
}

for (const report of ["a measurement", "a window"])
    test(`${report} that arrives before a scroll write lands leaves the destination covered`, () => {
        const list = mount({ onScroll: () => {} });
        try {
            list.sizes.set(58, 2050);
            for (let y = 200; y <= 5000; y += 200) {
                list.scroll(y);
                list.measure();
            }
            list.host.writes.length = 0;
            // A row above the screen collapses by several screens. The rows on screen stay where they are.
            list.resize(58, 50);
            expect(list.host.writes).toEqual([3000]);
            const last = Math.max(...list.mounted());
            if (report === "a measurement") {
                list.resize(last, 51);
                // The destination is mounted before the write lands.
                for (let index = 59; index < 67; index++) expect(list.mounted()).toContain(index);
            } else
                act(() =>
                    list.controller.onWindow!({
                        after: 250,
                        before: 250,
                        content: 50_000,
                        currentOffset: 5000,
                        offset: 5000,
                        speed: 0,
                        viewport: height,
                    }),
                );
            list.measure();
            list.scroll(list.host.writes.at(-1)!);
            list.measure();
            expect(list.state().scroll).toBe(3000);
            expect(list.covered()).toBe(true);
        } finally {
            list.unmount();
        }
    });
