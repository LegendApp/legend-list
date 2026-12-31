import * as React from "react";
import { I18nManager, Platform, type ScrollViewProps, StyleSheet } from "react-native";

import { LegendList, type LegendListProps } from "@/experimental/react-native";
import type { Handle } from "@/experimental/useViewport";
import { afterEach, beforeEach, expect, test } from "bun:test";
import { act } from "../helpers/testingLibrary";
import TestRenderer, { type ReactTestRenderer } from "../helpers/testRenderer";
import { installFakeClock } from "../helpers/webScrollHarness";

const range = (count: number) => Array.from({ length: count }, (_, i) => i);
const previous = Platform.OS;
let clock: ReturnType<typeof installFakeClock>;
let tree: ReactTestRenderer | undefined;

beforeEach(() => {
    Platform.OS = "android";
    clock = installFakeClock();
});

afterEach(() => {
    act(() => tree?.unmount());
    tree = undefined;
    clock.restore();
    Platform.OS = previous;
});

// Fabric gives JS a new size at commit. Android runs that commit's commands first. Then it mounts the size and
// moves the content to keep the distance from the right edge.
function open(count: number, item: number, props?: Partial<LegendListProps<number>>) {
    const ref = React.createRef<Handle>();
    let surface!: ScrollViewProps;
    let host = 300;
    let mounted = { content: count * item, host };
    let x = mounted.content - host;
    let queued: number[] | undefined;
    const clamp = (next: number) => Math.max(0, Math.min(next, mounted.content - mounted.host));
    const Host = React.forwardRef((next: ScrollViewProps, forwarded) => {
        surface = next;
        React.useImperativeHandle(forwarded, () => ({
            measure: (read: (...values: number[]) => void) => read(0, 0, host, 600),
            scrollTo: (to: { x: number }) => {
                if (queued) queued.push(to.x);
                else x = clamp(to.x);
            },
        }));
        return null;
    });
    const render = (data: number[], size: number) => {
        const app = (
            <LegendList
                getFixedItemSize={() => size}
                {...props}
                data={data}
                horizontal
                keyExtractor={String}
                ref={ref}
                renderItem={() => null}
                renderScrollComponent={(next) => <Host {...next} />}
                rtl
            />
        );
        act(() => {
            if (tree) tree.update(app);
            else tree = TestRenderer.create(app);
        });
    };
    const view = {
        // Returns the mount. Until then Android queues commands, and runs them first.
        commit: (data: number[], size: number, width: number) => {
            queued = [];
            host = width;
            render(data, size);
            const next = { content: data.length * size, host };
            return () => {
                for (const to of queued!) x = clamp(to);
                queued = undefined;
                x += next.content - mounted.content;
                mounted = next;
                x = clamp(x);
            };
        },
        drag: (by: number) => {
            act(() =>
                surface.onScrollBeginDrag!({ nativeEvent: { contentSize: { width: mounted.content } } } as never),
            );
            x -= by;
        },
        jump: (index: number) =>
            act(() => {
                void ref.current!.scrollToIndex({ animated: false, index });
            }),
        get logical() {
            return mounted.content - mounted.host - x;
        },
        reportScroll: () =>
            act(() =>
                surface.onScroll!({
                    nativeEvent: {
                        contentOffset: { x, y: 0 },
                        contentSize: { height: 600, width: mounted.content },
                        layoutMeasurement: { height: 600, width: mounted.host },
                    },
                } as never),
            ),
        reportSize: (size = mounted) => {
            act(() => surface.onLayout!({ nativeEvent: { layout: { height: 600, width: size.host } } } as never));
            act(() => surface.onContentSizeChange!(size.content, 600));
        },
        get scroll() {
            return ref.current!.getState().scroll;
        },
        settle: () => {
            for (const ms of [64, 1500]) {
                act(() => clock.advance(ms));
                view.reportScroll();
            }
        },
        get surface() {
            return surface;
        },
        update: (data: number[], size: number, width = host) => {
            view.commit(data, size, width)();
        },
    };
    render((props?.data as number[]) ?? range(count), item);
    view.reportSize();
    view.reportScroll();
    return view;
}

