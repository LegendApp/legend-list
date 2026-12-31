import { afterEach, beforeEach, expect, test } from "bun:test";
import "../setup";

import * as React from "react";
import { Animated, ScrollView, View } from "react-native";

import { Platform } from "../../src/platform/Platform";
import type { LegendListRef } from "../../src/types.base";
import TestRenderer, { act, type ReactTestRenderer } from "../helpers/testRenderer";
import { installFakeClock } from "../helpers/webScrollHarness";

const HEIGHT = 700;
const WIDTH = 360;
const LENGTH = 200;
const sizeOf = (index: number) => 80 + (index % 5) * 40;
const rendered = new Set<number>();
const system = Platform.OS;
let clock: ReturnType<typeof installFakeClock>;

// The shared mocks drop refs. These rows and their host measure through them.
type Mock = { render: (props: object, ref: React.Ref<unknown>) => React.ReactNode };
const mocks: [string, Mock][] = [
    ["View", View as never],
    ["ScrollView", ScrollView as never],
    ["ScrollView", Animated.ScrollView as never],
];
const renders = mocks.map(([, component]) => component.render);

beforeEach(() => {
    Platform.OS = "android";
    clock = installFakeClock();
    for (const [name, component] of mocks)
        component.render = (props, ref) => React.createElement(name, { ...props, ref } as object);
});
afterEach(() => {
    clock.restore();
    mocks.forEach(([, component], i) => {
        component.render = renders[i];
    });
    Platform.OS = system;
});

type Measure = (x: number, y: number, width: number, height: number) => void;
type Commit = { extent: number; offset?: number; opacity: number };

const Row = ({ item }: { item: number; size: number }) => {
    rendered.add(item);
    return <>{item}</>;
};

/** A Fabric host: rows measure synchronously, and Android applies an offset before the new layout. */
async function openChat({
    inset,
    length = LENGTH,
    os = "android",
    size = sizeOf,
    ...listProps
}: {
    getItemType?: (item: number) => string;
    length?: number;
    inset?: number;
    os?: typeof Platform.OS;
    size?: (index: number) => number;
} = {}) {
    Platform.OS = os;
    rendered.clear();
    const { LegendList } = await import("../../src/components/LegendList?android-opening");
    const ref = React.createRef<LegendListRef>();
    const commits: Commit[] = [];
    let tree: ReactTestRenderer | undefined;
    const record = () => {
        const surface = tree?.root.findAll((n) => (n.type as unknown) === "ScrollView")[0]?.props as any;
        const layer = tree?.root.findAll(
            (n) => n.type === (Animated.View as never) && n.props.style?.opacity !== undefined,
        )[0]?.props.style;
        if (!surface || !layer) return;
        const padding = [surface.contentContainerStyle].flat(4).reduce((p, s) => s?.paddingBottom ?? p, 0);
        commits.push({ extent: layer.height + padding, offset: surface.contentOffset?.y, opacity: layer.opacity });
    };
    const list = (pending?: number) => (
        <React.Profiler id="list" onRender={record}>
            <LegendList
                data={Array.from({ length }, (_, i) => i)}
                estimatedItemSize={150}
                {...listProps}
                initialScrollAtEnd
                keyExtractor={String}
                recycleItems
                ref={ref}
                renderItem={({ item }: { item: number }) => <Row item={item} size={size(item)} />}
                {...((inset !== undefined && {
                    anchoredEndSpaceOwnerInternal: "scroll",
                    pendingContentInsetEndInternal: pending,
                    renderScrollComponent: (props: object) => <ScrollView {...props} />,
                }) as object)}
            />
        </React.Profiler>
    );
    const scrolls: number[] = [];
    await act(async () => {
        tree = TestRenderer.create(<View />, {
            createNodeMock: (element) => {
                if (element.type === "ScrollView")
                    return {
                        measure: (read: Measure) => read(0, 0, WIDTH, HEIGHT),
                        scrollTo: ({ y }: { y: number }) => scrolls.push(y),
                    };
                const { ref: viewRef } = element.props as { ref?: unknown };
                return {
                    measure: (read: Measure) => {
                        const row = tree!.root.find((n) => typeof n.type === "string" && n.props.ref === viewRef);
                        read(0, 0, WIDTH, row.findByType(Row).props.size);
                    },
                };
            },
        });
    });
    await act(async () => tree!.update(list(inset)));
    const applyInset = (bottom: number) =>
        act(async () => {
            ref.current!.reportContentInset({ bottom });
            tree!.update(list());
        });
    const frame = (ms = 16) => act(async () => clock.tick(ms));
    return { applyInset, commits, frame, ref, scrolls, unmount: () => act(() => tree!.unmount()) };
}

