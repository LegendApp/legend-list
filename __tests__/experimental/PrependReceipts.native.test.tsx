import * as React from "react";
import { Platform, StyleSheet, View } from "react-native";

import { LegendList } from "@/experimental/react-native";
import type { LegendListRef } from "@/experimental/types";
import { afterEach, beforeEach, expect, test } from "bun:test";
import { act } from "../helpers/testingLibrary";
import TestRenderer from "../helpers/testRenderer";
import { installFakeClock } from "../helpers/webScrollHarness";

const VIEWPORT = 600;
const system = Platform.OS;
let clock: ReturnType<typeof installFakeClock>;
let tree: TestRenderer.ReactTestRenderer | undefined;

beforeEach(() => {
    clock = installFakeClock();
});

afterEach(() => {
    act(() => tree?.unmount());
    tree = undefined;
    clock.restore();
    Object.assign(Platform, { OS: system });
});

// Rows are estimated at 45 once some have measured. The first messages are taller.
const heightOf = (key: string) => (key === "loader" ? 112 : /^old\d$/.test(key) ? 80 : 45);
const synchronous = { getController: () => () => null };
const page = (name: string, length: number) => Array.from({ length }, (_, index) => `${name}${index}`);

/** A chat whose host mounts each commit when told to and reports its offset later, as Fabric does. */
function openChat(os: string, first = "a", initialScrollIndex?: { index: number; viewPosition: number }) {
    Object.assign(Platform, { OS: os });
    const ref = React.createRef<LegendListRef>();
    const native = { rows: new Map<string, number>(), shift: 0, total: 0, y: 0 };
    const reports: { y: number; total: number }[] = [];
    let host: any;
    let command: number | undefined;
    const Host = React.forwardRef((props: any, forwarded) => {
        host = props;
        React.useImperativeHandle(forwarded, () => ({
            scrollTo: ({ animated, y }: { animated: boolean; y: number }) => {
                if (animated) list.glides.push(y);
                else command = y;
            },
        }));
        return <View>{props.children}</View>;
    });
    const Row = (_: { id: string }) => null;
    const chat = (data: string[]) => (
        <LegendList
            alignItemsAtEnd
            data={data}
            drawDistance={350}
            estimatedItemSize={60}
            getFixedItemSize={(item) => (item === "pill" ? 36 : undefined)}
            initialScrollIndex={initialScrollIndex}
            keyExtractor={(item) => item}
            maintainScrollAtEnd
            maintainVisibleContentPosition
            recycleItems
            ref={ref}
            renderItem={({ item }) => <Row id={item} />}
            renderScrollComponent={(props: any) => <Host {...props} />}
            synchronous={synchronous}
        />
    );
    const styles = () => tree!.root.findAllByType(View).map((view) => StyleSheet.flatten(view.props.style) as any);
    /** Measure every row from the top, as the host does for a commit. */
    const measure = () =>
        act(() => {
            const { positionByKey } = ref.current!.getState();
            const ids = tree!.root.findAllByType(Row).map(({ props }) => props.id as string);
            ids.sort((a, b) => positionByKey(a)! - positionByKey(b)!);
            for (const id of ids) if (id !== "pill") ref.current!.setItemSize(id, { height: heightOf(id), width: 300 });
        });
    const list = {
        /** The rows on screen and where they are, or undefined when they leave part of the viewport empty. */
        drawn() {
            const shown: Record<string, number> = {};
            let at = native.y;
            for (const [key, top] of [...native.rows].sort((a, b) => a[1] - b[1])) {
                const bottom = top + (key === "pill" ? 36 : heightOf(key));
                if (bottom <= native.y || top >= native.y + VIEWPORT) continue;
                if (top > at + 1) return;
                at = bottom;
                shown[key] = Math.round(top - native.y);
            }
            return at >= Math.min(native.total, native.y + VIEWPORT) - 1 ? shown : undefined;
        },
        /** The destination of each animated scroll. */
        glides: [] as number[],
        /** Mount the last commit. Android applies a scroll command before the anchor moves with its rows. */
        mount() {
            const state = ref.current!.getState();
            native.rows = new Map(
                tree!.root
                    .findAllByType(Row)
                    .map(({ props }) => [props.id, state.positionByKey(props.id)!] as [string, number]),
            );
            native.total = state.contentLength;
            const shift = styles().find((style) => style?.top >= 10_000_000)!.transform[0].translateY;
            const before = native.y;
            const moved = shift - native.shift;
            native.shift = shift;
            native.y = os === "android" ? (command ?? native.y) + moved : (command ?? native.y + moved);
            command = undefined;
            act(() => host.onContentSizeChange(300, native.total));
            if (native.y !== before) reports.push({ total: native.total, y: native.y });
        },
        /** Measure the rows that rendered and run the list's next frame. */
        next() {
            measure();
            act(() => clock.tick(16));
        },
        ref,
        /** Deliver the oldest scroll event that native has queued for JS. */
        report() {
            const { y, total } = reports.shift()!;
            const nativeEvent = {
                contentOffset: { y },
                contentSize: { height: total },
                layoutMeasurement: { height: VIEWPORT },
            };
            act(() => host.onScroll({ nativeEvent }));
            measure();
        },
        get reports() {
            return reports.length;
        },
        /** The host moves without the list. */
        scroll(by: number) {
            native.y += by;
            reports.push({ total: native.total, y: native.y });
            list.report();
        },
        /** Mount, measure and report until nothing is left to do. */
        settle() {
            for (let i = 0; i < 8; i++) {
                measure();
                list.mount();
                while (list.reports) list.report();
                act(() => clock.advance(100));
            }
        },
        show(data: string[]) {
            act(() => tree!.update(chat(data)));
            measure();
        },
        /** The reader touches the list and lets go without moving it. */
        touch() {
            const nativeEvent = { contentOffset: { y: native.y }, contentSize: { height: native.total } };
            act(() => host.onScrollBeginDrag({ nativeEvent }));
            act(() => host.onScrollEndDrag({ nativeEvent }));
            act(() => clock.advance(500));
        },
        get y() {
            return native.y;
        },
    };
    act(() => {
        tree = TestRenderer.create(chat(["pill", ...page(first, 100)]));
    });
    act(() => host.onLayout({ nativeEvent: { layout: { height: VIEWPORT, width: 300 } } }));
    measure();
    act(() => clock.advance(500));
    measure();
    list.mount();
    return list;
}