test.each([
    { first: 10, from: 300, index: 10, name: "in the first frame", to: 180 },
    { first: 10, from: 180, index: 10, name: "in the first frame", to: 300 },
    // Android cannot scroll past either end of the width that is still mounted.
    { first: 0.67, from: 300, index: 0, name: "after native reports the new width", to: 180 },
    { first: 17.6, from: 180, index: 30, name: "after native reports the new width", to: 300 },
])("page $index shows $name when pages change from $from to $to", ({ first, from, index, to }) => {
    const data = range(40);
    const view = open(40, 300, { data });
    view.update(data, from, from);
    view.reportSize();
    view.reportScroll();
    view.jump(index);
    view.settle();
    expect(view.logical).toBe(index * from);
    // Android only keeps the distance from the right edge if the content itself is right-to-left.
    expect(StyleSheet.flatten(view.surface.contentContainerStyle).direction).toBe("rtl");

    view.update(data, to, to);
    expect(view.logical / to).toBeCloseTo(first);
    view.reportSize();
    view.reportScroll();
    view.settle();
    expect(view.logical).toBe(index * to);
    expect(view.scroll).toBe(index * to);
});

test.each([
    ["size", "scroll"],
    ["scroll", "size"],
] as const)("a jump lands after an append that native mounted but did not report (%s first)", (first) => {
    const view = open(20, 50);
    view.jump(4);
    view.settle();
    view.update(range(26), 50);
    view.jump(10);
    if (first === "scroll") view.reportScroll();
    view.reportSize();
    if (first === "size") view.reportScroll();
    view.settle();
    expect(view.logical).toBe(500);
    expect(view.scroll).toBe(500);
});

test.each(["size", "scroll"] as const)("a drag during an append keeps the reader's position (%s first)", (first) => {
    const view = open(20, 50);
    view.jump(4);
    view.settle();
    view.update(range(26), 50);
    view.drag(100);
    if (first === "scroll") view.reportScroll();
    view.reportSize();
    if (first === "size") view.reportScroll();
    view.settle();
    expect(view.logical).toBe(300);
    expect(view.scroll).toBe(300);
});

test.each(["size", "scroll"] as const)("an animated follow reaches items appended at the end (%s first)", (first) => {
    const view = open(20, 50, { maintainScrollAtEnd: { animated: true } });
    view.jump(14);
    view.settle();
    expect(view.logical).toBe(700);
    view.update(range(26), 50);
    if (first === "scroll") view.reportScroll();
    view.reportSize();
    if (first === "size") view.reportScroll();
    view.settle();
    expect(view.logical).toBe(1000);
    expect(view.scroll).toBe(1000);
});

test.each([
    [300, 180],
    [180, 300],
])("a jump lands while a page width change from %i to %i mounts", (from, to) => {
    const data = range(40);
    const view = open(40, 300, { data });
    view.update(data, from, from);
    view.reportSize();
    view.reportScroll();
    view.jump(10);
    view.settle();
    view.update(data, to, to);
    view.jump(20);
    view.reportSize();
    view.reportScroll();
    view.settle();
    expect(view.logical).toBe(20 * to);
    expect(view.scroll).toBe(20 * to);
});

test("rows that measure leave the content left-to-right, so a new width cannot end an animated scroll", () => {
    const direction = (props?: Partial<LegendListProps<number>>) => {
        const view = open(20, 50, props);
        const content = StyleSheet.flatten(view.surface.contentContainerStyle);
        act(() => tree?.unmount());
        tree = undefined;
        return content.direction;
    };
    expect(direction()).toBe("rtl");
    expect(direction({ getFixedItemSize: undefined })).toBe("ltr");
    expect(direction({ getFixedItemSize: (item) => (item % 2 ? undefined : 50) })).toBe("ltr");
    const { isRTL } = I18nManager;
    I18nManager.isRTL = true;
    try {
        expect(direction({ getFixedItemSize: undefined })).toBe("rtl");
    } finally {
        I18nManager.isRTL = isRTL;
    }
});