test("shows the measured end in one Android commit", async () => {
    const chat = await openChat();
    try {
        // One task mounts as one transaction, so the tall content has to outlive the first task.
        expect(chat.commits.at(-1)!.opacity).toBe(0);
        const reserved = chat.commits.at(-1)!.extent;
        await chat.frame();
        await chat.frame();
        const { contentLength, scroll } = chat.ref.current!.getState();
        const shown = chat.commits.findIndex((commit) => commit.opacity === 1);
        expect(scroll).toBe(contentLength - HEIGHT);
        // Android clamps the offset to the height that is already mounted.
        expect(reserved).toBeGreaterThanOrEqual(contentLength);
        expect(chat.commits[shown]).toEqual({ extent: contentLength, offset: scroll, opacity: 1 });
        expect(chat.scrolls).toEqual([]);
    } finally {
        chat.unmount();
    }
});

test("holds the space of an end inset until the Android scroll view has applied it", async () => {
    const inset = 90;
    const chat = await openChat({ inset });
    try {
        await chat.frame();
        await chat.frame();
        const { contentLength, scroll } = chat.ref.current!.getState();
        const shown = { extent: contentLength, offset: contentLength - HEIGHT, opacity: 1 };
        expect(chat.commits.at(-1)).toEqual(shown);
        // Rows above could shrink the content while the space is held twice, so they wait.
        const { startBuffered } = chat.ref.current!.getState();
        await chat.frame(200);
        expect(chat.ref.current!.getState().startBuffered).toBe(startBuffered);
        await chat.applyInset(inset);
        expect(chat.commits.at(-1)).toEqual({ ...shown, extent: contentLength - inset });
        expect(chat.ref.current!.getState()).toMatchObject({ contentLength, scroll });
        expect(chat.scrolls).toEqual([]);
    } finally {
        chat.unmount();
    }
});

test.each(["android", "ios"] as const)("mounts only the tall rows that show at the end on %s", async (os) => {
    // The estimate is far too low, and the last row says nothing about the size of the others.
    const status = LENGTH - 1;
    const chat = await openChat({
        getItemType: (item) => (item === status ? "status" : "message"),
        os,
        size: (index) => (index === status ? 48 : 1500),
    });
    try {
        await chat.frame();
        await chat.frame();
        const { contentLength, scroll } = chat.ref.current!.getState();
        expect(chat.commits.at(-1)).toEqual({ extent: contentLength, offset: contentLength - HEIGHT, opacity: 1 });
        expect(scroll).toBe(contentLength - HEIGHT);
        expect([...rendered].sort()).toEqual([status - 1, status]);
        expect(chat.scrolls).toEqual([]);
    } finally {
        chat.unmount();
    }
});

test("replaces the start offset of a short iOS list after its first mount", async () => {
    const chat = await openChat({ length: 2, os: "ios" });
    try {
        // iOS keeps the first offset of a mount, so the final one has to come in a later task.
        expect(chat.commits.at(-1)).toMatchObject({ offset: 300, opacity: 0 });
        await chat.frame();
        expect(chat.commits.at(-1)).toMatchObject({ offset: 0, opacity: 1 });
        expect(chat.scrolls).toEqual([]);
    } finally {
        chat.unmount();
    }
});
