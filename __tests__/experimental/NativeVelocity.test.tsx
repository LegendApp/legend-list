import * as React from "react";
import type { ScrollViewProps } from "react-native";

import { LegendList } from "@/experimental/react-native";
import type { Handle } from "@/experimental/useViewport";
import { expect, spyOn, test } from "bun:test";
import { act } from "../helpers/testingLibrary";
import TestRenderer, { type ReactTestRenderer } from "../helpers/testRenderer";

// A native host whose clock, scroll events and row measurements the test delivers one at a time.
function host() {
    let now = 1000;
    const timer = spyOn(performance, "now").mockImplementation(() => now);
    const ref = React.createRef<Handle>();
    const writes: number[] = [];
    let surface!: ScrollViewProps;
    const Host = React.forwardRef((props: ScrollViewProps, forwarded) => {
        surface = props;
        React.useImperativeHandle(forwarded, () => ({ scrollTo: ({ y }: { y: number }) => writes.push(y) }));
        return <>{props.children}</>;
    });
    let tree!: ReactTestRenderer;
    act(() => {
        tree = TestRenderer.create(
            <LegendList
                data={Array.from({ length: 200 }, (_, i) => i)}
                estimatedItemSize={100}
                keyExtractor={String}
                maintainVisibleContentPosition
                ref={ref}
                renderItem={() => null}
                renderScrollComponent={(props) => <Host {...props} />}
            />,
        );
    });
    act(() => surface.onLayout!({ nativeEvent: { layout: { height: 700, width: 320 } } } as never));
    const list = () => ref.current!;
    const scroll = (y: number, timestamp?: number) =>
        act(() =>
            surface.onScroll!({
                nativeEvent: {
                    contentOffset: { x: 0, y },
                    contentSize: { height: list().getState().contentLength, width: 320 },
                    layoutMeasurement: { height: 700, width: 320 },
                    timestamp,
                },
            } as never),
        );
    return {
        advance: (ms: number) => {
            now += ms;
        },
        drag: () => act(() => surface.onScrollBeginDrag?.({ nativeEvent: { contentOffset: { x: 0, y: 0 } } } as never)),
        list,
        measure: (index: number, height: number) =>
            act(() => list().setItemSize(String(index), { height, width: 320 })),
        restore: () => {
            act(() => tree.unmount());
            timer.mockRestore();
        },
        scroll,
        velocity: () => list().getState().scrollVelocity,
        writes,
    };
}

// Real motion of `step` px per 16 ms frame, under a finger.
function drag(h: ReturnType<typeof host>, from: number, step: number) {
    h.drag();
    for (let i = 0; i < 4; i++) {
        h.advance(16);
        h.scroll(from + i * step);
    }
    return from + 3 * step;
}

test.each([16, -16])("a row measured above a %ipx/frame drag moves the scroll without becoming velocity", (step) => {
    const h = host();
    try {
        const last = drag(h, 4000, step);
        expect(h.velocity()).toBeCloseTo(step / 16);
        // Row 30 sits near 3000, above the viewport. It measures 40 px taller 2 ms after the last event.
        h.advance(2);
        h.measure(30, 140);
        expect(h.list().getState().scroll).toBe(last + 40);
        expect(h.writes).toEqual([last + 40]);
        expect(h.velocity()).toBeCloseTo(step / 16);
        // Native reports the written correction plus the next frame of motion.
        h.advance(14);
        h.scroll(last + 40 + step);
        expect(h.velocity()).toBeCloseTo(step / 16);
    } finally {
        h.restore();
    }
});

test("rows measured below the viewport between scroll events keep the real speed", () => {
    const h = host();
    try {
        let y = drag(h, 4000, 128);
        for (let i = 0; i < 4; i++) {
            h.advance(8);
            // The bottom row on screen grows. Rows above it, and so the scroll, stay put.
            h.measure(h.list().getState().end, 137);
            expect(h.list().getState().scroll).toBe(y);
            expect(h.velocity()).toBeCloseTo(8);
            h.advance(8);
            y += 128;
            h.scroll(y);
            expect(h.velocity()).toBeCloseTo(8);
        }
        expect(h.writes).toEqual([]);
    } finally {
        h.restore();
    }
});

test("scroll events received together after a JS stall use their native emission times", () => {
    const h = host();
    try {
        h.drag();
        h.scroll(4000, 50000);
        h.advance(96);
        for (let i = 1; i <= 5; i++) h.scroll(4000 + 10 * i, 50000 + 16.7 * i);
        expect(h.list().getState().scroll).toBe(4050);
        expect(h.velocity()).toBeCloseTo(10 / 16.7);
    } finally {
        h.restore();
    }
});

test("batched native events weight emission intervals and fold sub-frame corrections into the latest offset", () => {
    const h = host();
    try {
        h.drag();
        h.scroll(100, 50000);
        h.advance(300);
        h.scroll(116, 50016);
        h.scroll(370, 50079);
        h.scroll(372, 50080);
        expect(h.velocity()).toBeCloseTo(2.738, 3);
        h.scroll(388, 50096);
        expect(h.velocity()).toBeCloseTo(2.068, 3);
        // The newest event spent 204 ms in the queue before JS saw it.
        h.advance(800);
        expect(h.velocity()).toBe(0);
    } finally {
        h.restore();
    }
});

test("a stopped drag expires without a new commit and a real reversal takes effect immediately", () => {
    const h = host();
    try {
        const y = drag(h, 4000, 16);
        h.advance(16);
        h.scroll(y - 32);
        expect(h.velocity()).toBeCloseTo(-2);
        h.advance(1001);
        expect(h.velocity()).toBe(0);
    } finally {
        h.restore();
    }
});

test("an out-of-order scroll cannot replace rows that are already on screen", () => {
    const h = host();
    try {
        h.scroll(15200, 110);
        const { start, end } = h.list().getState();
        h.scroll(400, 105);
        expect(h.list().getState()).toMatchObject({ end, scroll: 15200, start });
        // Two Android samples can have the same millisecond timestamp.
        h.scroll(15100, 110);
        expect(h.list().getState().scroll).toBe(15100);
        h.scroll(15000);
        expect(h.list().getState().scroll).toBe(15000);
        h.scroll(14900, 112);
        expect(h.list().getState().scroll).toBe(14900);
    } finally {
        h.restore();
    }
});