test.each([
    ["ios", "opening"],
    ["ios", "a touch"],
    ["android", "opening"],
    ["android", "a touch"],
])("%s after %s keeps the rows on screen when a page arrives before the loader's report", (os, after) => {
    const list = openChat(os);
    if (after === "a touch") list.touch();
    const state = () => list.ref.current!.getState();
    const kept = () => {
        const { a1, a5 } = list.drawn() ?? {};
        return { a1, a5 };
    };
    const start = kept();
    expect(start).toEqual({ a1: 81, a5: 261 });
    // The loader mounts above the first message, and native reports the offset that kept the message in place.
    list.show(["loader", "pill", ...page("a", 100)]);
    list.mount();
    expect(kept()).toEqual(start);
    // The page renders first. The report now describes content that is no longer current.
    list.show(["pill", ...page("b", 49), ...page("a", 100)]);
    list.report();
    list.mount();
    expect(kept()).toEqual(start);
    while (list.reports) {
        list.report();
        list.mount();
        expect(kept()).toEqual(start);
    }
    expect(state().positionByKey("a1")! - state().scroll).toBe(81);
    // Motion in the new content is still the reader's.
    const from = state().scroll;
    list.scroll(-200);
    list.mount();
    expect(state().scroll).toBe(from - 200);
    expect(kept()).toEqual({ a1: 281, a5: 461 });
});

test.each(["ios", "android"])("%s stays at the offset of a jump while the messages there measure", (os) => {
    const list = openChat(os, "old", { index: 100, viewPosition: 1 });
    const scroll = () => list.ref.current!.getState().scroll;
    list.settle();
    expect(scroll()).toBeGreaterThan(3000);
    const jump = (offset: number) => {
        act(() => void list.ref.current!.scrollToOffset({ animated: false, offset }));
        list.settle();
        expect(scroll()).toBe(offset);
    };
    // The taller first messages are just above this one.
    jump(1000);
    jump(0);
    expect(scroll()).toBe(0);
    expect(list.drawn()).toMatchObject({ old0: 36, old1: 116, old6: 516, pill: 0 });
    // Once they have sizes, a message that grows keeps the last one on screen in place again.
    act(() => list.ref.current!.setItemSize("old2", { height: 110, width: 300 }));
    expect(scroll()).toBe(30);
});

test.each(["ios", "android"])("%s does not follow the end while a scroll glides away from it", (os) => {
    const list = openChat(os, "old", { index: 100, viewPosition: 1 });
    const state = () => list.ref.current!.getState();
    list.settle();
    // Reach the end from just above it, so the list follows it.
    list.scroll(-20);
    list.scroll(20);
    expect(state()).toMatchObject({ isAtEnd: true, isFollowingEnd: true });
    act(() => void list.ref.current!.scrollToOffset({ animated: true, offset: state().scroll - 400 }));
    for (let i = 0; i < 10; i++) act(() => clock.advance(16));
    expect(state().isFollowingEnd).toBe(false);
    // The glide has yet to move, and native rounds the offset it reports.
    list.scroll(0.01);
    expect(state().isFollowingEnd).toBe(false);
    list.scroll(-100);
    expect(state().isFollowingEnd).toBe(false);
});

test("Android starts a long glide only once the rows measured for it have moved the native content", () => {
    const list = openChat("android", "old", { index: 100, viewPosition: 1 });
    list.settle();
    const start = list.ref.current!.getState().scroll;
    act(() => void list.ref.current!.scrollToOffset({ animated: true, offset: 0 }));
    // The rows above are shorter than their estimates. Android mounts the correction a few frames later.
    for (let i = 0; i < 4; i++) list.next();
    expect(list.ref.current!.getState().scroll).not.toBeCloseTo(start, 0);
    expect(list.glides).toEqual([]);
    list.mount();
    while (list.reports) list.report();
    list.next();
    expect(list.glides).toEqual([0]);
    // The glide starts three screens from the top, where every row is mounted.
    list.mount();
    expect(list.y).toBe(3 * VIEWPORT);
    expect(list.drawn()).toBeDefined();
});
