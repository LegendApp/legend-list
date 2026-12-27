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
type Commit = { anchor: number; extent: number; offset?: number; opacity: number };

/** A Fabric host: rows measure synchronously, and each frame runs its commands before its commits. */
function openChat(
    sizeOf: (index: number) => number,
    {
        inset,
        anchorIndex,
        ...listProps
    }: {
        inset?: number;
        anchorIndex?: number;
        alignItemsAtEnd?: boolean;
        recycleItems?: boolean;
        estimatedListSize?: { height: number; width: number };
        getItemType?: (item: unknown, index: number) => string;
        maintainScrollAtEnd?: boolean;
        onContentSizeChange?: (width: number, height: number) => void;
    } = {},
) {
    const ref = React.createRef<Handle>();
    const commits: Commit[] = [];
    const commands: number[] = [];
    const native = { extent: 0, offset: 0 };
    let padding = 0;
    let applied: number | undefined;
    let anchored = 0;
    let tree: ReactTestRenderer | undefined;
    const surface = () => tree!.root.findByType(ScrollView as never).props as any;
    const layerStyle = () =>
        tree!.root.findAll((n) => n.type === (View as never) && n.props.style?.opacity !== undefined)[0]?.props.style;
    // The marker that maintainVisibleContentPosition follows.
    const anchor = (): number =>
        tree!.root.findAll((n) => n.type === (View as never) && n.props.style?.top === 10_000_000)[0]?.props.style
            .transform[0].translateY ?? 0;
    // Simulate a delayed shrink by retaining the largest minimum throughout the test.
    let minimum = 0;
    function Extent({ children, committedSize }: React.PropsWithChildren<{ committedSize: number }>) {
        React.useLayoutEffect(() => {
            minimum = Math.max(minimum, committedSize);
        }, [committedSize]);
        return <>{children}</>;
    }
    const record = () => {
        if (!tree) return;
        const { height = 0, opacity } = layerStyle();
        if (opacity === 0 && listProps.onContentSizeChange) surface().onContentSizeChange(WIDTH, height);
        commits.push({
            anchor: anchor(),
            extent: Math.max(height, minimum),
            offset: surface().contentOffset?.y,
            opacity,
        });
    };
    // A scroll component that owns the end inset, such as the one that follows the keyboard.
    const custom = (pending?: number) =>
        inset !== undefined && {
            anchoredEndSpace: anchorIndex === undefined ? undefined : { anchorIndex },
            anchoredEndSpaceOwnerInternal: "scroll" as const,
            contentExtentComponentInternal: anchorIndex === undefined ? undefined : Extent,
            pendingContentInsetEndInternal: pending,
            renderScrollComponent: (props: object) => <ScrollView {...props} />,
        };
    const list = (pending?: number) => (
        <React.Profiler id="list" onRender={record}>
            <LegendList
                data={Array.from({ length: 200 }, (_, i) => i)}
                estimatedItemSize={150}
                {...listProps}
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
        let shift = 0;
        for (const y of commands.splice(0)) native.offset = clamp(y);
        for (const commit of commits.splice(0)) {
            // Android applies props, and with them the offset, before the new layout.
            if (commit.offset !== undefined && commit.offset !== applied) {
                applied = commit.offset;
                native.offset = clamp(commit.offset);
            }
            native.extent = commit.extent;
            native.offset = clamp(native.offset);
            shift += commit.anchor - anchored;
            anchored = commit.anchor;
        }
        // Android follows the marker once every commit of the frame has mounted.
        native.offset = clamp(native.offset + shift);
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
    const applyInset = (bottom = inset!) => {
        padding = bottom;
        act(() => {
            ref.current!.reportContentInset({ bottom });
            tree!.update(list());
        });
    };
    const lastRowTop = () => {
        const row = tree!.root.findAll(
            (node) => node.type === (View as never) && node.props.style?.top === "100%" && rowIn(node) === 199,
        )[0];
        return native.extent + row.props.style.marginTop - native.offset;
    };
    return { applyInset, commits, frame, lastRowTop, native, ref, unmount: () => act(() => tree!.unmount()) };
}

test("shows the measured end in the first Android frame", () => {
    const chat = openChat((index) => 80 + (index % 5) * 40);
    try {
        const { contentLength, scroll } = chat.ref.current!.getState();
        const [before, shown] = chat.commits.slice(-2);
        expect(before.opacity).toBe(0);
        // The offset is clamped to the height that is already mounted.
        expect(before.extent).toBeGreaterThanOrEqual(scroll + HEIGHT);
        expect(shown).toEqual({ anchor: 0, extent: contentLength, offset: scroll, opacity: 1 });
        chat.frame();
        expect(chat.native).toEqual({ extent: contentLength, offset: contentLength - HEIGHT });
    } finally {
        chat.unmount();
    }
});

test("reports the measured content height without exposing the Android reservation", () => {
    const heights: number[] = [];
    const chat = openChat(() => 150, { onContentSizeChange: (_, height) => heights.push(height) });
    try {
        chat.frame();
        expect(heights).toEqual([200 * 150]);
    } finally {
        chat.unmount();
    }
});

test("keeps the Android reservation out of the anchored keyboard wrapper during a delayed shrink", () => {
    const heights: number[] = [];
    const chat = openChat(() => 120, {
        anchorIndex: 190,
        inset: 90,
        onContentSizeChange: (_, height) => heights.push(height),
    });
    try {
        chat.frame();
        expect(heights).toEqual([chat.ref.current!.getState().contentLength]);
    } finally {
        chat.unmount();
    }
});

test("reserves the full anchored gap until Android applies the keyboard inset", () => {
    const chat = openChat(() => 120, { alignItemsAtEnd: true, anchorIndex: 199, inset: 90, recycleItems: true });
    try {
        chat.frame();
        const offset = chat.ref.current!.getState().contentLength - HEIGHT;
        expect(chat.native).toEqual({ extent: offset + HEIGHT, offset });
        expect(chat.lastRowTop()).toBe(0);
        chat.applyInset(HEIGHT - 120);
        chat.frame();
        expect(chat.native).toEqual({ extent: offset + 120, offset });
        expect(chat.lastRowTop()).toBe(0);
    } finally {
        chat.unmount();
    }
});

test("applies the first Android offset even when both estimates are exact", () => {
    const chat = openChat(() => 150, {
        estimatedListSize: { height: HEIGHT, width: WIDTH },
        maintainScrollAtEnd: true,
    });
    try {
        chat.frame();
        expect(chat.native.offset).toBe(200 * 150 - HEIGHT);
    } finally {
        chat.unmount();
    }
});

test("holds the space of an end inset until the Android scroll view has applied it", () => {
    const inset = 90;
    const chat = openChat((index) => 80 + (index % 5) * 40, { inset });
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

test("keeps recycled bottom-aligned rows above the composer during inset handoff", () => {
    const inset = 90;
    const chat = openChat(() => 150, { alignItemsAtEnd: true, inset, recycleItems: true });
    try {
        chat.frame();
        expect(chat.lastRowTop()).toBe(HEIGHT - inset - 150);
        chat.applyInset();
        chat.frame();
        expect(chat.lastRowTop()).toBe(HEIGHT - inset - 150);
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

test.each([
    ["a taller row", 400],
    ["a shorter row", 40],
])("keeps the end in every Android frame when %s above it measures after the reveal", (_, above) => {
    const chat = openChat((index) => (index > 193 ? 120 : above));
    try {
        for (let i = 0; i < 20; i++) {
            chat.frame();
            expect(chat.native.extent - chat.native.offset).toBe(HEIGHT);
        }
        // Native moved the offset with the rows, so no later command can move them again.
        expect(chat.ref.current!.getState().isAtEnd).toBe(true);
    } finally {
        chat.unmount();
    }
});

test("settles the estimate for the rows above before the end shows", () => {
    // Two measured rows leave space for two rows at the estimate, but only one shows.
    const chat = openChat(() => 270, { getItemType: (_, index) => `type-${index}` });
    try {
        // A later estimate would move the end by about the height of the whole list, away from the native offset.
        expect(chat.commits.at(-1)).toMatchObject({ extent: 200 * 270, opacity: 1 });
        chat.frame();
        expect(chat.native.extent - chat.native.offset).toBe(HEIGHT);
    } finally {
        chat.unmount();
    }
});

test.each([
    ["another type", (_: unknown, index: number) => (index === 199 ? "short" : "tall")],
    ["the same type", undefined],
])("mounts only the rows that show at the end when tall rows precede a short row of %s", (_, getItemType) => {
    const measured = new Set<number>();
    const chat = openChat(
        (index) => {
            measured.add(index);
            return index === 199 ? 50 : 1500;
        },
        { getItemType },
    );
    try {
        expect(chat.commits.at(-1)!.opacity).toBe(1);
        expect([...measured].sort()).toEqual([198, 199]);
        chat.frame();
        expect(chat.native.extent - chat.native.offset).toBe(HEIGHT);
    } finally {
        chat.unmount();
    }
});
