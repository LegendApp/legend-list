import * as React from "react";
import { Animated, type ScrollViewProps, View } from "react-native";

import { LegendList } from "@/experimental/LegendList.native";
import { pinAt, stickyShift } from "@/experimental/nativeSticky";
import type { SynchronousScrollAdapter } from "@/types.base";
import { afterAll, beforeAll, expect, mock, spyOn, test } from "bun:test";
import { act } from "../helpers/testingLibrary";
import TestRenderer, { type ReactTestRenderer } from "../helpers/testRenderer";
import { installFakeClock } from "../helpers/webScrollHarness";

type Curve = {
    inputRange: number[];
    outputRange: number[];
    extrapolateLeft?: string;
    extrapolateRight?: string;
};

// The native mock only stores values. Evaluate piecewise header curves here.
const animated = Animated.Value.prototype;
const originalCurve = Object.getOwnPropertyDescriptor(animated, "interpolate");
beforeAll(() => {
    Object.defineProperty(animated, "interpolate", {
        configurable: true,
        value(this: { getValue: () => number }, curve: Curve) {
            const evaluate = (raw: number) => {
                const { inputRange: x, outputRange: y } = curve;
                if (raw <= x[0]) return curve.extrapolateLeft === "clamp" ? y[0] : y[0] + raw - x[0];
                if (raw >= x.at(-1)!)
                    return curve.extrapolateRight === "clamp" ? y.at(-1)! : y.at(-1)! + raw - x.at(-1)!;
                const i = x.findIndex((v, n) => raw >= v && raw < x[n + 1]);
                return y[i] + ((y[i + 1] - y[i]) * (raw - x[i])) / (x[i + 1] - x[i]);
            };
            return { at: () => evaluate(this.getValue()), curve, evaluate };
        },
    });
});
afterAll(() => {
    if (originalCurve) Object.defineProperty(animated, "interpolate", originalCurve);
    else Reflect.deleteProperty(animated, "interpolate");
});

type Driver = Animated.Value & { __onAnimatedValueUpdateReceived?: (value: number) => void };

function mountList(props: Partial<React.ComponentProps<typeof LegendList>> = {}) {
    const clock = installFakeClock();
    const api = Animated as typeof Animated & {
        attachNativeEvent: (
            node: unknown,
            name: string,
            config: { nativeEvent: { contentOffset: Record<string, Driver> } }[],
        ) => { detach(): void };
    };
    const attach = spyOn(api, "attachNativeEvent");
    attach.mockImplementation(() => ({ detach() {} }));
    const writes: number[] = [];
    let renders = 0;
    let surface!: ScrollViewProps;
    const Host = React.forwardRef((p: ScrollViewProps, forwarded) => {
        renders++;
        surface = p;
        React.useImperativeHandle(forwarded, () => ({
            getScrollableNode: () => 1,
            scrollTo: ({ y }: { y: number }) => writes.push(y),
        }));
        return <View>{p.children}</View>;
    });
    let tree!: ReactTestRenderer;
    const app = (extra: typeof props) => (
        <LegendList
            data={Array.from({ length: 50 }, (_, i) => i)}
            estimatedItemSize={50}
            keyExtractor={String}
            recycleItems
            renderItem={() => null}
            renderScrollComponent={(p) => <Host {...p} />}
            stickyHeaderIndices={[0, 4, 8]}
            {...extra}
        />
    );
    act(() => {
        tree = TestRenderer.create(app(props));
    });
    act(() => surface.onLayout!({ nativeEvent: { layout: { height: 300, width: 300 } } } as never));
    const event = (y: number) =>
        ({
            nativeEvent: {
                contentOffset: { x: 0, y },
                contentSize: { height: 2500, width: 300 },
                layoutMeasurement: { height: 300, width: 300 },
            },
        }) as never;
    const run = (name: "onScroll" | "onScrollBeginDrag" | "onScrollEndDrag" | "onMomentumScrollBegin", y: number) =>
        act(() => surface[name]!(event(y)));
    const headers = (index: number) =>
        tree.root.findAll(
            (r) => r.type === Animated.View && String(r.props.nativeID).startsWith(`legend-list-sync-row:${index}:`),
        );
    const header = (index: number) => headers(index)[0];
    const offset = () => attach.mock.calls.at(-1)![2][0].nativeEvent.contentOffset.y;
    return {
        attach,
        clock,
        header,
        headers,
        offset,
        renders: () => renders,
        rerender: (extra: typeof props) => act(() => tree.update(app({ ...props, ...extra }))),
        run,
        tree,
        unmount() {
            act(() => tree.unmount());
            attach.mockRestore();
            clock.restore();
        },
        writes,
    };
}

