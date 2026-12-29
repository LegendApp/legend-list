import * as React from "react";
import { PixelRatio, Platform, ScrollView, View } from "react-native";

import { LegendList } from "@/experimental/react-native";
import type { Handle } from "@/experimental/useViewport";
import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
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
        ref = React.createRef<Handle>(),
        missingRow,
        coalesced,
        lastIndex,
        viewOffset,
        ...listProps
    }: {
        coalesced?: boolean;
        missingRow?: number;
        inset?: number;
        anchorIndex?: number;
        lastIndex?: boolean;
        viewOffset?: number;
        ref?: React.RefObject<Handle | null>;
        alignItemsAtEnd?: boolean;
        anchoredEndSpace?: { anchorIndex: number };
        contentContainerStyle?: { rowGap: number };
        data?: number[];
        numColumns?: number;
        drawDistance?: number;
        getFixedItemSize?: (item: number) => number;
        onItemSizeChanged?: () => void;
        onReady?: () => void;
        recycleItems?: boolean;
        estimatedListSize?: { height: number; width: number };
        getItemType?: (item: unknown, index: number) => string;
        maintainScrollAtEnd?: boolean;
        maintainVisibleContentPosition?: boolean;
        onContentSizeChange?: (width: number, height: number) => void;
    } = {},
) {
    const rendered: number[] = [];
    const commits: Commit[] = [];
    const commands: number[] = [];
    const native = { extent: 0, offset: 0 };
    let padding = 0;
    let applied: number | undefined;
    let anchored = 0;
    let mounted = false;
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
    const custom = inset !== undefined && {
        anchoredEndSpace: anchorIndex === undefined ? undefined : { anchorIndex },
        anchoredEndSpaceOwnerInternal: "scroll" as const,
        contentExtentComponentInternal: anchorIndex === undefined ? undefined : Extent,
        initialContentInsetEndInternal: inset,
        renderScrollComponent: (props: object) => <ScrollView {...props} />,
    };
    const list = () => (
        <React.Profiler id="list" onRender={record}>
            <LegendList
                data={Array.from({ length: 200 }, (_, i) => i)}
                estimatedItemSize={150}
                {...listProps}
                initialScrollAtEnd={!lastIndex}
                initialScrollIndex={lastIndex ? { index: 199, viewOffset, viewPosition: 1 } : undefined}
                keyExtractor={String}
                ref={ref as never}
                renderItem={({ item }) => {
                    rendered.push(item);
                    return <View />;
                }}
                synchronous={lastIndex ? { getController: () => () => null } : undefined}
                {...(custom as object)}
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
    // A busy main thread runs a command only after the commits that JS sent after it.
    const frame = (busy = false) => {
        const { extent, offset } = native;
        let shift = 0;
        // Fabric retries a command for a view that is not there yet once that view has mounted.
        const retried = mounted ? [] : commands.splice(0);
        const sent = commands.splice(0);
        if (!busy) for (const y of sent) native.offset = clamp(y);
        let previous = extent;
        // Commits that arrive together can mount as one. A new scroll view keeps its offset until it has content.
        const mounting = commits.splice(0).slice(coalesced && mounted ? -1 : 0);
        mounted = true;
        for (const commit of mounting) {
            if (commit.opacity === 0) previous = commit.extent;
            // Android applies props, and with them the offset, before the new layout.
            if (commit.offset !== undefined && commit.offset !== applied) {
                applied = commit.offset;
                const ratio = PixelRatio.get();
                native.offset = clamp(Math.trunc(commit.offset * ratio) / ratio);
            }
            native.extent = commit.extent;
            native.offset = clamp(native.offset);
            shift += commit.anchor - anchored;
            anchored = commit.anchor;
        }
        // Android follows the marker once every commit of the frame has mounted.
        native.offset = clamp(native.offset + shift);
        for (const y of busy ? sent : retried) native.offset = clamp(y);
        // The scroll event still carries the size from before these commits.
        if (native.offset !== offset) scrolled(previous);
        if (native.extent !== extent) act(() => surface().onContentSizeChange(WIDTH, native.extent));
        act(() => clock.advance(16));
    };
    act(() => {
        tree = TestRenderer.create(<View />, {
            createNodeMock: (element) => {
                if (element.type === "ScrollView") return host;
                const index = rowIn(element);
                if (index !== undefined && index === missingRow) return { measure: () => {} };
                return { measure: (read: Measure) => read(0, 0, WIDTH, index === undefined ? 0 : sizeOf(index)) };
            },
        });
    });
    act(() => tree!.update(list()));
    const applyInset = (bottom = inset!) => {
        padding = bottom;
        act(() => ref.current!.reportContentInset({ bottom }));
    };
    const load = (data: number[]) => {
        listProps.data = data;
        act(() => tree!.update(list()));
    };
    // The keyboard controller changes the padding and moves the content before the list hears about the inset.
    const moveKeyboard = (offset: number, bottom: number) => {
        padding = bottom;
        native.offset = clamp(offset);
        scrolled();
    };
    const lastRowTop = () => {
        const row = tree!.root.findAll(
            (node) => node.type === (View as never) && node.props.style?.top === "100%" && rowIn(node) === 199,
        )[0];
        return native.extent + row.props.style.marginTop - native.offset;
    };
    return {
        applyInset,
        commands,
        commits,
        frame,
        lastRowTop,
        load,
        moveKeyboard,
        native,
        ref,
        rendered,
        unmount: () => act(() => tree!.unmount()),
    };
}

test("shows the measured end in the first Android frame", () => {
    const chat = openChat((index) => 80 + (index % 5) * 40);
    try {
        const { contentLength, scroll } = chat.ref.current!.getState();
        const [before, shown] = chat.commits.slice(-2);
        expect(before.opacity).toBe(0);
        // The offset is clamped to the height that is already mounted.
        expect(before.extent).toBeGreaterThanOrEqual(scroll + HEIGHT);
        expect(shown).toEqual({ anchor: 0, extent: contentLength, offset: expect.closeTo(scroll, 0), opacity: 1 });
        chat.frame();
        expect(chat.native).toEqual({ extent: contentLength, offset: contentLength - HEIGHT });
    } finally {
        chat.unmount();
    }
});

test("shows the nearest pixel to a fractional end", () => {
    const chat = openChat(() => 100.0045);
    try {
        chat.frame();
        // Cutting the offset down would stop one pixel before the end.
        expect(chat.native.offset).toBeCloseTo(200 * 100.0045 - HEIGHT, 1);
    } finally {
        chat.unmount();
    }
});

test("a scroll that onReady asks for is not lost in the reveal", async () => {
    const list = React.createRef<Handle>();
    let offset = 0;
    const chat = openChat(() => 150, {
        maintainScrollAtEnd: true,
        onReady: () => {
            offset = list.current!.getState().scroll - 100;
            void list.current!.scrollToOffset({ animated: false, offset });
        },
        ref: list,
    });
    try {
        for (let i = 0; i < 40; i++) {
            chat.frame();
            await Promise.resolve();
        }
        expect(offset).toBe(200 * 150 - HEIGHT - 100);
        expect(chat.native.offset).toBe(offset);
        expect(list.current!.getState().scroll).toBe(offset);
    } finally {
        chat.unmount();
    }
});

test("returns to the end when Android applies an end write after the rows have grown again", () => {
    const sizes = new Map<number, number>();
    const chat = openChat((index) => sizes.get(index) ?? 150, {
        maintainScrollAtEnd: true,
        maintainVisibleContentPosition: true,
    });
    const resize = (index: number, height: number) => {
        sizes.set(index, height);
        act(() => chat.ref.current!.setItemSize(String(index), { height, width: WIDTH }));
    };
    try {
        for (let i = 0; i < 40; i++) chat.frame();
        // The shrink sends a command. The growth after it moves the anchor.
        resize(198, 100);
        resize(199, 300);
        chat.frame(true);
        for (let i = 0; i < 20; i++) chat.frame();
        const { contentLength } = chat.ref.current!.getState();
        expect(chat.native).toEqual({ extent: contentLength, offset: contentLength - HEIGHT });
    } finally {
        chat.unmount();
    }
});

test("rounding the first offset to a pixel does not stop following the end", () => {
    const ratio = PixelRatio.get;
    PixelRatio.get = () => 2.625;
    const chat = openChat(() => 151, {
        data: Array.from({ length: 199 }, (_, i) => i),
        estimatedListSize: { height: HEIGHT, width: 360 },
        getFixedItemSize: () => 151,
        maintainScrollAtEnd: true,
    });
    try {
        chat.frame();
        expect(chat.ref.current!.getState().isFollowingEnd).toBe(true);
    } finally {
        chat.unmount();
        PixelRatio.get = ratio;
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

test("stays at the end when rows fold and grow while the keyboard closes", () => {
    const sizes = new Map<number, number>();
    const all = Array.from({ length: 60 }, (_, i) => i);
    const chat = openChat((index) => sizes.get(index) ?? 150, {
        alignItemsAtEnd: true,
        data: all,
        inset: 120,
        maintainScrollAtEnd: true,
        maintainVisibleContentPosition: true,
    });
    const end = () => chat.native.extent + 120 - HEIGHT;
    const frames = (count: number) => {
        for (let i = 0; i < count; i++) chat.frame();
    };
    const list = () => chat.ref.current as unknown as Record<string, (inset: { bottom: number }) => void>;
    try {
        chat.applyInset();
        frames(40);
        expect(chat.native.offset).toBe(end());
        act(() => list().reportContentInsetForScrollInternal({ bottom: 380 }));
        chat.moveKeyboard(chat.native.offset + 260, 380);
        frames(5);
        // The controller moves the content back. Its smaller inset has yet to reach the list.
        chat.moveKeyboard(chat.native.offset - 100, 380);
        chat.load(all.slice(10));
        chat.frame();
        chat.moveKeyboard(end(), 120);
        frames(3);
        // The list still counts the keyboard, so it follows an end that native cannot reach.
        sizes.set(57, 160);
        act(() => chat.ref.current!.setItemSize("57", { height: 160, width: WIDTH }));
        frames(1);
        sizes.set(59, 360);
        act(() => {
            list().reportContentInset({ bottom: 120 });
            chat.ref.current!.setItemSize("59", { height: 360, width: WIDTH });
        });
        // Another row grows before the new height has mounted.
        sizes.set(58, 180);
        act(() => chat.ref.current!.setItemSize("58", { height: 180, width: WIDTH }));
        // A reply that streams would move the end again before a delayed write.
        frames(4);
        expect(chat.native.offset).toBe(end());
        expect(chat.ref.current!.getState().isAtEnd).toBe(true);
    } finally {
        chat.unmount();
    }
});

test("clearing a reported inset does not restore the opening estimate", () => {
    const chat = openChat(() => 150, { inset: 90 });
    try {
        chat.frame();
        chat.applyInset();
        chat.frame();
        act(() => chat.ref.current!.reportContentInset());
        chat.frame();
        expect(chat.ref.current!.getState().contentLength).toBe(200 * 150);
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
    // From a random chat that stopped 80 points short of its end. Android reports its fractional end as a
    // whole pixel, which is not a move away from the end.
    const tail = [188, 83, 83, 41, 230, 230, 83, 104, 188, 209, 104, 41, 83, 230.1];
    const chat = openChat((index) => tail[index - (200 - tail.length)] ?? 120);
    try {
        for (let i = 0; i < 20; i++) {
            chat.frame();
            expect(Math.abs(chat.native.extent - chat.native.offset - HEIGHT)).toBeLessThan(1);
        }
        const { contentLength, isAtEnd } = chat.ref.current!.getState();
        expect(chat.native.extent).toBeCloseTo(contentLength);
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

const own = (_: unknown, index: number) => `type-${index}`;
test.each([
    // Two measured rows leave space for two rows at the estimate, but only one shows.
    ["rows of their own types", { getItemType: own }, () => 270, 200 * 270],
    ["an anchored end space", { anchoredEndSpace: { anchorIndex: 198 }, drawDistance: 0 }, () => 250, 200 * 250 + 200],
    ["a last row taller than the screen", {}, (index: number) => (index === 199 ? 720 : 400), 200 * 560],
])("settles the estimate for the rows above before the end shows with %s", (_, props, sizeOf, extent) => {
    const chat = openChat(sizeOf, props);
    try {
        // A later estimate would move the end by about the height of the whole list, away from the native offset.
        expect(chat.commits.at(-1)).toMatchObject({ extent, opacity: 1 });
        chat.frame();
        expect(chat.native.extent - chat.native.offset).toBe(HEIGHT);
    } finally {
        chat.unmount();
    }
});

test("mounts every visible row before the end shows when rows have a gap", () => {
    const measured = new Set<number>();
    const sizeOf = (index: number) => {
        measured.add(index);
        return 300;
    };
    const chat = openChat(sizeOf, { contentContainerStyle: { rowGap: 50 }, drawDistance: 0 });
    try {
        expect(chat.commits.at(-1)!.opacity).toBe(1);
        // Two rows and their gap leave 50 points of the screen to a third row.
        expect(measured).toContain(197);
    } finally {
        chat.unmount();
    }
});

test("opens an empty list without asking for the size of a missing item", () => {
    const chat = openChat(() => 50, { data: [], getFixedItemSize: (item) => item.valueOf() });
    try {
        expect(chat.commits.at(-1)!.opacity).toBe(1);
    } finally {
        chat.unmount();
    }
});

for (const coalesced of [false, true])
    for (const keep of [true, false])
        test(`opens at the end when rows arrive after an empty Android list has shown (${coalesced ? "one mount" : "two mounts"}, anchor ${keep})`, () => {
            const chat = openChat((index) => 80 + (index % 5) * 40, {
                coalesced,
                data: [],
                maintainScrollAtEnd: true,
                maintainVisibleContentPosition: keep,
            });
            try {
                for (let i = 0; i < 40; i++) chat.frame();
                expect(chat.commits).toEqual([]);
                chat.load(Array.from({ length: 200 }, (_, i) => i));
                // The rows stay hidden until they are measured.
                expect(chat.commits[0].opacity).toBe(0);
                expect(chat.commits.at(-1)!.opacity).toBe(1);
                chat.frame();
                const { contentLength } = chat.ref.current!.getState();
                // The anchor shows the end in the first frame. Without it a command follows the rows.
                if (keep) expect(chat.native).toEqual({ extent: contentLength, offset: contentLength - HEIGHT });
                for (let i = 0; i < 40; i++) chat.frame();
                const settled = chat.ref.current!.getState().contentLength;
                expect(chat.native).toEqual({ extent: settled, offset: settled - HEIGHT });
                expect(chat.ref.current!.getState().isFollowingEnd).toBe(true);
            } finally {
                chat.unmount();
            }
        });

// A jump out of the mounted rows and a short one inside them.
for (const coalesced of [false, true])
    for (const keep of [true, false])
        for (const target of [5000, 200 * 150 - HEIGHT - 100])
            test(`a scroll to ${target} that onReady asks for is not lost when rows arrive late (${coalesced ? "one mount" : "two mounts"}, anchor ${keep})`, () => {
                const ref = React.createRef<Handle>();
                const chat = openChat(() => 150, {
                    coalesced,
                    data: [],
                    maintainScrollAtEnd: true,
                    maintainVisibleContentPosition: keep,
                    onReady: () => void ref.current!.scrollToOffset({ animated: false, offset: target }),
                    ref,
                });
                try {
                    for (let i = 0; i < 40; i++) chat.frame();
                    chat.load(Array.from({ length: 200 }, (_, i) => i));
                    for (let i = 0; i < 60; i++) chat.frame();
                    expect([chat.native.offset, ref.current!.getState().scroll]).toEqual([target, target]);
                    // The empty host never displayed rows at its old offset.
                    expect(chat.rendered).not.toContain(0);
                } finally {
                    chat.unmount();
                }
            });

for (const coalesced of [false, true])
    test(`opens at the end when the first rows are replaced before they show (${coalesced ? "one mount" : "two mounts"})`, () => {
        const chat = openChat(() => 150, { coalesced, maintainScrollAtEnd: true, missingRow: 199 });
        try {
            chat.load([]);
            chat.load(Array.from({ length: 150 }, (_, i) => i));
            for (let i = 0; i < 60; i++) chat.frame();
            expect(chat.native).toEqual({ extent: 150 * 150, offset: 150 * 150 - HEIGHT });
        } finally {
            chat.unmount();
        }
    });

test("opens a short list at the bottom when its first row has no height", () => {
    const chat = openChat((index) => (index ? 100 : 0), { alignItemsAtEnd: true, data: [0, 1, 2] });
    try {
        expect(chat.commits.at(-1)!.opacity).toBe(1);
    } finally {
        chat.unmount();
    }
});

test("fills past rows without a height in groups", () => {
    const chat = openChat((index) => (index > 159 ? 0 : 100));
    try {
        expect(chat.commits.at(-1)!.opacity).toBe(1);
        expect(chat.commits.length).toBeLessThan(15);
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
        expect([...measured].sort((a, b) => a - b)).toEqual([198, 199]);
        chat.frame();
        expect(chat.native.extent - chat.native.offset).toBe(HEIGHT);
    } finally {
        chat.unmount();
    }
});

test("mounts one row of a new type at a time when many short rows of another type follow it", () => {
    const measured = new Set<number>();
    const chat = openChat(
        (index) => {
            measured.add(index);
            return index > 189 ? 40 : 800;
        },
        { getItemType: (_, index) => (index > 189 ? "text" : "image") },
    );
    try {
        expect(chat.commits.at(-1)!.opacity).toBe(1);
        expect(Math.min(...measured)).toBe(189);
    } finally {
        chat.unmount();
    }
});

test.each(["android", "ios"])("fills the %s window if the last measurement never arrives", (os) => {
    Object.assign(Platform, { OS: os });
    const now = spyOn(performance, "now").mockImplementation(() => clock.now);
    const measured = new Set<number>();
    const chat = openChat(
        (index) => {
            measured.add(index);
            return 50;
        },
        { missingRow: 199 },
    );
    try {
        for (let i = 0; i < 32; i++) chat.frame();
        expect(chat.native.extent).toBeLessThan(500_000);
        expect(measured.has(198)).toBe(true);
        expect(measured.has(188)).toBe(true);
    } finally {
        now.mockRestore();
        chat.unmount();
    }
});

test.each([undefined, 0])("mounts the measured last index without a scroll command (inset %s)", (inset) => {
    const chat = openChat((index) => 80 + (index % 5) * 40, { inset, lastIndex: true, maintainScrollAtEnd: true });
    try {
        const { scroll, contentLength } = chat.ref.current!.getState();
        expect(scroll).toBeGreaterThan(0);
        expect(chat.commits.at(-1)?.opacity).toBe(1);
        expect(chat.commands).toEqual([]);
        chat.frame();
        expect(chat.native.offset).toBeCloseTo(contentLength - HEIGHT, 0);
        expect(chat.commands).toEqual([]);
    } finally {
        chat.unmount();
    }
});

test("onReady can override a mounted last-index offset", async () => {
    const listRef = React.createRef<Handle>();
    const chat = openChat(() => 150, {
        inset: 0,
        lastIndex: true,
        maintainScrollAtEnd: true,
        onReady: () => {
            void listRef.current!.scrollToOffset({ animated: false, offset: 29200 });
        },
        ref: listRef,
    });
    try {
        for (let i = 0; i < 40; i++) {
            chat.frame();
            await Promise.resolve();
        }
        expect(chat.native.offset).toBe(29200);
        expect(listRef.current!.getState().scroll).toBe(29200);
    } finally {
        chat.unmount();
    }
});

test("a last-index target with an explicit gap keeps normal placement", () => {
    const chat = openChat(() => 150, { lastIndex: true, viewOffset: 20 });
    try {
        expect(chat.commits.every((commit) => commit.extent < 500000)).toBe(true);
        expect(chat.commands.length).toBeGreaterThan(0);
    } finally {
        chat.unmount();
    }
});

test("a missing row measurement cannot leave a last-index chat hidden", () => {
    const chat = openChat(() => 150, { lastIndex: true, missingRow: 199 });
    try {
        expect(chat.commits.at(-1)?.opacity).toBe(0);
        act(() => clock.advance(449));
        expect(chat.commits.at(-1)?.opacity).toBe(0);
        act(() => clock.advance(1));
        expect(chat.commits.at(-1)?.opacity).toBe(1);
        expect(chat.commands).toEqual([]);
    } finally {
        chat.unmount();
    }
});

for (const numColumns of [1, 2])
    test(`the first Android extent can hold the learned end with ${numColumns} columns`, () => {
        const chat = openChat(() => 180, {
            data: Array.from({ length: 10000 }, (_, i) => i),
            maintainScrollAtEnd: true,
            numColumns,
        });
        try {
            const shown = chat.commits.at(-1)!;
            expect(shown.opacity).toBe(1);
            expect(shown.extent).toBeGreaterThan(500000);
            expect(chat.commits[0].extent).toBeGreaterThanOrEqual(shown.extent);
            expect(chat.commands).toHaveLength(0);
        } finally {
            chat.unmount();
        }
    });
