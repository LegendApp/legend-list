import * as React from "react";
import { Animated, PixelRatio, type ScrollViewProps, View } from "react-native";

import { LegendList } from "@/experimental/LegendList.native";
import { pinAt, stickyShift } from "@/experimental/nativeSticky";
import type { Row, Viewport } from "@/experimental/Viewport";
import { holdsPin } from "@/experimental/window.native";
import type { LegendListRef, SynchronousScrollAdapter } from "@/types.base";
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

type ListProps = Partial<React.ComponentProps<typeof LegendList>>;

// Effects of `After` run once the list has committed, like those of its parent.
function mountList(props: ListProps = {}, After?: React.ComponentType<ListProps>) {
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
        <>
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
            {After && <After {...extra} />}
        </>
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

test("keeps sticky header overflow visible with item clipping enabled", () => {
    const Header = () => null;
    const list = mountList({ clipItemOverflow: true, synchronous: sync({ getStickyHeader: () => Header }) });
    try {
        const headers = list.tree.root.findAllByType(Header);
        expect(headers.length).toBeGreaterThan(0);
        for (const header of headers) expect(header.props.style.overflow).toBeUndefined();
        const row = list.tree.root.find(
            (node) => node.type === View && node.props.nativeID === "legend-list-sync-row:1",
        );
        expect(row.props.style.overflow).toBe("hidden");
    } finally {
        list.unmount();
    }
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

test("pins a fractional header to the pixel where Fabric laid it out", () => {
    const ratio = spyOn(PixelRatio, "get").mockReturnValue(1);
    const Header = (props: React.ComponentProps<typeof View>) => <View {...props} />;
    const list = mountList({
        getFixedItemSize: () => 50.1249999,
        stickyHeaderConfig: { offset: 10 },
        synchronous: sync({ getStickyHeader: () => Header }),
    });
    try {
        const header = list.tree.root
            .findAllByType(Header)
            .find((node) => node.props.nativeID.startsWith("legend-list-sync-row:4:"))!;
        // Four rows add up to just under 200.5, which rounds to exactly 200.5 in single precision.
        expect(header.props.style.top).toBeCloseTo(200.4999996, 7);
        expect(header.props.stickyStart).toBe(191);
    } finally {
        list.unmount();
        ratio.mockRestore();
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

test("lets touches beside a floating header reach the rows underneath", () => {
    const Header = (props: React.ComponentProps<typeof View>) => <View {...props} />;
    for (const getStickyHeader of [undefined, () => Header]) {
        const list = mountList({ synchronous: sync(getStickyHeader && { getStickyHeader }) });
        try {
            const row = (index: number) =>
                list.tree.root.find(
                    (r) =>
                        r.type === (index % 4 ? View : getStickyHeader ? Header : Animated.View) &&
                        String(r.props.nativeID).split(":")[1] === String(index),
                ).props;
            expect([0, 4].map((index) => row(index).pointerEvents)).toEqual(["box-none", "box-none"]);
            expect(row(1).pointerEvents).toBeUndefined();
        } finally {
            list.unmount();
        }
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

test("commits the pinned transform for Fabric measurements when scrolling settles", () => {
    const list = mountList({ drawDistance: 50, getFixedItemSize: () => 50, synchronous: sync() });
    try {
        act(() => list.clock.advance(200));
        list.run("onScroll", 80);
        const scrolling = list.header(0).props.style;
        act(() => list.clock.advance(200));

        // The native driver moves the pixels. measureInWindow reads the last committed style.
        const settled = list.header(0).props.style;
        expect(settled).not.toBe(scrolling);
        expect(settled[1].transform[0].translateY.at()).toBe(80);
        act(() => list.clock.advance(500));
        expect(list.header(0).props.style).toBe(settled);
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

// The offset where a header is drawn, from its layout and its native curve.
function drawn(list: ReturnType<typeof mountList>, index: number, scroll: number) {
    const [layout, { transform }] = list.header(index).props.style;
    let y = layout.top ?? layout.start;
    for (const entry of transform) {
        const move = entry.translateY ?? entry.translateX;
        y += typeof move === "number" ? move : move.evaluate(scroll);
    }
    return y;
}

test.each([0, 120])("a jump to offset %i cannot inherit a recycled header's transform", (offset) => {
    const ref = React.createRef<LegendListRef>();
    const list = mountList({
        getItemType: (item) => (item === 1 || item === 35 ? "date" : "message"),
        initialScrollIndex: 38,
        maintainVisibleContentPosition: false,
        ref,
        stickyHeaderIndices: [1, 20, 35],
        synchronous: sync(),
    });
    try {
        list.run("onScroll", 1900);
        act(() => ref.current!.setItemSize("34", { height: 25, width: 300 }));
        const old = list.header(35);
        const transform = old.props.style[1].transform;
        const applied = transform[0].translateY.evaluate(offset) + transform[1].translateY;
        expect(applied).toBe(-25);

        // Fabric can keep the old view's native transform until the next gesture.
        list.run("onScroll", offset);
        const current = list.header(1);
        const firstDraw = current === old ? current.props.style[0].top + applied : drawn(list, 1, offset);
        expect(firstDraw).toBe(Math.max(50, offset));
        expect(drawn(list, 1, 0)).toBe(50);
        expect(drawn(list, 1, 120)).toBe(120);
    } finally {
        list.unmount();
    }
});

test("a jump made in the commit that resizes the rows draws the pinned header with its new curve", () => {
    const ref = React.createRef<LegendListRef>();
    function Jump({ getFixedItemSize }: ListProps) {
        const resized = React.useRef(false);
        React.useLayoutEffect(() => {
            if (resized.current) void ref.current!.scrollToIndex({ animated: false, index: 6 });
            resized.current = true;
        }, [getFixedItemSize]);
        return null;
    }
    const list = mountList({ getFixedItemSize: () => 50, ref, synchronous: sync() }, Jump);
    try {
        list.run("onScroll", 320);
        act(() => list.clock.advance(200));
        // iOS connects a new curve without evaluating it. It keeps the old transform until the next native value.
        const values: [value: number, top: number][] = [];
        const offset = list.offset();
        offset.__onAnimatedValueUpdateReceived = () => {};
        const write = spyOn(offset, "setValue");
        write.mockImplementation((value) => values.push([value, list.header(4).props.style[0].top]) as never);
        list.rerender({ getFixedItemSize: () => 30 });
        expect(list.writes.at(-1)).toBe(180);
        // The scroll event can run before the curve is connected, so the destination is applied after the commit.
        expect(values.splice(0).at(-1)).toEqual([180, 120]);
        expect(drawn(list, 4, 180)).toBe(180);

        // Native can stop short of the destination. Its last report wins once scrolling settles.
        list.run("onScroll", 170);
        act(() => list.clock.advance(200));
        expect(values.splice(0)).toEqual([[170, 120]]);
        // An ordinary scroll afterwards leaves the native value alone.
        list.run("onScroll", 175);
        act(() => list.clock.advance(200));
        expect(values).toEqual([]);
        write.mockRestore();
    } finally {
        list.unmount();
    }
});

test("a pinned header renders again only when an edge that moved comes near", () => {
    const ref = React.createRef<LegendListRef>();
    const list = mountList({
        data: Array.from({ length: 200 }, (_, i) => i),
        ref,
        stickyHeaderIndices: [0, 100],
        synchronous: sync(),
    });
    const resize = (index: number, height: number) =>
        act(() => ref.current!.setItemSize(String(index), { height, width: 300 }));
    try {
        list.run("onScroll", 2000);
        const { style } = list.header(0).props;
        // Row 45 grows below the viewport. The next header moves, but it is still far away.
        resize(45, 80);
        expect(ref.current!.getState().positionAtIndex(100)).toBe(5030);
        expect(list.header(0).props.style).toBe(style);
        expect(drawn(list, 0, 2000)).toBe(2000);
        list.run("onScroll", 4600);
        expect(list.header(0).props.style).not.toBe(style);
        for (const [scroll, y] of [
            [4600, 4600],
            [4980, 4980],
            [5000, 4980],
        ])
            expect(drawn(list, 0, scroll)).toBe(y);
    } finally {
        list.unmount();
    }
});

test("a pushed header stays in place after it and the next header move together", () => {
    const ref = React.createRef<LegendListRef>();
    const list = mountList({ ref, synchronous: sync() });
    try {
        list.run("onScroll", 180);
        // The distance to the next header is unchanged, but this header now takes longer to leave the viewport.
        act(() => ref.current!.setItemSize("0", { height: 120, width: 300 }));
        expect(drawn(list, 0, 180)).toBe(150);
        expect(drawn(list, 0, 250)).toBe(150);
    } finally {
        list.unmount();
    }
});

test("a header taller than the screen follows a next header that moves far below it", () => {
    const ref = React.createRef<LegendListRef>();
    const list = mountList({
        data: Array.from({ length: 200 }, (_, i) => i),
        ref,
        stickyHeaderIndices: [0, 100],
        synchronous: sync(),
    });
    try {
        act(() => ref.current!.setItemSize("0", { height: 700, width: 300 }));
        list.run("onScroll", 4990);
        expect(drawn(list, 0, 4990)).toBe(4950);
        act(() => ref.current!.setItemSize("90", { height: 80, width: 300 }));
        expect(drawn(list, 0, 4990)).toBe(4980);
    } finally {
        list.unmount();
    }
});

test("a pinned header far from its edges still shows its new item", () => {
    const items = (version: string) => Array.from({ length: 200 }, (_, id) => ({ id, version }));
    const renderItem = mock((_: { index: number; item: unknown }) => null);
    const shared = {
        keyExtractor: (item: unknown) => String((item as { id: number }).id),
        renderItem: renderItem as never,
        stickyHeaderIndices: [0, 100],
        synchronous: sync(),
    };
    const list = mountList({ ...shared, data: items("a") });
    try {
        list.run("onScroll", 2000);
        renderItem.mockClear();
        list.rerender({ ...shared, data: items("b") });
        const header = renderItem.mock.calls.findLast(([props]) => props.index === 0);
        expect(header?.[0].item).toEqual({ id: 0, version: "b" });
    } finally {
        list.unmount();
    }
});

test("a header hidden until measured appears while it is pinned far from its edges", () => {
    const ref = React.createRef<LegendListRef>();
    const list = mountList({
        data: Array.from({ length: 200 }, (_, i) => i),
        experimental_hideItemsUntilMeasured: true,
        ref,
        stickyHeaderIndices: [0, 100],
        synchronous: sync(),
    });
    try {
        list.run("onScroll", 2000);
        expect(list.header(0).props.style[0].opacity).toBe(0);
        act(() => ref.current!.setItemSize("0", { height: 50, width: 300 }));
        expect(list.header(0).props.style[0].opacity).toBeUndefined();
    } finally {
        list.unmount();
    }
});

type Held = {
    end?: number;
    endBuffered?: number;
    old?: number;
    release?: number;
    size?: number;
    split?: boolean;
    top?: number;
};
test.each<[string, boolean, Held]>([
    ["nothing moved", true, {}],
    ["both edges stay outside the rows", true, { end: 2000, top: 100 }],
    ["the start enters the rows", false, { top: 850 }],
    ["the next header enters the rows", false, { end: 1500 }],
    ["the rows end before the viewport does", false, { end: 1250, endBuffered: 9 }],
    ["a tall header still reaches the rows", false, { end: 500, old: 450, release: 900, size: 400 }],
    ["the header grew between the same edges", false, { end: 1200, old: 1200, size: 90 }],
    ["the host can be at either end of a jump", false, { split: true }],
])("holds the curve of a header pinned at 1000 when %s: %j", (_, held, change) => {
    const { end = 1900, endBuffered = 15, old = 1900, release = old + 50, size = 50, split = false, top = 0 } = change;
    // 100-point rows from 800, in a 300-point viewport.
    const view = {
        endBuffered,
        geometry: { offset: (index: number) => index * 100, size: () => size },
        height: 300,
        inputs: {},
        leading: 0,
        scroll: 1000,
        split,
        startBuffered: 8,
    } as unknown as Viewport<number>;
    const pin = { distance: old, release, start: 0 };
    expect(holdsPin(view, { index: 0, top } as Row<number>, end, pin)).toBe(held);
});

test.each([
    // The header is still inline at 1180. Its pin starts just beyond the last row at 1600.
    { inset: -500, next: 1500, released: 2060, size: 60, start: 1670, stop: 2000, top: 1180 },
    // Growing the header moves its push point earlier without moving the following header.
    { inset: 400, next: 1040, released: 1120, size: 80, start: -200, stop: 690, top: 200 },
])(
    "refreshes an inset header when a visible edge moves with offset $inset",
    ({ inset, size, top, start, stop, next, released }) => {
        const view = {
            endBuffered: 15,
            geometry: { offset: (i: number) => i * 100, size: () => size },
            height: 300,
            inputs: { stickyHeaderConfig: { offset: inset } },
            leading: 0,
            scroll: 1000,
            startBuffered: 8,
        } as unknown as Viewport<number>;
        const pin = { distance: stop - start, release: released - start, start };
        expect(holdsPin(view, { index: 0, top } as Row<number>, next, pin)).toBe(false);
    },
);
