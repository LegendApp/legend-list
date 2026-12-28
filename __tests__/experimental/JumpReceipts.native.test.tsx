import * as React from "react";
import { PixelRatio, Platform } from "react-native";

import { LegendList } from "@/experimental/react-native";
import type { LegendListRef } from "@/experimental/types";
import { afterEach, describe, expect, test } from "bun:test";
import { act } from "../helpers/testingLibrary";
import TestRenderer from "../helpers/testRenderer";
import { installFakeClock } from "../helpers/webScrollHarness";

const VIEWPORT = 300;
let close: (() => void) | undefined;
afterEach(() => {
    close?.();
    close = undefined;
});

// Rows start at an estimated 50 and measure when a test says so. Receipts arrive only from `scroll`.
function open(os: string, { ratio = 1, count = 100 } = {}) {
    const saved = { get: PixelRatio.get, os: Platform.OS };
    Object.assign(Platform, { OS: os });
    PixelRatio.get = () => ratio;
    const clock = installFakeClock();
    const ref = React.createRef<LegendListRef>();
    const writes: number[] = [];
    let surface: any;
    const Host = React.forwardRef((props: any, forwarded) => {
        surface = props;
        React.useImperativeHandle(forwarded, () => ({ scrollTo: ({ y }: { y: number }) => writes.push(y) }));
        return null;
    });
    const app = (length: number) => (
        <LegendList
            data={Array.from({ length }, (_, index) => index)}
            estimatedItemSize={50}
            keyExtractor={String}
            ref={ref}
            renderItem={() => null}
            renderScrollComponent={(props: any) => <Host {...props} />}
        />
    );
    let tree!: TestRenderer.ReactTestRenderer;
    act(() => {
        tree = TestRenderer.create(app(count));
    });
    act(() => surface.onLayout({ nativeEvent: { layout: { height: VIEWPORT, width: 300 } } }));
    close = () => {
        act(() => tree.unmount());
        clock.restore();
        PixelRatio.get = saved.get;
        Object.assign(Platform, { OS: saved.os });
    };
    const list = {
        clock,
        drag(name: string, y: number) {
            const nativeEvent = { contentOffset: { y }, contentSize: { height: list.total() } };
            act(() => surface[name]({ nativeEvent }));
        },
        end: () => list.total() - VIEWPORT,
        frames: () => act(() => clock.advance(32)),
        // Fabric reports the committed content size before it applies the write that needed it.
        mount: () => {
            act(() => surface.onContentSizeChange(300, list.total()));
            act(() => clock.advance(32));
        },
        ref,
        resize: (length: number) => act(() => tree.update(app(length))),
        scroll(y: number, extent = list.total()) {
            const nativeEvent = {
                contentOffset: { y },
                contentSize: { height: extent },
                layoutMeasurement: { height: VIEWPORT },
            };
            act(() => surface.onScroll({ nativeEvent }));
        },
        size: (index: number, height: number) =>
            act(() => ref.current!.setItemSize(String(index), { height, width: 300 })),
        state: () => ref.current!.getState(),
        toEnd: () => act(() => void ref.current!.scrollToEnd({ animated: false })),
        toIndex: (index: number) => act(() => void ref.current!.scrollToIndex({ animated: false, index })),
        total: () => ref.current!.getState().contentLength,
        writes,
    };
    list.mount();
    return list;
}

function expectAtEnd(list: ReturnType<typeof open>) {
    expect(list.writes.at(-1)).toBe(list.end());
    list.scroll(list.end());
    list.frames();
    expect(list.state().scroll).toBe(list.end());
    const { data, endBuffered, startBuffered } = list.state();
    expect(endBuffered).toBe(data.length - 1);
    expect(list.state().positionAtIndex(startBuffered)).toBeLessThanOrEqual(list.end());
}

function startFling(list: ReturnType<typeof open>, y: number) {
    list.drag("onScrollBeginDrag", y - 40);
    list.scroll(y - 20);
    list.scroll(y);
    list.drag("onScrollEndDrag", y);
    list.drag("onMomentumScrollBegin", y);
}

