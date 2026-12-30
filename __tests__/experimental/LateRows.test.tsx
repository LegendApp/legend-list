import { Platform, type ScrollViewProps, Text, View } from "react-native";

import { createDataSource } from "@/data-source";
import { LegendList } from "@/experimental/react-native";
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
    Object.assign(Platform, { OS: system });
});

const rows = (name: string) => Array.from({ length: 100 }, (_, index) => `${name}${index}`);

/** A 400 px list of 50 px rows. It opens empty, then `show` replaces its rows. */
function open(os: string, kind: string) {
    Object.assign(Platform, { OS: os });
    let host: any;
    let calls = 0;
    const store = (initial: string[]) => {
        let stored = initial;
        const source = createDataSource<string>({
            getItem: (index) => stored[index],
            getKey: (index) => stored[index],
            getLength: () => stored.length,
        });
        return {
            set(next: string[]) {
                stored = next;
                source.reset();
            },
            source,
        };
    };
    let current = store([]);
    const list = (data: string[], dataKey?: string) => {
        const shared = {
            dataKey,
            estimatedItemSize: 50,
            recycleItems: true,
            renderItem: ({ item }: { item: string | undefined }) => {
                calls++;
                return <Text>{item}</Text>;
            },
            renderScrollComponent: (props: ScrollViewProps) => {
                host = props;
                return <View>{props.children}</View>;
            },
        };
        return kind === "array" ? (
            <LegendList {...shared} data={data} keyExtractor={(item) => item} />
        ) : (
            <LegendList {...shared} dataSource={current.source} />
        );
    };
    act(() => {
        tree = TestRenderer.create(list([]));
    });
    act(() => host.onLayout({ nativeEvent: { layout: { height: 400, width: 300, x: 0, y: 0 } } }));
    return {
        calls: () => calls,
        /** Text of every mounted row. */
        mounted: () =>
            tree!.root.findAll((node) => typeof node.children[0] === "string").map((node) => node.children.join("")),
        show: (data: string[]) => act(() => (kind === "array" ? tree!.update(list(data)) : current.set(data))),
        /** Show another list's rows, not an edit of the current ones. */
        switchTo(data: string[], dataKey?: string) {
            if (kind !== "array") current = store(data);
            act(() => tree!.update(list(data, dataKey)));
        },
        wait: (ms: number) => act(() => clock.advance(ms)),
    };
}

/** The visible rows are mounted, with the small opening buffer or the full one, and no other list's rows. */
function expectRows(mounted: string[], name: string, buffer: "small" | "full") {
    expect(mounted).toEqual(expect.arrayContaining(rows(name).slice(0, 8)));
    expect(mounted.filter((item) => !item.startsWith(name))).toEqual([]);
    expect(new Set(mounted).size).toBe(mounted.length);
    expect(mounted.includes(`${name}12`)).toBe(buffer === "full");
}

const platforms = [
    ["ios", "array"],
    ["ios", "data source"],
    ["android", "array"],
    ["android", "data source"],
] as const;

// The empty list's own timer would fire at 100 ms.
const arrivals = platforms.flatMap(([os, kind]) => [0, 60, 99, 100, 101, 350].map((at) => [os, kind, at] as const));

test.each(arrivals)("%s %s: rows arriving %d ms after layout paint first and widen 100 ms later", (os, kind, at) => {
    const { mounted, show, wait } = open(os, kind);
    wait(at);
    expect(mounted()).toEqual([]);
    show(rows("a"));
    expectRows(mounted(), "a", "small");
    wait(99);
    expectRows(mounted(), "a", "small");
    wait(1);
    expectRows(mounted(), "a", "full");
});

test.each(platforms)("%s %s: rows cleared and replaced before widening restart the wait", (os, kind) => {
    const { mounted, show, wait } = open(os, kind);
    wait(50);
    show(rows("a"));
    wait(30);
    show([]);
    wait(10);
    show(rows("b"));
    expectRows(mounted(), "b", "small");
    // Timers left from the empty list and the first rows would fire at 100, 150 and 180 ms. This is 189 ms.
    wait(99);
    expectRows(mounted(), "b", "small");
    wait(1);
    expectRows(mounted(), "b", "full");
});

test.each(platforms)("%s %s: switching to another list before widening restarts the wait", (os, kind) => {
    const { mounted, switchTo, wait } = open(os, kind);
    switchTo(rows("a"), "a");
    wait(60);
    switchTo(rows("b"), "b");
    expectRows(mounted(), "b", "small");
    wait(99);
    expectRows(mounted(), "b", "small");
    wait(1);
    expectRows(mounted(), "b", "full");
});

// Without a dataKey this counts as an edit, so the first rows' timer still applies.
test.each(platforms)(
    "%s %s: replacing the rows without a dataKey shows only the new rows and still widens",
    (os, kind) => {
        const { mounted, switchTo, wait } = open(os, kind);
        switchTo(rows("a"));
        wait(60);
        switchTo(rows("b"));
        expectRows(mounted(), "b", "small");
        wait(100);
        expectRows(mounted(), "b", "full");
    },
);

test.each(platforms)("%s %s: a list unmounted before widening leaves no timer or render behind", (os, kind) => {
    const { calls, show, wait } = open(os, kind);
    show(rows("a"));
    wait(60);
    act(() => tree!.unmount());
    tree = undefined;
    const before = calls();
    expect(clock.pendingTimerCount()).toBe(0);
    wait(500);
    expect(calls()).toBe(before);
});
