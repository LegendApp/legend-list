import * as React from "react";
import { Platform, ScrollView, View } from "react-native";

import { LegendList } from "@/experimental/react-native";
import type { Handle } from "@/experimental/useViewport";
import { afterEach, beforeEach, expect, test } from "bun:test";
import { act } from "../helpers/testingLibrary";
import TestRenderer, { type ReactTestRenderer } from "../helpers/testRenderer";
import { installFakeClock } from "../helpers/webScrollHarness";

const HEIGHT = 700;
const WIDTH = 360;
const system = Platform.OS;
let clock: ReturnType<typeof installFakeClock>;

// The shared mocks drop refs. These rows and their host measure through them.
type Mock = { render: (props: object, ref: React.Ref<unknown>) => React.ReactNode };
const mocks: [string, Mock][] = [
    ["View", View as never],
    ["ScrollView", ScrollView as never],
];
const renders = mocks.map(([, component]) => component.render);

beforeEach(() => {
    Object.assign(Platform, { OS: "android" });
    clock = installFakeClock();
    for (const [name, component] of mocks)
        component.render = (props, ref) => React.createElement(name, { ...props, ref } as object);
});
afterEach(() => {
    clock.restore();
    mocks.forEach(([, component], i) => {
        component.render = renders[i];
    });
    Object.assign(Platform, { OS: system });
});

const rowIn = (node: any): number | undefined => {
    for (const child of [node?.props?.children].flat(4)) {
        if (typeof child?.props?.item === "number") return child.props.item;
        const found = child?.props && rowIn(child);
        if (found !== undefined) return found;
    }
};

type Measure = (x: number, y: number, width: number, height: number) => void;
type Commit = { extent: number; offset?: number; opacity: number };

/** A Fabric host: rows measure synchronously, and each frame runs its commands before its commits. */
function openChat(sizeOf: (index: number) => number, length = 200, inset?: number) {
    const ref = React.createRef<Handle>();
    const commits: Commit[] = [];
    const commands: number[] = [];
    const native = { extent: 0, offset: 0 };
    let padding = 0;
    let applied: number | undefined;
    let tree: ReactTestRenderer | undefined;
    const surface = () => tree!.root.findByType(ScrollView as never).props as any;
    const layerStyle = () =>
        tree!.root.findAll((n) => n.type === (View as never) && n.props.style?.opacity !== undefined)[0]?.props.style;
    const record = () => {
        if (!tree) return;
        const { height = 0, opacity } = layerStyle();
        commits.push({ extent: height, offset: surface().contentOffset?.y, opacity });
    };
    // A scroll component that owns the end inset, such as the one that follows the keyboard.
    const custom = (pending?: number) =>
        inset !== undefined && {
            anchoredEndSpaceOwnerInternal: "scroll" as const,
            pendingContentInsetEndInternal: pending,
            renderScrollComponent: (props: object) => <ScrollView {...props} />,
        };
    const list = (pending?: number) => (
        <React.Profiler id="list" onRender={record}>
            <LegendList
                data={Array.from({ length }, (_, i) => i)}
                estimatedItemSize={150}
                initialScrollAtEnd
                keyExtractor={String}
                ref={ref as never}
                renderItem={() => <View />}
                {...(custom(pending) as object)}
            />
        </React.Profiler>
    );
    const host = {
        measure: (read: Measure) => read(0, 0, WIDTH, HEIGHT),
        scrollTo: ({ y }: { y: number }) => commands.push(y),
    };
    const clamp = (y: number) => Math.max(0, Math.min(y, native.extent + padding - HEIGHT));
    const scrolled = (extent = native.extent) =>
        act(() =>
            surface().onScroll({
                nativeEvent: {
                    contentOffset: { x: 0, y: native.offset },
                    contentSize: { height: extent, width: WIDTH },
                    layoutMeasurement: { height: HEIGHT, width: WIDTH },
                },
            }),
        );
    const frame = () => {
        const { extent, offset } = native;
        for (const y of commands.splice(0)) native.offset = clamp(y);
        for (const commit of commits.splice(0)) {
            // Android applies props, and with them the offset, before the new layout.
            if (commit.offset !== undefined && commit.offset !== applied) {
                applied = commit.offset;
                native.offset = clamp(commit.offset);
            }
            native.extent = commit.extent;
            native.offset = clamp(native.offset);
        }
        // The scroll event still carries the size from before these commits.
        if (native.offset !== offset) scrolled(extent);
        if (native.extent !== extent) act(() => surface().onContentSizeChange(WIDTH, native.extent));
        act(() => clock.advance(16));
    };
    act(() => {
        tree = TestRenderer.create(<View />, {
            createNodeMock: (element) => {
                if (element.type === "ScrollView") return host;
                const index = rowIn(element);
                return { measure: (read: Measure) => read(0, 0, WIDTH, index === undefined ? 0 : sizeOf(index)) };
            },
        });
    });
    act(() => tree!.update(list(inset)));
    const applyInset = () => {
        padding = inset!;
        act(() => {
            ref.current!.reportContentInset({ bottom: inset! });
            tree!.update(list());
        });
    };
    return { applyInset, commits, frame, native, ref, unmount: () => act(() => tree!.unmount()) };
}

test("shows the measured end in the first Android frame", () => {
    const chat = openChat((index) => 80 + (index % 5) * 40);
    try {
        const { contentLength, scroll } = chat.ref.current!.getState();
        const [before, shown] = chat.commits.slice(-2);
        expect(before.opacity).toBe(0);
        // The offset is clamped to the height that is already mounted.
        expect(before.extent).toBeGreaterThanOrEqual(scroll + HEIGHT);
        expect(shown).toEqual({ extent: contentLength, offset: scroll, opacity: 1 });
        chat.frame();
        expect(chat.native).toEqual({ extent: contentLength, offset: contentLength - HEIGHT });
    } finally {
        chat.unmount();
    }
});

test("holds the space of an end inset until the Android scroll view has applied it", () => {
    const inset = 90;
    const chat = openChat((index) => 80 + (index % 5) * 40, 200, inset);
    try {
        chat.frame();
        const { contentLength } = chat.ref.current!.getState();
        const offset = contentLength - HEIGHT;
        expect(chat.native).toEqual({ extent: contentLength, offset });
        chat.applyInset();
        for (let i = 0; i < 5; i++) {
            chat.frame();
            expect(chat.native).toEqual({ extent: contentLength - inset, offset });
        }
    } finally {
        chat.unmount();
    }
});

test("stays at the Android end when measuring rows above first shrinks and then grows the content", () => {
    // From a random chat that stopped 80 points short of its end.
    const tail = [188, 83, 83, 41, 230, 230, 83, 104, 188, 209, 104, 41, 83, 230];
    const chat = openChat((index) => tail[index - (200 - tail.length)] ?? 120);
    try {
        for (let i = 0; i < 20; i++) chat.frame();
        const { contentLength, isAtEnd } = chat.ref.current!.getState();
        expect(chat.native).toEqual({ extent: contentLength, offset: contentLength - HEIGHT });
        expect(isAtEnd).toBe(true);
    } finally {
        chat.unmount();
    }
});