const sync = (adapter: Partial<SynchronousScrollAdapter> = {}): SynchronousScrollAdapter => ({
    getController: () => () => null,
    ...adapter,
});

test("only resolves the adapter's native header for an active controller with sticky rows", () => {
    const getStickyHeader = mock(() => undefined);
    const list = mountList({
        stickyHeaderIndices: [0],
        synchronous: sync({ getController: () => undefined, getStickyHeader }),
    });
    try {
        list.rerender({ stickyHeaderIndices: undefined, synchronous: sync({ getStickyHeader }) });
        expect(getStickyHeader).not.toHaveBeenCalled();
        const adapter = sync({ getStickyHeader });
        list.rerender({ stickyHeaderIndices: [0], synchronous: adapter });
        list.rerender({ stickyHeaderIndices: [1], synchronous: adapter });
        expect(getStickyHeader).toHaveBeenCalledTimes(1);
    } finally {
        list.unmount();
    }
});

test("pins adapter headers on the host from their inline layout without an Animated binding", () => {
    const Header = (props: React.ComponentProps<typeof View>) => <View {...props} />;
    const list = mountList({
        stickyHeaderConfig: { offset: 10 },
        synchronous: sync({ getStickyHeader: () => Header }),
    });
    try {
        list.run("onScroll", 220);
        act(() => list.clock.advance(200));
        const headers = list.tree.root.findAllByType(Header).map((node) => node.props);
        expect(headers.map((p) => [p.nativeID, p.stickyStart, p.stickyLimit, p.style.top, p.style.transform])).toEqual([
            ["legend-list-sync-row:0:0", -10, 150, 0, undefined],
            ["legend-list-sync-row:4:200", 190, 150, 200, undefined],
            ["legend-list-sync-row:8:400", 390, Number.MAX_SAFE_INTEGER, 400, undefined],
        ]);
        // Ordinary rows keep their plain coverage markers.
        expect(list.tree.root.findAll((r) => r.props.nativeID === "legend-list-sync-row:5")).not.toHaveLength(0);
        expect(list.attach).not.toHaveBeenCalled();
    } finally {
        list.unmount();
    }
});

test("returns a pushed Animated header inline once it leaves the viewport", () => {
    const list = mountList({ synchronous: sync() });
    try {
        list.run("onScroll", 220);
        const translation = () => list.header(0).props.style[1].transform[0].translateY;
        expect(translation().curve.inputRange).toEqual([0, 150, 200, 201]);
        for (const [scroll, expected] of [
            [100, 100],
            [199, 150],
            [200.5, 75],
            [260, 0],
        ])
            expect(translation().evaluate(scroll)).toBe(expected);
        // The last header has no following header to push it.
        expect(list.header(8).props.style[1].transform[0].translateY.curve.inputRange).toEqual([400, 401]);
    } finally {
        list.unmount();
    }
});

test("copies the last native offset once before a header mounts during a gesture", () => {
    const list = mountList({ stickyHeaderIndices: [0, 20], synchronous: sync() });
    try {
        const offset = list.offset();
        const copies: number[] = [];
        offset.__onAnimatedValueUpdateReceived = (value) => {
            copies.push(value);
            (offset as unknown as { _value: number })._value = value;
        };
        const write = spyOn(offset, "setValue");
        list.run("onScrollBeginDrag", 0);
        list.run("onScroll", 100);
        list.run("onScroll", 200);
        expect(list.headers(20)).toHaveLength(0);
        expect(copies).toEqual([]);
        list.run("onScroll", 400);
        // The native driver already moved the value. Only the mount reads its JS copy.
        expect(copies).toEqual([400]);
        expect(list.header(20).props.style[1].transform[0].translateY.at()).toBe(0);
        list.run("onScroll", 1020);
        expect(copies).toEqual([400]);
        expect(write).not.toHaveBeenCalled();
        write.mockRestore();
    } finally {
        list.unmount();
    }
});