test.each(["size", "scroll"] as const)("two resizes before a report keep the page (%s first)", (first) => {
    const data = range(40);
    const view = open(40, 300, { data });
    view.jump(10);
    view.settle();
    view.update(data, 360, 360);
    view.update(data, 420, 420);
    if (first === "scroll") view.reportScroll();
    view.reportSize();
    if (first === "size") view.reportScroll();
    view.settle();
    expect(view.logical).toBe(4200);
    expect(view.scroll).toBe(4200);
});

test("a jump that finishes before native reports the new width still lands", () => {
    const view = open(20, 50);
    view.jump(4);
    view.settle();
    view.update(range(26), 50);
    view.jump(10);
    act(() => clock.advance(550));
    view.reportSize();
    view.reportScroll();
    view.settle();
    expect(view.logical).toBe(500);
    expect(view.scroll).toBe(500);
});

test("a settled append does not affect a drag during the next one", () => {
    const view = open(20, 50);
    view.jump(4);
    view.settle();
    view.update(range(26), 50);
    view.reportSize();
    view.reportScroll();
    view.settle();
    view.jump(8);
    view.settle();
    view.update(range(27), 50);
    view.drag(100);
    view.reportScroll();
    view.reportSize();
    view.settle();
    expect(view.logical).toBe(500);
    expect(view.scroll).toBe(500);
});

test.each([
    [10, 600, 300],
    [30, 420, 360],
    [0, 360, 420],
])("page %i survives resizes to %i and %i before a report", (index, middle, last) => {
    const data = range(40);
    const view = open(40, 300, { data });
    view.jump(index);
    view.settle();
    view.update(data, middle, middle);
    view.update(data, last, last);
    view.reportScroll();
    view.reportSize();
    view.settle();
    expect(view.logical).toBe(index * last);
    expect(view.scroll).toBe(index * last);
});

test("a resize that is undone before native reports it corrects itself soon", () => {
    const data = range(40);
    const view = open(40, 300, { data });
    view.jump(10);
    view.settle();
    view.update(data, 600, 600);
    view.update(data, 300, 300);
    // The size is the same as before, so native only reports the scroll.
    view.reportScroll();
    act(() => clock.advance(150));
    expect(view.logical).toBe(3000);
    expect(view.scroll).toBe(3000);
});

test("a width that Android reports before it mounts keeps the page", () => {
    const data = range(604);
    const view = open(604, 900, { data });
    view.jump(300);
    view.settle();
    // Fabric reports the size at commit. A busy UI thread can mount it later.
    const mount = view.commit(data, 400, 400);
    view.reportSize({ content: 604 * 400, host: 400 });
    act(() => clock.advance(16));
    mount();
    view.reportScroll();
    view.settle();
    expect(view.logical).toBe(300 * 400);
    expect(view.scroll).toBe(300 * 400);
});

test("an animated follow waits for a width that Android reports before it mounts", () => {
    const view = open(20, 50, { maintainScrollAtEnd: { animated: true } });
    view.jump(14);
    view.settle();
    const mount = view.commit(range(26), 50, 300);
    view.reportSize({ content: 26 * 50, host: 300 });
    act(() => clock.advance(32));
    mount();
    view.reportScroll();
    view.settle();
    expect(view.logical).toBe(1000);
    expect(view.scroll).toBe(1000);
});

test("a page survives a width that mounts long after Android reports it", () => {
    const data = range(40);
    const view = open(40, 300, { data });
    view.jump(10);
    view.settle();
    const mount = view.commit(data, 400, 400);
    view.reportSize({ content: 40 * 400, host: 400 });
    act(() => clock.advance(1800));
    mount();
    view.reportScroll();
    view.settle();
    expect(view.logical).toBe(4000);
    expect(view.scroll).toBe(4000);
});

test("a second jump replaces the layout retry already collected for this frame", () => {
    const view = open(20, 50);
    view.jump(4);
    view.settle();
    view.update(range(30), 50);
    view.jump(22);
    requestAnimationFrame(() => {
        view.update(range(40), 50);
        view.jump(32);
        view.reportSize();
    });
    view.reportSize();
    act(() => clock.advance(64));
    view.reportScroll();
    view.settle();
    expect(view.logical).toBe(1600);
    expect(view.scroll).toBe(1600);
});