describe.each(["ios", "android", "macos"])("jump receipts on %s", (os) => {
    test("reaches the end when the first receipt has the previous content size", () => {
        const list = open(os);
        list.scroll(200);
        list.toEnd();
        const previous = list.total();
        const first = list.writes.at(-1)!;
        list.size(99, 90);
        list.scroll(first, previous);
        list.mount();
        list.size(98, 90);
        list.mount();
        expect(list.end()).toBe(first + 80);
        expectAtEnd(list);
    });

    test.each([1, 2.625])("reaches the end when a fling reports before the first receipt at %sx", (ratio) => {
        const list = open(os, { ratio });
        const px = (y: number) => Math.round(y * ratio) / ratio;
        startFling(list, px(200.3));
        list.toEnd();
        list.scroll(px(230.4));
        list.scroll(px(251.7));
        list.size(99, 90);
        list.mount();
        expectAtEnd(list);
    });

    test("keeps the winning jump when the old position arrives after a superseded receipt", () => {
        const list = open(os);
        list.scroll(200);
        list.toIndex(40);
        const superseded = list.writes.at(-1)!;
        list.toEnd();
        list.scroll(superseded);
        list.scroll(200);
        list.size(99, 90);
        list.mount();
        expectAtEnd(list);
    });

    test("reaches a new end when the previous end is reported after an append", () => {
        const list = open(os);
        list.toEnd();
        list.scroll(list.end());
        list.frames();
        const end = list.end();
        const previous = list.total();
        list.resize(103);
        list.toEnd();
        list.scroll(end, previous);
        list.mount();
        list.size(102, 90);
        list.mount();
        expectAtEnd(list);
    });

    test("keeps an index destination while rows above it resize", () => {
        const list = open(os);
        startFling(list, 200);
        list.toIndex(50);
        const previous = list.total();
        list.scroll(235);
        list.size(49, 90);
        list.size(50, 20);
        list.scroll(list.writes[0], previous);
        list.mount();
        expect(list.state().positionAtIndex(50)).toBe(2540);
        expect(list.writes.at(-1)).toBe(2540);
        list.scroll(2540);
        list.frames();
        expect(list.state().scroll).toBe(2540);
    });

    test.each(["start", "end"])("a report before React commits a seek to the %s doesn't cancel it", (edge) => {
        const list = open(os);
        startFling(list, 2000);
        const goal = edge === "end" ? list.end() : 0;
        act(() => {
            void list.ref.current!.scrollToOffset({ animated: false, offset: goal });
            list.scroll(2030);
        });
        expect(list.writes).toEqual([goal]);
        list.scroll(2030);
        list.scroll(goal);
        list.frames();
        expect(list.state().scroll).toBe(goal);
    });

    test("ignores the last fling report when it repeats after a superseded receipt", () => {
        const list = open(os);
        startFling(list, 200);
        list.toIndex(40);
        list.scroll(235);
        list.drag("onMomentumScrollEnd", 235);
        const superseded = list.writes.at(-1)!;
        list.toEnd();
        list.scroll(superseded);
        list.scroll(235);
        list.size(99, 90);
        list.mount();
        expectAtEnd(list);
    });

    test("settles where native last reported when the write never arrives", () => {
        const list = open(os);
        startFling(list, 200);
        list.toEnd();
        list.scroll(700);
        act(() => list.clock.advance(1600));
        expect(list.state().scroll).toBe(700);
        const { endBuffered, startBuffered } = list.state();
        expect(startBuffered * 50).toBeLessThanOrEqual(700);
        expect((endBuffered + 1) * 50).toBeGreaterThanOrEqual(1000);
    });

    test("settles on an earlier landing when native only repeats it after the last write", () => {
        const list = open(os);
        list.toEnd();
        const first = list.end();
        list.scroll(first);
        list.size(99, 90);
        list.mount();
        expect(list.writes.at(-1)).not.toBe(first);
        list.scroll(first);
        act(() => list.clock.advance(600));
        expect(list.state().scroll).toBe(first);
    });

    test("settles on the destination when native reports nothing", async () => {
        const list = open(os);
        list.scroll(200);
        let settled = false;
        act(() => {
            void list.ref.current!.scrollToEnd({ animated: false }).then(() => {
                settled = true;
            });
        });
        act(() => list.clock.advance(1600));
        await Promise.resolve();
        expect(settled).toBe(true);
        expect(list.state().scroll).toBe(list.end());
    });

    test("a drag before the first receipt keeps the reader's position", () => {
        const list = open(os);
        list.scroll(200);
        list.toEnd();
        const writes = list.writes.length;
        list.drag("onScrollBeginDrag", 200);
        list.scroll(180);
        list.size(99, 90);
        list.mount();
        expect(list.state().scroll).toBe(180);
        expect(list.writes).toHaveLength(writes);
    });

    test.each(["swipe", "wheel"])("a %s right after landing isn't pulled back by late measurements", (kind) => {
        const list = open(os);
        list.scroll(200);
        list.toEnd();
        const end = list.end();
        list.scroll(end);
        const writes = list.writes.length;
        if (kind === "swipe") list.drag("onScrollBeginDrag", end);
        list.scroll(end - 60);
        list.size(99, 90);
        list.mount();
        expect(list.state().scroll).toBe(end - 60);
        expect(list.writes).toHaveLength(writes);
    });

    test("a move away from both the start and the destination is the reader's", () => {
        const list = open(os);
        list.scroll(200);
        list.toEnd();
        const writes = list.writes.length;
        list.scroll(1500);
        list.size(99, 90);
        list.mount();
        expect(list.state().scroll).toBe(1500);
        expect(list.writes).toHaveLength(writes);
    });

    test("keeps landing when the starting offset repeats after the receipt", () => {
        const list = open(os);
        list.scroll(200);
        list.toEnd();
        const end = list.end();
        list.scroll(end);
        list.scroll(200);
        list.scroll(end);
        list.size(99, 90);
        list.mount();
        expectAtEnd(list);
    });

    test.each([0, 1])("settles on the destination after a late report of an earlier write (%s)", (repeats) => {
        const list = open(os);
        list.toEnd();
        const first = list.end();
        // Every row at the end measures before the first receipt, so the jump finishes on the next frame.
        for (let index = 80; index < 100; index++) list.size(index, 51);
        list.mount();
        const end = list.end();
        expect(end).not.toBe(first);
        expect(list.writes.at(-1)).toBe(end);
        list.scroll(first);
        list.scroll(end);
        list.scroll(first);
        for (let i = 0; i < repeats; i++) list.scroll(end);
        list.frames();
        expect(list.state().scroll).toBe(end);
    });

    test("a seek to the start lands after the fling it interrupts reports", () => {
        const list = open(os);
        startFling(list, 2000);
        act(() => void list.ref.current!.scrollToOffset({ animated: false, offset: 0 }));
        list.scroll(2030);
        list.scroll(2050);
        expect(list.writes.at(-1)).toBe(0);
        list.scroll(0);
        list.frames();
        expect(list.state().scroll).toBe(0);
    });

    // Native snaps a command to a physical pixel and reports nothing when that pixel is already showing.
    test("a jump to the pixel already showing settles without a receipt", async () => {
        const list = open(os, { ratio: 3 });
        list.scroll(2500);
        let settled = false;
        act(() => {
            void list.ref.current!.scrollToOffset({ animated: false, offset: 2500.000086 }).then(() => {
                settled = true;
            });
        });
        list.frames();
        await Promise.resolve();
        expect(settled).toBe(true);
    });

    test("a jump to the next pixel waits for its receipt", async () => {
        const list = open(os, { ratio: 3 });
        list.scroll(2500);
        const offset = 2500 + 1 / 3;
        let settled = false;
        act(() => {
            void list.ref.current!.scrollToOffset({ animated: false, offset }).then(() => {
                settled = true;
            });
        });
        list.frames();
        await Promise.resolve();
        expect(list.writes.at(-1)).toBe(offset);
        expect(settled).toBe(false);
        list.scroll(offset);
        list.frames();
        await Promise.resolve();
        expect(settled).toBe(true);
        expect(list.state().scroll).toBe(offset);
    });
});