test("resizes a wrapped chat with its measured rows without rendering the scroll host", async () => {
    let extent = 0;
    const list = mountList({
        alignItemsAtEnd: true,
        anchoredEndSpaceOwnerInternal: "scroll",
        contentExtentComponentInternal({ children, committedSize }) {
            extent = committedSize;
            return <View>{children}</View>;
        },
        stickyHeaderIndices: [0, 20],
        synchronous: sync(),
    });
    try {
        list.run("onScrollBeginDrag", 0);
        list.run("onScroll", 1000);
        const renders = list.renders();
        const initial = extent;
        const row = list.tree.root.find((r) => r.type === View && r.props.nativeID === "legend-list-sync-row:24").props;
        for (const height of [90, 32]) {
            act(() => row.ref({ measure: (callback: (...values: number[]) => void) => callback(0, 0, 300, height) }));
            await act(async () => row.onLayout({ nativeEvent: { layout: { height, width: 300 } } }));
            expect(extent).toBe(initial + height - 50);
            expect(list.renders()).toBe(renders);
        }
    } finally {
        list.unmount();
    }
});

test.each([
    ["settled", false],
    ["drag", false],
    ["settled", true],
    ["drag", true],
] as const)(
    "keeps a remeasured Animated header aligned with its previous curve (%s, end-aligned last header %j)",
    async (phase, last) => {
        const list = mountList({
            alignItemsAtEnd: last,
            stickyHeaderIndices: last ? [0, 4] : [0, 4, 8],
            synchronous: sync(),
        });
        try {
            list.run("onScroll", 220);
            act(() => list.clock.advance(200));
            const old = list.header(4).props.style;
            expect(old[0].top).toBe(200);
            if (phase === "drag") list.run("onScrollBeginDrag", 220);
            // Row 2 grows above the pinned header. The native transform still follows the old curve.
            const row = list.tree.root.find(
                (r) => r.type === View && r.props.nativeID === "legend-list-sync-row:2",
            ).props;
            act(() => row.ref({ measure: (callback: (...values: number[]) => void) => callback(0, 0, 300, 80) }));
            act(() => row.onLayout({ nativeEvent: { layout: { height: 80, width: 300 } } }));
            await act(async () => Promise.resolve());
            const updated = list.header(4).props;
            const [layout, { transform }] = updated.style;
            const correction = transform[1]?.translateY ?? 0;
            const oldTranslation = old[1].transform[0].translateY.evaluate(220);
            const newTranslation = transform[0].translateY.evaluate(220);
            expect(updated.nativeID).toBe("legend-list-sync-row:4:230");
            if (phase === "settled") {
                // Either curve places the header inline at 230 until the next native event.
                expect(layout.top + oldTranslation).toBe(230);
                expect(layout.top + newTranslation + correction).toBe(230);
                expect(updated.passthroughAnimatedPropExplicitValues).toBeUndefined();
            } else {
                // Moving out of the old pinned range drops the correction and the stale JS transform.
                expect([layout.top, correction]).toEqual([230, 0]);
                expect(updated.passthroughAnimatedPropExplicitValues.style.transform).toEqual([]);
                list.run("onScroll", 250);
                list.run("onScrollEndDrag", 250);
                act(() => list.clock.advance(500));
                expect(list.header(4).props.passthroughAnimatedPropExplicitValues).toBeUndefined();
            }
        } finally {
            list.unmount();
        }
    },
);

test("aligns only curves that are pinned while the list moves", () => {
    const old = { distance: 150, release: 200, start: 200 };
    const next = { distance: 150, release: 200, start: 230 };
    expect(pinAt(old, 220)).toBe(20);
    expect(stickyShift({ pin: old, shift: 0 }, next, 220, false, false)).toBe(-20);
    expect(stickyShift({ pin: old, shift: 0 }, next, 220, true, false)).toBe(0);
    expect(stickyShift({ pin: old, shift: 0 }, next, 260, true, false)).toBe(-30);
    expect(stickyShift({ pin: old, shift: 5 }, next, 260, false, true)).toBe(5);
    expect(stickyShift({ pin: old, shift: 5 }, next, 260, true, true)).toBe(0);
    expect(stickyShift({ pin: { ...old, reverseOrigin: 900 }, shift: 5 }, next, 260, false, false)).toBe(0);
});

test("an inline header keeps its position while Fabric still applies the old native transform", () => {
    const original = { distance: Infinity, start: 100 };
    const measured = { distance: Infinity, start: 200 };
    const shift = stickyShift({ pin: original, shift: 0 }, measured, 220, false, false);

    // The reader drags back above the header. A second measurement changes its inline position.
    const scroll = 180;
    const applied = pinAt(measured, scroll) - shift;
    const inline = { distance: Infinity, start: 210 };
    const updated = stickyShift({ pin: measured, shift }, inline, scroll, true, false);
    const top = inline.start + updated;

    expect(top + applied).toBe(inline.start);
    expect(top + pinAt(inline, scroll) - updated).toBe(inline.start);
});
