import * as React from "react";
import { Platform } from "react-native";

import { LegendList } from "@/experimental/react-native";
import type { Handle } from "@/experimental/useViewport";
import type { DataSourceMutationBatch } from "@/types.base";
import { expect, test } from "bun:test";
import { act } from "../helpers/testingLibrary";
import TestRenderer, { type ReactTestRenderer } from "../helpers/testRenderer";
import { installFakeClock } from "../helpers/webScrollHarness";

type Item = { id: number };
const H = 500;
const GLIDE = 250;
const size = ({ id }: Item) => 40 + ((id * 37) % 5) * 14;
const ease = (t: number) => (1 - Math.cos(Math.PI * t)) / 2;

// A native chat host. The content grows a frame after React commits, animated commands restart the glide
// from rest and stop at the content's current end, and rows measure a frame after they render.
// React Native reports the end of a momentum scroll whenever a glide lands or Android cancels it.
// iOS also reports one after every instant write, and nothing at all for a command to the current offset.
function chat(
    os: "android" | "ios",
    fixed: boolean,
    animated = true,
    step = 16,
    keep = true,
    estimate = 60,
    near = 0.1,
) {
    const saved = Platform.OS;
    Object.assign(Platform, { OS: os });
    const clock = installFakeClock();
    const realDate = Date.now;
    const realPerf = performance.now;
    const base = realDate();
    Date.now = () => base + clock.now;
    performance.now = () => clock.now;
    const ref = React.createRef<Handle>();
    const commands: { animated?: boolean; at: number; y: number }[] = [];
    let rows: Item[] = Array.from({ length: 200 }, (_, i) => ({ id: i + 1000 }));
    let setRows!: (next: Item[]) => void;
    let dataKey = "first";
    let surface!: any;
    let y = 0;
    let extent = 0;
    let glide: { from: number; start: number; to: number } | undefined;
    let instant: number | undefined;
    let reversed = false;
    let paused = false;
    let marked = 0;
    let mounting = false;
    let afterCommit: (() => void) | undefined;
    let late = 0;
    let seen: { key: string; offset: number } | undefined;
    const queue: (() => void)[] = [];
    let ends = 1;
    const reached: number[] = [];
    const started: number[] = [];
    const rendered = new Set<Item>();
    const measured = new Set<Item>();
    const Host = React.forwardRef((props: any, forwarded) => {
        surface = props;
        React.useImperativeHandle(forwarded, () => ({
            getScrollResponder: () => ({ props: surface }),
            scrollTo: (to: { animated?: boolean; y: number }) => {
                commands.push({ ...to, at: clock.now });
                const from = instant ?? y;
                if (os === "ios" && to.y === from) return;
                if (to.animated) {
                    stop();
                    glide = { from, start: clock.now, to: to.y };
                    instant = undefined;
                    if (os === "android") queue.push(() => surface.onMomentumScrollBegin(event()));
                } else {
                    glide = undefined;
                    instant = to.y;
                    // Android runs a command before it mounts the rows of the same commit, within the old content.
                    if (os === "android" && mounting) {
                        y = Math.max(0, Math.min(to.y, extent - H));
                        instant = undefined;
                    }
                    if (os === "ios") {
                        const at = Math.max(0, Math.min(to.y, extent - H));
                        queue.push(() => {
                            surface.onScroll(event(at));
                            end(at);
                        });
                    }
                }
            },
        }));
        return <>{props.children}</>;
    });
    function App() {
        const [data, set] = React.useState(rows);
        setRows = set;
        React.useLayoutEffect(() => afterCommit?.(), [data]);
        return (
            <LegendList
                data={data}
                dataKey={dataKey}
                estimatedItemSize={estimate}
                getFixedItemSize={fixed ? size : undefined}
                initialScrollAtEnd
                keyExtractor={(item) => String(item.id)}
                maintainScrollAtEnd={animated ? { animated: true } : true}
                maintainVisibleContentPosition={keep}
                onEndReached={() => {
                    reached.push(rows.length);
                }}
                onEndReachedThreshold={near}
                onStartReached={() => {
                    started.push(rows.length);
                }}
                ref={ref}
                renderItem={({ item }: { item: Item }) => {
                    rendered.add(item);
                    return null;
                }}
                renderScrollComponent={(props) => <Host {...props} />}
            />
        );
    }
    let tree: ReactTestRenderer = undefined!;
    act(() => {
        tree = TestRenderer.create(<App />);
    });
    const event = (at = y) => ({
        nativeEvent: {
            contentOffset: { x: 0, y: at },
            contentSize: { height: extent, width: 320 },
            layoutMeasurement: { height: H, width: 320 },
        },
    });
    act(() => surface.onLayout({ nativeEvent: { layout: { height: H, width: 320 } } }));
    const frame = () => {
        flush();
        // The previous commit is mounted before the next frame's commands.
        shift();
        act(() => clock.tick(step));
        shift();
        const total = ref.current!.getState().contentLength;
        if (total !== extent) {
            extent = total;
            act(() => surface.onContentSizeChange(320, total));
        }
        const before = y;
        let ended = false;
        if (instant !== undefined) {
            y = instant;
            instant = undefined;
        } else if (glide) {
            const t = Math.min(1, (clock.now - glide.start) / GLIDE);
            y = glide.from + (glide.to - glide.from) * ease(t);
            if (t >= 1) {
                glide = undefined;
                ended = true;
            }
        }
        y = Math.max(0, Math.min(y, extent - H));
        // When rows above the reader shrink, the offset falls but the rows on screen stay in place.
        const { data, positionByKey, start } = ref.current!.getState();
        const top = seen && positionByKey(seen.key);
        if (y < before - 0.01 && (top === undefined || y - top < seen!.offset - 0.5)) reversed = true;
        const key = String((data[start] as Item).id);
        seen = { key, offset: y - positionByKey(key)! };
        if (y !== before && !paused) act(() => surface.onScroll(event()));
        if (ended) act(() => end());
        measure();
    };
    const measure = () => {
        const fresh = fixed ? [] : [...rendered].filter((item) => !measured.has(item));
        if (fresh.length)
            act(() => {
                for (const item of fresh) {
                    measured.add(item);
                    ref.current!.setItemSize(String(item.id), { height: size(item), width: 320 });
                }
            });
    };
    function end(at?: number) {
        for (let i = 0; i < ends; i++) surface.onMomentumScrollEnd(event(at));
    }
    // Only Android reports a glide that stops early.
    function stop() {
        const cancelled = glide;
        glide = undefined;
        if (cancelled && os === "android") queue.push(() => end());
    }
    // Native events reach JavaScript after the command or commit that caused them.
    const flush = () => {
        for (const send of queue.splice(0)) act(send);
    };
    const marker = (): number => {
        const [view] = tree.root.findAll((node: any) => node.props.style?.transform && node.props.style.top >= 1e7);
        return view?.props.style.transform[0].translateY ?? 0;
    };
    // Fabric keeps the list's marker in place, so the offset moves whenever the marker does.
    const shift = (anchored = true) => {
        // Android can mount a commit after the next frame's JavaScript.
        if (late && late--) return;
        mounting = false;
        const at = marker();
        const moved = at - marked;
        marked = at;
        if (!moved || !anchored) return;
        // Android can report the old offset after React has committed the new rows.
        if (os === "android") act(() => surface.onScroll(event()));
        y += moved;
        // The rows that moved the marker are already laid out.
        extent = os === "android" ? Math.max(ref.current!.getState().contentLength, y + H) : extent + moved;
        act(() => surface.onScroll(event()));
        // React Native cancels an animated command when its anchor moves the content,
        // including a command from the same commit.
        stop();
        flush();
    };
    const settle = (frames = Math.ceil(1440 / step)) => {
        for (let i = 0; i < frames; i++) frame();
    };
    settle();
    // Opening corrections run before the list is shown.
    reversed = false;
    started.length = 0;
    return {
        change(edit: (current: Item[]) => Item[], anchored = true, committed?: () => void, delay = 0) {
            rows = edit(rows);
            late = delay;
            afterCommit = committed;
            // New rows are measured in the layout effects of their own commit.
            mounting = true;
            act(() => setRows(rows));
            afterCommit = undefined;
            measure();
            shift(anchored);
            // Android clamps the offset in the layout that shrinks the content.
            const limit = ref.current!.getState().contentLength - H;
            if (os === "android" && y > limit && limit < extent - H) {
                y = limit;
                extent = limit + H;
                act(() => surface.onContentSizeChange(320, extent));
                act(() => surface.onScroll(event()));
            }
        },
        commands,
        // Android cancels a running glide once, as a drag begins. A command that arrives later still runs.
        drag(distance: number, release = true, cancels = true) {
            // Android reports the drag before it cancels the glide.
            act(() => surface.onScrollBeginDrag(event()));
            if (cancels) stop();
            instant = undefined;
            flush();
            y += distance;
            act(() => surface.onScroll(event()));
            if (release) act(() => surface.onScrollEndDrag(event()));
        },
        set ends(count: number) {
            ends = count;
        },
        // A reader's fling to the end.
        fling(drag = true) {
            if (drag) act(() => surface.onScrollBeginDrag(event()));
            act(() => surface.onScrollEndDrag(event()));
            act(() => surface.onMomentumScrollBegin(event()));
            for (const to of [y + 0.6 * (extent - H - y), extent - H]) {
                y = to;
                act(() => surface.onScroll(event()));
                act(() => clock.tick(step));
            }
            act(() => end());
        },
        frame,
        gap: () => Math.round(ref.current!.getState().contentLength - H - y),
        lift: () => act(() => surface.onScrollEndDrag(event())),
        marker,
        set paused(value: boolean) {
            paused = value;
        },
        // Where a row is on screen.
        place: (key: string) => ref.current!.getState().positionByKey(key)! - y,
        // The finger scrolls while the host has yet to report anything about the glide.
        press(distance: number) {
            act(() => surface.onScrollBeginDrag(event()));
            glide = undefined;
            queue.length = 0;
            y += distance;
            act(() => surface.onScroll(event()));
        },
        reached,
        ref,
        // Show another dataset, as a chat app does when it opens a different conversation.
        replace(next: Item[]) {
            dataKey = "second";
            this.change(() => next);
        },
        report: (phase: "Begin" | "End") => act(() => surface[`onMomentumScroll${phase}`](event())),
        restore() {
            act(() => tree?.unmount());
            clock.restore();
            Date.now = realDate;
            performance.now = realPerf;
            Object.assign(Platform, { OS: saved });
        },
        get reversed() {
            return reversed;
        },
        settle,
        // The row count each time the list reached its start.
        started,
        // A finger down stops the glide without starting a drag.
        touch: stop,
        unmount() {
            act(() => tree.unmount());
            tree = undefined!;
        },
        wait: (ms: number) => act(() => clock.tick(ms)),
        get y() {
            return y;
        },
    };
}

const bursts = [
    [1, 0],
    [12, 1],
    [12, 3],
    [6, 8],
    [30, 0],
    [12, 1],
] as const;

test.each(
    (["android", "ios"] as const).flatMap((os) =>
        [false, true].flatMap((fixed) => [true, false].map((animated) => [os, fixed, animated] as const)),
    ),
)("following reaches the end after every burst on %s (fixed %p, animated %p)", (os, fixed, animated) => {
    const host = chat(os, fixed, animated);
    try {
        let id = 5000;
        let early = 900;
        const gaps = [host.gap()];
        bursts.forEach(([count, frames], b) => {
            if (b % 2) host.change((rows) => [{ id: early-- }, { id: early-- }, ...rows]);
            for (let i = 0; i < count; i++) {
                host.change((rows) => [...rows, { id: id++ }]);
                for (let f = 0; f < frames; f++) host.frame();
            }
            host.settle();
            gaps.push(host.gap());
        });
        expect(gaps).toEqual(gaps.map(() => 0));
        expect(host.reversed).toBe(false);
    } finally {
        host.restore();
    }
});

const platforms = ["android", "ios"] as const;
const stream = (host: ReturnType<typeof chat>, from: number, count: number) => {
    for (let id = from; id < from + count; id++) {
        host.change((rows) => [...rows, { id }]);
        host.frame();
    }
};

test.each(platforms)("a glide reaches its target before %s retargets a growing chat", (os) => {
    const host = chat(os, true);
    try {
        host.commands.length = 0;
        stream(host, 5000, 90);
        host.settle();
        expect(host.gap()).toBe(0);
        const starts = host.commands.filter((command) => command.animated).map((command) => command.at);
        expect(starts.length).toBeGreaterThan(2);
        for (let i = 1; i < starts.length; i++) expect(starts[i] - starts[i - 1]).toBeGreaterThanOrEqual(GLIDE - 16);
    } finally {
        host.restore();
    }
});

test.each(platforms)("a drag during an animated follow keeps the reader's position on %s", (os) => {
    // Before the first command, during its glide, and between two glides.
    for (const frames of [1, 6, 20, 40]) {
        const host = chat(os, true);
        try {
            stream(host, 5000, frames);
            host.drag(-200);
            host.commands.length = 0;
            const { y } = host;
            stream(host, 6000, 12);
            host.settle();
            expect({ commands: host.commands, y: host.y }).toEqual({ commands: [], y });
        } finally {
            host.restore();
        }
    }
});

test.each(platforms)("an explicit scroll replaces an animated follow on %s", async (os) => {
    const host = chat(os, true);
    try {
        stream(host, 5000, 6);
        let done = false;
        act(() => {
            void host.ref.current!.scrollToOffset({ animated: false, offset: 400 }).then(() => {
                done = true;
            });
        });
        host.settle();
        await Promise.resolve();
        expect({ done, y: host.y }).toEqual({ done: true, y: 400 });
        stream(host, 6000, 12);
        host.settle();
        expect(host.y).toBe(400);
    } finally {
        host.restore();
    }
});

test.each(platforms)("unmounting during an animated follow stops its commands on %s", (os) => {
    const host = chat(os, true);
    try {
        stream(host, 5000, 6);
        host.unmount();
        host.commands.length = 0;
        host.wait(1000);
        expect(host.commands).toEqual([]);
    } finally {
        host.restore();
    }
});

test.each(platforms)("instant following never starts a glide on %s", (os) => {
    const host = chat(os, true, false);
    try {
        host.commands.length = 0;
        for (let id = 5000; id < 5012; id++) {
            host.change((rows) => [...rows, { id }]);
            for (let i = 0; i < 3; i++) host.frame();
            expect(host.gap()).toBe(0);
        }
        expect(host.commands.some((command) => command.animated)).toBe(false);
    } finally {
        host.restore();
    }
});

test.each([
    ["android", 1],
    ["android", 40],
    ["ios", 1],
    ["ios", 40],
] as const)("an animated follow keeps its state and reports the end on %s (every %d frames)", (os, frames) => {
    const host = chat(os, true);
    try {
        const { length } = host.reached;
        for (let id = 5000; id < 5006; id++) {
            host.change((rows) => [...rows, { id }]);
            for (let i = 0; i < frames; i++) {
                host.frame();
                expect(host.ref.current!.getState().isWithinMaintainScrollAtEndThreshold).toBe(true);
            }
        }
        host.settle();
        expect(host.reached.length).toBeGreaterThan(length);
        expect(host.reached.at(-1)).toBe(206);
    } finally {
        host.restore();
    }
});

// UIKit doesn't report a touch that stops a glide. A drag still releases the end there.
test("a prepend before an animated follow doesn't restart it after a touch on Android", () => {
    const host = chat("android", true);
    try {
        host.wait(2000);
        host.change((rows) => [{ id: 900 }, ...rows]);
        host.settle();
        host.change((rows) => [...rows, ...Array.from({ length: 12 }, (_, i) => ({ id: 5000 + i }))]);
        for (let i = 0; i < 6; i++) host.frame();
        expect(host.gap()).toBeGreaterThan(100);
        host.touch();
        host.commands.length = 0;
        const { y } = host;
        host.settle();
        expect({ commands: host.commands, y: host.y }).toEqual({ commands: [], y });
    } finally {
        host.restore();
    }
});

test("a touch that stops an animated follow keeps the reader's position on Android", () => {
    const host = chat("android", true);
    try {
        stream(host, 5000, 20);
        host.touch();
        host.commands.length = 0;
        const { y } = host;
        host.settle();
        stream(host, 6000, 12);
        host.settle();
        expect({ commands: host.commands, y: host.y }).toEqual({ commands: [], y });
    } finally {
        host.restore();
    }
});

// Android sends the drag to JavaScript before it cancels the glide. A command already on its way still starts.
test.each([
    [-150, 1],
    [-10, 1],
    [-150, 6],
])("a glide that starts after a drag of %d stops on Android, %d rows into a burst", (distance, count) => {
    const host = chat("android", true);
    try {
        if (count > 1) {
            stream(host, 5000, count - 1);
            host.settle();
        }
        host.commands.length = 0;
        host.change((rows) => [...rows, { id: 6000 }]);
        expect(host.commands.length).toBe(1);
        host.drag(distance, false, false);
        const { y } = host;
        stream(host, 7000, 30);
        expect({ commands: host.commands.length, y: host.y }).toEqual({ commands: 1, y });
        host.lift();
        host.settle();
        if (distance < -100) expect({ commands: host.commands.length, y: host.y }).toEqual({ commands: 1, y });
    } finally {
        host.restore();
    }
});

// A drag that begins before the host starts the last glide moves the content by a point to stop it.
// Only the host's report of the stopped glide moves the content back.
function lateGlide(distance = -10): ReturnType<typeof chat> & { displaced: () => number } {
    const host = chat("android", true);
    host.change((rows) => [...rows, { id: 5000 }]);
    const before = host.marker();
    host.press(distance);
    return Object.assign(host, { displaced: () => Math.round(host.marker() - before) });
}

test("the content moves back once, when Android reports the stopped glide, and never drifts", () => {
    const host = lateGlide();
    try {
        expect(host.displaced()).toBe(-1);
        // Time alone doesn't move it.
        host.wait(1000);
        expect(host.displaced()).toBe(-1);
        host.report("Begin");
        expect(host.displaced()).toBe(-1);
        for (let i = 0; i < 3; i++) host.report("End");
        expect(host.displaced()).toBe(0);
        host.lift();
        for (let i = 0; i < 20; i++) {
            host.settle();
            host.ref.current!.scrollToEnd({ animated: false });
            host.settle();
            const start = host.marker();
            host.change((rows) => [...rows, { id: 6000 + i }]);
            const at = host.marker();
            host.press(-10);
            host.report("Begin");
            host.report("End");
            host.lift();
            expect(host.marker()).toBe(at);
            expect(at).toBe(start);
        }
    } finally {
        host.restore();
    }
});

test("only the late glide's own reports count, and they don't end the drag", () => {
    // The reader stays close enough to the end to follow it again after the drag.
    const host = lateGlide(-2);
    try {
        // The end of the glide before it can arrive first.
        host.report("End");
        expect(host.displaced()).toBe(-1);
        host.report("Begin");
        host.report("End");
        expect(host.displaced()).toBe(0);
        host.commands.length = 0;
        host.change((rows) => [...rows, { id: 5001 }]);
        host.wait(1000);
        expect(host.commands).toEqual([]);
        host.lift();
        host.settle(10);
        expect(host.commands.length).toBe(1);
    } finally {
        host.restore();
    }
});

test("a drag that Android already stopped the glide for doesn't move the content", () => {
    const host = chat("android", true);
    try {
        host.change((rows) => [...rows, { id: 5000 }]);
        host.report("Begin");
        const marker = host.marker();
        host.press(-10);
        expect(host.marker()).toBe(marker);
    } finally {
        host.restore();
    }
});

test.each(["lift", "jump", "empty"])("a late report after %s doesn't move the content", (event) => {
    const host = lateGlide();
    try {
        host.report("Begin");
        if (event === "lift") host.lift();
        else if (event === "jump") act(() => void host.ref.current!.scrollToOffset({ animated: false, offset: 2000 }));
        else host.change(() => []);
        const seen = () => ({ marker: host.marker(), scroll: host.ref.current!.getState().scroll });
        const before = seen();
        host.report("End");
        host.wait(1000);
        expect(seen()).toEqual(before);
    } finally {
        host.restore();
    }
});

test("a late report after unmounting does nothing", () => {
    const host = lateGlide();
    try {
        host.report("Begin");
        host.unmount();
        host.report("End");
        host.wait(1000);
        expect(host.ref.current).toBeNull();
    } finally {
        host.restore();
    }
});

// The first dataset's drag and glide can still report after another dataset replaces it.
const replacement = Array.from({ length: 150 }, (_, i) => ({ id: i + 8000 }));
test.each([
    ["mounted", "begun", "held"],
    ["mounted", "begun", "lifted"],
    ["mounted", "waiting", "held"],
    ["mounted", "waiting", "lifted"],
    ["pending", "begun", "held"],
    ["pending", "begun", "lifted"],
    ["pending", "waiting", "held"],
    ["pending", "waiting", "lifted"],
])("a late report doesn't move a replacement dataset (anchor %s, glide %s, finger %s)", (anchor, glide, finger) => {
    const host = lateGlide();
    try {
        const { ref } = host;
        const seen = () => ({ marker: host.marker(), scroll: ref.current!.getState().scroll, y: host.y });
        if (anchor === "mounted") host.frame();
        if (glide === "begun") host.report("Begin");
        if (finger === "lifted") host.lift();
        host.replace(replacement);
        const placed = seen();
        expect(placed.scroll).toBe(placed.y);
        // The point that stopped the old glide moves the new rows too if both mount in one frame.
        expect(host.gap()).toBe(anchor === "mounted" ? 0 : 1);
        if (glide === "waiting") host.report("Begin");
        host.report("End");
        host.wait(1000);
        host.settle();
        expect(seen()).toEqual(placed);
        host.change((rows) => [...rows, { id: 9000 }]);
        host.settle();
        expect(host.gap()).toBe(0);
    } finally {
        host.restore();
    }
});

test.each([true, false])("a late report can't stop a command to a replacement dataset (begun %p)", async (begun) => {
    const host = lateGlide();
    try {
        if (begun) host.report("Begin");
        host.replace(replacement);
        let done = false;
        act(() => {
            void host.ref.current!.scrollToOffset({ animated: true, offset: 3000 }).then(() => {
                done = true;
            });
        });
        if (!begun) host.report("Begin");
        host.report("End");
        await Promise.resolve();
        expect(done).toBe(false);
        host.settle();
        await Promise.resolve();
        expect({ done, y: Math.round(host.y) }).toEqual({ done: true, y: 3000 });
    } finally {
        host.restore();
    }
});

test("a scroll command after a late glide's cancelled drag still finishes", async () => {
    const host = lateGlide();
    try {
        // Android can cancel a gesture without reporting its end.
        let done = false;
        act(() => {
            void host.ref.current!.scrollToOffset({ animated: true, offset: 11000 }).then(() => {
                done = true;
            });
        });
        host.settle();
        await Promise.resolve();
        expect({ done, y: Math.round(host.y) }).toEqual({ done: true, y: 11000 });
    } finally {
        host.restore();
    }
});

test("following resumes after a drag that stopped a late glide returns to the end on Android", () => {
    const host = chat("android", true);
    try {
        host.change((rows) => [...rows, { id: 5000 }]);
        host.drag(-150, false, false);
        host.settle(4);
        host.fling(false);
        // The end of the fling counts, so the next row doesn't wait for a timeout.
        host.commands.length = 0;
        host.change((rows) => [...rows, { id: 5500 }]);
        host.settle(2);
        expect(host.commands.length).toBe(1);
        host.settle(20);
        for (let id = 6000; id < 6006; id++) {
            host.change((rows) => [...rows, { id }]);
            host.settle(20);
            expect(host.gap()).toBe(0);
        }
    } finally {
        host.restore();
    }
});

test.each([
    ["android", true, true],
    ["android", false, false],
    ["ios", true, false],
] as const)("a drag on %s doesn't move the content when it can't face a late glide (kept %p)", (os, keep, begun) => {
    const host = chat(os, true, true, 16, keep);
    try {
        host.change((rows) => [...rows, { id: 5000 }]);
        // The host has reported this glide, so the drag stops it.
        if (begun) for (let i = 0; i < 3; i++) host.frame();
        const marker = host.marker();
        const { scroll } = host.ref.current!.getState();
        host.drag(0, false);
        expect({ marker: host.marker(), scroll: host.ref.current!.getState().scroll }).toEqual({ marker, scroll });
        host.drag(-150);
        const { y } = host;
        host.settle();
        expect({ marker: host.marker(), y: host.y }).toEqual({ marker, y });
    } finally {
        host.restore();
    }
});

test.each([
    ["android", 8, 1],
    ["android", 16, 2],
    ["android", 33, 1],
    ["ios", 8, 1],
    ["ios", 16, 2],
    ["ios", 33, 1],
] as const)("animated following reaches the end on %s with %d ms frames and %d reported endings", (os, step, ends) => {
    for (const fixed of [false, true]) {
        const host = chat(os, fixed, true, step);
        host.ends = ends;
        try {
            for (let burst = 0; burst < 3; burst++) {
                host.change((rows) => [{ id: 900 - burst }, ...rows, { id: 5000 + 100 * burst }]);
                stream(host, 5001 + 100 * burst, 20);
                // A page can load in the middle of a glide.
                host.change((rows) => [{ id: 800 - burst }, ...rows]);
                host.settle();
                expect(host.gap()).toBe(0);
            }
            expect(host.reversed).toBe(false);
        } finally {
            host.restore();
        }
    }
});

test.each(platforms)("a lost ending or paused scroll events don't stop following on %s", (os) => {
    const host = chat(os, true);
    try {
        host.ends = 0;
        host.paused = true;
        stream(host, 5000, 10);
        host.settle();
        expect(host.gap()).toBe(0);
        host.paused = false;
        host.ends = 1;
        host.change((rows) => [...rows, { id: 6000 }]);
        host.settle();
        expect(host.gap()).toBe(0);
    } finally {
        host.restore();
    }
});

test.each(platforms)("a drag wins over a page that loads in the same frame on %s", (os) => {
    const host = chat(os, true);
    try {
        stream(host, 5000, 6);
        host.change((rows) => [{ id: 900 }, ...rows]);
        host.drag(-200);
        const { y } = host;
        host.commands.length = 0;
        stream(host, 6000, 12);
        host.settle();
        expect({ commands: host.commands, y: host.y }).toEqual({ commands: [], y });
    } finally {
        host.restore();
    }
});

test("a drag near the end survives the late ending of the glide it stopped on Android", () => {
    const host = chat("android", true);
    try {
        stream(host, 5000, 1);
        // The finger stays down, still within the follow threshold.
        host.drag(-10, false);
        const { y } = host;
        host.commands.length = 0;
        stream(host, 6000, 12);
        expect({ commands: host.commands, y: host.y }).toEqual({ commands: [], y });
    } finally {
        host.restore();
    }
});

test("a second instant scroll also waits for the Android animation that the first one cancelled", async () => {
    const host = chat("android", true);
    try {
        const list = host.ref.current!;
        // These rows are already sized, so no shift stops the animation early.
        act(() => void list.scrollToOffset({ animated: true, offset: 12000 }));
        for (let i = 0; i < 4; i++) host.frame();
        host.commands.length = 0;
        act(() => void list.scrollToOffset({ animated: false, offset: 400 }));
        host.frame();
        act(() => void list.scrollToOffset({ animated: false, offset: 800 }));
        host.frame();
        // An instant write can't stop React Native's animator.
        expect(host.commands).toEqual([]);
        host.settle();
        expect(host.y).toBe(800);
    } finally {
        host.restore();
    }
});

test.each(platforms)("an animated scroll follows its key through a prepend without position keeping on %s", (os) => {
    const host = chat(os, true, true, 16, false);
    try {
        act(() => void host.ref.current!.scrollToKey({ animated: true, key: "1010", viewPosition: 0 }));
        for (let i = 0; i < 6; i++) host.frame();
        host.change((rows) => [{ id: 900 }, { id: 901 }, ...rows], false);
        host.settle();
        const { positionByKey, scroll } = host.ref.current!.getState();
        expect(scroll).toBe(positionByKey("1010")!);
        expect(host.y).toBe(scroll);
    } finally {
        host.restore();
    }
});

test.each(
    platforms.flatMap((os) =>
        [true, false].flatMap((fixed) => [true, false].map((keep) => [os, fixed, keep] as const)),
    ),
)("an animated index scroll keeps its row only with position keeping on %s (fixed %p, keep %p)", (os, fixed, keep) => {
    const host = chat(os, fixed, true, 16, keep);
    try {
        act(() => void host.ref.current!.scrollToIndex({ animated: true, index: 100, viewPosition: 0 }));
        for (let i = 0; i < 6; i++) host.frame();
        host.change((rows) => [{ id: 900 }, { id: 901 }, ...rows], keep);
        host.settle();
        const { positionByKey, scroll } = host.ref.current!.getState();
        expect(scroll).toBe(positionByKey(keep ? "1100" : "1098")!);
        expect(host.y).toBe(scroll);
    } finally {
        host.restore();
    }
});

test.each(platforms.flatMap((os) => [true, false].map((fixed) => [os, fixed] as const)))(
    "an animated index scroll resumes promptly after a prepend stops it on %s (fixed %p)",
    (os, fixed) => {
        const host = chat(os, fixed);
        try {
            act(() => void host.ref.current!.scrollToIndex({ animated: true, index: 100, viewPosition: 0 }));
            for (let start = host.y; host.y === start; ) host.frame();
            for (let i = 0; i < 6; i++) host.frame();
            host.change((rows) => [{ id: 900 }, { id: 901 }, ...rows]);
            let still = 0;
            for (let i = 0, pause = 0; i < 90; i++) {
                const before = host.y;
                host.frame();
                if (host.y === before) pause++;
                else {
                    still = Math.max(still, pause);
                    pause = 0;
                }
            }
            const { positionByKey } = host.ref.current!.getState();
            expect(host.y).toBe(positionByKey("1100")!);
            expect(still * 16).toBeLessThanOrEqual(150);
        } finally {
            host.restore();
        }
    },
);

test.each(platforms.flatMap((os) => [true, false].map((fixed) => [os, fixed] as const)))(
    "history that loads while a scroll glides to the top doesn't change the message it lands on, %s (fixed %p)",
    (os, fixed) => {
        for (const offset of [0, 40]) {
            const host = chat(os, fixed);
            try {
                act(() => void host.ref.current!.scrollToOffset({ animated: true, offset }));
                for (let start = host.y; host.y === start; ) host.frame();
                for (let i = 0; i < 6; i++) host.frame();
                expect(host.y).toBeGreaterThan(offset);
                const sent = host.commands.length;
                host.change((rows) => [...Array.from({ length: 50 }, (_, i) => ({ id: 900 + i })), ...rows]);
                host.settle();
                // The rest of the way is animated, and the first message is where it would have been.
                expect(host.commands.slice(sent).every((command) => command.animated)).toBe(true);
                expect(host.place("1000")).toBeCloseTo(-offset, 1);
                const y = host.y;
                host.settle();
                expect(host.y).toBe(y);
            } finally {
                host.restore();
            }
        }
    },
);

test.each(platforms.flatMap((os) => [true, false].map((fixed) => [os, fixed] as const)))(
    "a glide to the top asks for the previous page once it lands, %s (fixed %p)",
    (os, fixed) => {
        const host = chat(os, fixed);
        try {
            act(() => void host.ref.current!.scrollToOffset({ animated: true, offset: 0 }));
            host.settle();
            expect(host.y).toBe(0);
            expect(host.started).toHaveLength(1);
            host.change((rows) => [...Array.from({ length: 50 }, (_, i) => ({ id: 900 + i })), ...rows]);
            host.settle();
            expect(host.place("1000")).toBeCloseTo(0, 1);
            expect(host.started).toHaveLength(1);
        } finally {
            host.restore();
        }
    },
);

test.each(platforms)("a drag ends a glide to the top that a loading page moved on %s", (os) => {
    const host = chat(os, false);
    try {
        act(() => void host.ref.current!.scrollToOffset({ animated: true, offset: 0 }));
        for (let start = host.y; host.y === start; ) host.frame();
        for (let i = 0; i < 6; i++) host.frame();
        host.change((rows) => [{ id: 900 }, { id: 901 }, ...rows]);
        host.frame();
        host.drag(-120);
        const place = host.place("1012");
        const sent = host.commands.filter((command) => command.animated).length;
        host.settle();
        expect(host.commands.filter((command) => command.animated).length).toBe(sent);
        expect(Math.abs(host.place("1012") - place)).toBeLessThan(1);
    } finally {
        host.restore();
    }
});

test.each([
    ["ios", 0],
    ["android", 0],
    ["android", 3],
] as const)("an instant scroll sent with a prepend lands on its row on %s (mounted %i steps late)", (os, late) => {
    const host = chat(os, true);
    try {
        act(() => void host.ref.current!.scrollToIndex({ animated: false, index: 100 }));
        host.settle();
        host.change(
            (rows) => [{ id: 900 }, { id: 901 }, ...rows],
            true,
            () => void host.ref.current!.scrollToIndex({ animated: false, index: 52 }),
            late,
        );
        host.settle();
        expect(host.place("1050")).toBe(0);
    } finally {
        host.restore();
    }
});

test.each(platforms)("an animated scroll corrects a target that moved by 1.5 points on %s", (os) => {
    const host = chat(os, false, true, 16, false);
    try {
        // Measure every row the target depends on first.
        for (const offset of [0, 400, 800, 1200]) {
            act(() => void host.ref.current!.scrollToOffset({ animated: false, offset }));
            host.settle();
        }
        act(() => void host.ref.current!.scrollToKey({ animated: true, key: "1010", viewPosition: 0 }));
        for (let i = 0; i < 8; i++) host.frame();
        const before = host.ref.current!.getState().positionByKey("1010")!;
        act(() => host.ref.current!.setItemSize("1002", { height: size({ id: 1002 }) + 1.5, width: 320 }));
        expect(host.ref.current!.getState().positionByKey("1010")).toBe(before + 1.5);
        host.settle();
        expect(host.y).toBe(host.ref.current!.getState().positionByKey("1010")!);
    } finally {
        host.restore();
    }
});

// Every prepend cancels the native scroll, and the list sends it again without counting an attempt.
const interrupted = platforms.flatMap((os) => [true, false].map((fixed) => [os, fixed] as const));
function interrupt(os: "android" | "ios", fixed: boolean, pages: number) {
    const host = chat(os, fixed);
    act(() => void host.ref.current!.scrollToIndex({ animated: true, index: 100, viewPosition: 0 }));
    for (let i = 0; i < 5; i++) host.frame();
    for (let page = 0; page < pages; page++) {
        host.change((rows) => [{ id: 900 - 2 * page }, { id: 901 - 2 * page }, ...rows]);
        for (let i = 0; i < 4; i++) host.frame();
    }
    return host;
}

test.each(interrupted)(
    "an animated scroll lands and stops once a long run of prepends ends on %s (fixed %p)",
    (os, fixed) => {
        const host = interrupt(os, fixed, 25);
        try {
            host.settle();
            expect(host.y).toBe(host.ref.current!.getState().positionByKey("1100")!);
            const sent = host.commands.length;
            host.settle();
            expect(host.commands.length).toBe(sent);
        } finally {
            host.restore();
        }
    },
);

test.each(interrupted)("a drag ends an animated scroll that prepends keep restarting on %s (fixed %p)", (os, fixed) => {
    const host = interrupt(os, fixed, 3);
    try {
        host.drag(-120);
        const place = host.place("1105");
        const animated = () => host.commands.filter((command) => command.animated).length;
        const sent = animated();
        host.change((rows) => [{ id: 800 }, ...rows]);
        host.settle();
        expect(animated()).toBe(sent);
        expect(Math.abs(host.place("1105") - place)).toBeLessThan(1);
    } finally {
        host.restore();
    }
});

test.each(interrupted.flatMap(([os, fixed]) => [true, false].map((animated) => [os, fixed, animated] as const)))(
    "a newer command replaces an animated scroll that prepends keep restarting on %s (fixed %p, animated %p)",
    (os, fixed, animated) => {
        const host = interrupt(os, fixed, 3);
        try {
            act(() => void host.ref.current!.scrollToOffset({ animated, offset: 3000 }));
            host.settle();
            expect(host.y).toBe(3000);
            const sent = host.commands.length;
            host.settle();
            expect(host.commands.length).toBe(sent);
        } finally {
            host.restore();
        }
    },
);

test("an animated scroll that was shifted once still gives way to repeated touches on Android", () => {
    const host = chat("android", true);
    try {
        act(() => void host.ref.current!.scrollToIndex({ animated: true, index: 100, viewPosition: 0 }));
        for (let i = 0; i < 6; i++) host.frame();
        host.change((rows) => [{ id: 900 }, { id: 901 }, ...rows]);
        for (let i = 0; i < 20; i++) {
            for (let f = 0; f < 3; f++) host.frame();
            host.touch();
        }
        const sent = host.commands.length;
        host.settle();
        expect(host.commands.length).toBe(sent);
    } finally {
        host.restore();
    }
});

const arrivals = {
    animated: (host: ReturnType<typeof chat>) => {
        host.drag(-200);
        host.settle();
        act(() => void host.ref.current!.scrollToEnd({ animated: true }));
    },
    fling: (host: ReturnType<typeof chat>) => {
        host.drag(-200);
        host.settle();
        host.fling();
    },
    opening: () => {},
};
test.each(
    [false, true].flatMap((fixed) =>
        [false, true].flatMap((animated) =>
            (Object.keys(arrivals) as (keyof typeof arrivals)[]).map((arrival) => [fixed, animated, arrival] as const),
        ),
    ),
)(
    "older and newer rows arriving together never push the chat down on Android (fixed %p, animated %p, %s)",
    (fixed, animated, arrival) => {
        const host = chat("android", fixed, animated);
        try {
            arrivals[arrival](host);
            host.settle();
            expect(host.gap()).toBe(0);
            for (let burst = 0; burst < 3; burst++) {
                const { data } = host.ref.current!.getState();
                const key = String((data.at(-1) as Item).id);
                let last = host.place(key);
                const down: number[] = [];
                const check = () => {
                    const next = host.place(key);
                    if (next > last + 0.5) down.push(next - last);
                    last = next;
                };
                // A new row shorter than its estimate would let the chat settle down by itself.
                const pages = [{ id: 900 - 2 * burst }, { id: 901 - 2 * burst }];
                host.change((rows) => [...pages, ...rows, { id: 5002 + 5 * burst }]);
                check();
                for (let i = 0; i < 60; i++) {
                    host.frame();
                    check();
                }
                expect(down).toEqual([]);
                expect(host.gap()).toBe(0);
            }
        } finally {
            host.restore();
        }
    },
);

test.each(
    (["android", "ios"] as const).flatMap((os) =>
        [false, true].flatMap((fixed) => [true, false].map((animated) => [os, fixed, animated] as const)),
    ),
)("a chat opens at its end without animating on %s (fixed %p, animated %p)", (os, fixed, animated) => {
    const host = chat(os, fixed, animated);
    try {
        expect(host.commands.filter((command) => command.animated)).toEqual([]);
        expect(host.gap()).toBe(0);
        // The first new message still animates.
        host.change((rows) => [...rows, { id: 5002 }]);
        host.settle();
        expect(host.commands.some((command) => command.animated)).toBe(animated);
        expect(host.gap()).toBe(0);
    } finally {
        host.restore();
    }
});

// Right-to-left hosts measure from the far edge, so an offset only makes sense with the width it was sent with.
function rtlChat(page = 50) {
    const saved = Platform.OS;
    Object.assign(Platform, { OS: "android" });
    const clock = installFakeClock();
    const ref = React.createRef<Handle>();
    const commands: { animated?: boolean; x: number }[] = [];
    let surface!: any;
    let setRows!: (next: number[]) => void;
    const Host = React.forwardRef((props: any, forwarded) => {
        surface = props;
        React.useImperativeHandle(forwarded, () => ({
            scrollTo: (to: { animated?: boolean; x: number }) => commands.push(to),
        }));
        return <>{props.children}</>;
    });
    function App() {
        const [data, set] = React.useState(() => Array.from({ length: 100 }, (_, i) => i));
        setRows = set;
        return (
            <LegendList
                data={data}
                getFixedItemSize={() => page}
                horizontal
                initialScrollAtEnd
                keyExtractor={String}
                maintainScrollAtEnd={{ animated: true }}
                ref={ref}
                renderItem={() => null}
                renderScrollComponent={(props) => <Host {...props} />}
                rtl
            />
        );
    }
    let tree!: ReactTestRenderer;
    act(() => {
        tree = TestRenderer.create(<App />);
    });
    const layout = { height: 320, width: H };
    const event = (y: number, width: number) => ({
        nativeEvent: {
            contentOffset: { x: width - H - y, y: 0 },
            contentSize: { height: 320, width },
            layoutMeasurement: layout,
        },
    });
    act(() => surface.onLayout({ nativeEvent: { layout } }));
    const send = (name: string, value: unknown) => act(() => surface[name](value));
    send("onContentSizeChange", 100 * page);
    send("onScroll", event(100 * page - H, 100 * page));
    act(() => clock.tick(1000));
    commands.length = 0;
    return {
        append: (length: number) => act(() => setRows(Array.from({ length }, (_, i) => i))),
        commands,
        event,
        ref,
        restore() {
            act(() => tree.unmount());
            clock.restore();
            Object.assign(Platform, { OS: saved });
        },
        send,
        wait: (ms: number) => act(() => clock.tick(ms)),
    };
}

test.each([
    ["onScrollEndDrag", "old"],
    ["onScrollEndDrag", "new"],
    ["onMomentumScrollEnd", "old"],
    ["onMomentumScrollEnd", "new"],
])("%s keeps a right-to-left reader in place while rows mount (%s offset)", (name, offset) => {
    const host = rtlChat();
    try {
        host.send("onScrollBeginDrag", host.event(4500, 5000));
        host.send("onScroll", host.event(4000, 5000));
        if (name === "onMomentumScrollEnd") {
            host.send("onScrollEndDrag", host.event(4000, 5000));
            host.send("onMomentumScrollBegin", host.event(4000, 5000));
        }
        // Two rows commit before the ending reported with the old width arrives.
        host.append(102);
        // The host can already be at the offset written for the two rows, which added 100 points at the native start.
        host.send(name, host.event(offset === "new" ? 3900 : 3940, 5000));
        expect(host.ref.current!.getState().scroll).toBe(offset === "new" ? 4000 : 3940);
    } finally {
        host.restore();
    }
});

test("an ending on a very long right-to-left list allows for the rounding of its offset", () => {
    const host = rtlChat(350_000);
    try {
        host.send("onScrollBeginDrag", host.event(9002, 35_000_000));
        host.send("onScroll", host.event(9002, 35_000_000));
        const { scroll } = host.ref.current!.getState();
        host.append(101);
        const ending = host.event(scroll - 350_000, 35_000_000);
        const { contentOffset } = ending.nativeEvent;
        contentOffset.x = Math.fround(contentOffset.x);
        expect(contentOffset.x).not.toBe(35_350_000 - H - scroll);
        host.send("onScrollEndDrag", ending);
        expect(host.ref.current!.getState().scroll).toBe(scroll);
    } finally {
        host.restore();
    }
});

test("an ending without coordinates finishes a right-to-left scroll once", () => {
    const host = rtlChat();
    try {
        act(() => void host.ref.current!.scrollToOffset({ animated: true, offset: 4300 }));
        host.wait(100);
        expect(host.commands).toHaveLength(1);
        host.send("onMomentumScrollBegin", host.event(4500, 5000));
        host.send("onScroll", host.event(4300, 5000));
        host.send("onMomentumScrollEnd", { nativeEvent: {} });
        host.wait(1000);
        expect(host.commands).toHaveLength(1);
    } finally {
        host.restore();
    }
});

test.each(platforms.flatMap((os) => [true, false].map((fixed) => [os, fixed] as const)))(
    "a distant animated scroll lands where it was sent on %s (fixed %p)",
    async (os, fixed) => {
        const host = chat(os, fixed);
        try {
            const list = host.ref.current!;
            for (const [name, run, target] of [
                [
                    "index",
                    () => list.scrollToIndex({ animated: true, index: 20 }),
                    () => list.getState().positionAtIndex(20),
                ],
                ["end", () => list.scrollToEnd({ animated: true }), () => list.getState().contentLength - H],
                ["offset", () => list.scrollToOffset({ animated: true, offset: 3000 }), () => 3000],
            ] as const) {
                let done: number | undefined;
                act(
                    () =>
                        void run().then(() => {
                            done = host.y;
                        }),
                );
                for (let i = 0; i < 90; i++) {
                    host.frame();
                    await Promise.resolve();
                }
                // The caller hears about it only after the list has arrived.
                expect({ done, name, y: host.y }).toEqual({ done: target(), name, y: target() });
            }
        } finally {
            host.restore();
        }
    },
);

test.each(
    platforms.flatMap((os) =>
        [true, false].flatMap((keep) => [0, 1000, 3000, 11500, 12400].map((offset) => [os, keep, offset] as const)),
    ),
)(
    "a first animated scroll to unread rows lands without stopping on %s (keep %p, offset %p)",
    async (os, keep, offset) => {
        const host = chat(os, true, true, 16, keep);
        try {
            const { data, start } = host.ref.current!.getState();
            const key = String((data[start + 3] as Item).id);
            const place = host.place(key);
            let done: number | undefined;
            host.commands.length = 0;
            act(
                () =>
                    void host.ref.current!.scrollToOffset({ animated: true, offset }).then(() => {
                        done = host.y;
                    }),
            );
            host.frame();
            // A distant scroll first jumps closer.
            if (keep && offset > 11000) {
                const moved = host.place(key) - place;
                expect(moved).toBeGreaterThan(-0.01);
                expect(moved).toBeLessThan(20);
            }
            for (let i = 0; i < 90; i++) {
                host.frame();
                await Promise.resolve();
            }
            expect({ done, y: host.y }).toEqual({ done: offset, y: offset });
            // Reading new sizes or correcting the offset on the way would stop the animation.
            const first = host.commands.findIndex((command) => command.animated);
            expect(host.commands.slice(first)).toEqual([expect.objectContaining({ animated: true, y: offset })]);
        } finally {
            host.restore();
        }
    },
);

test.each(
    platforms.flatMap((os) =>
        [60, 240].flatMap((estimate) =>
            [true, false].flatMap((keep) =>
                (["index", "offset"] as const).flatMap((kind) =>
                    [25, -25].map((rows) => [os, estimate, keep, kind, rows] as const),
                ),
            ),
        ),
    ),
)(
    "one animated command crosses unread rows on %s (estimate %p, keep %p, %s, rows %p)",
    (os, estimate, keep, kind, rows) => {
        const host = chat(os, true, true, 16, keep, estimate);
        try {
            const list = host.ref.current!;
            act(() => void list.scrollToIndex({ animated: false, index: 90 }));
            host.settle(20);
            host.commands.length = 0;
            const { y } = host;
            act(
                () =>
                    void (kind === "index"
                        ? list.scrollToIndex({ animated: true, index: 90 + rows })
                        : list.scrollToOffset({ animated: true, offset: y + 60 * rows })),
            );
            host.settle(40);
            expect(host.commands.filter((command) => command.animated)).toHaveLength(1);
            expect(host.y).toBe(host.commands.at(-1)!.y);
            if (kind === "index") expect(host.place(String(1090 + rows))).toBeCloseTo(0);
        } finally {
            host.restore();
        }
    },
);

test.each(platforms)("an animated scroll finishes on its ending when no scroll events arrive on %s", async (os) => {
    const host = chat(os, true);
    try {
        host.paused = true;
        let done = false;
        act(
            () =>
                void host.ref.current!.scrollToOffset({ animated: true, offset: 12000 }).then(() => {
                    done = true;
                }),
        );
        for (let i = 0; i < 24; i++) {
            host.frame();
            await Promise.resolve();
        }
        expect({ done, y: host.y }).toEqual({ done: true, y: 12000 });
    } finally {
        host.restore();
    }
});

function fixedList(os: "android" | "ios", props: object) {
    const saved = Platform.OS;
    Object.assign(Platform, { OS: os });
    const clock = installFakeClock();
    const ref = React.createRef<Handle>();
    const mounted = new Set<number>();
    const commands: object[] = [];
    let surface!: any;
    function Row({ index }: { index: number }) {
        React.useLayoutEffect(() => {
            mounted.add(index);
            return () => void mounted.delete(index);
        }, [index]);
        return null;
    }
    const Host = React.forwardRef((host: any, forwarded) => {
        surface = host;
        React.useImperativeHandle(forwarded, () => ({
            getScrollResponder: () => ({ props: host }),
            scrollTo: (to: object) => void commands.push(to),
        }));
        return <>{host.children}</>;
    });
    let tree!: ReactTestRenderer;
    act(() => {
        tree = TestRenderer.create(
            <LegendList
                estimatedItemSize={100}
                estimatedListSize={{ height: H, width: 320 }}
                maintainVisibleContentPosition
                recycleItems
                ref={ref}
                renderItem={({ index }) => <Row index={index} />}
                renderScrollComponent={(host) => <Host {...host} />}
                {...(props as any)}
            />,
        );
    });
    act(() => clock.tick(600));
    return {
        commands,
        list: ref.current!,
        mounted,
        restore() {
            act(() => tree.unmount());
            clock.restore();
            Object.assign(Platform, { OS: saved });
        },
        send(name: string, y: number) {
            const contentSize = { height: ref.current!.getState().contentLength, width: 320 };
            const layoutMeasurement = { height: H, width: 320 };
            act(() => surface[name]?.({ nativeEvent: { contentOffset: { x: 0, y }, contentSize, layoutMeasurement } }));
        },
        tick: (ms: number) => act(() => clock.tick(ms)),
    };
}

test.each(
    platforms.flatMap((os) =>
        [
            [100, 1500, 0],
            [100, -1500, 24],
            [1, 700, 0],
            [1, -700, 300],
        ].map(([height, distance, limit]) => [os, height, distance, limit] as const),
    ),
)(
    "an animated scroll reads few rows of a lazy source ahead on %s (height %p, distance %p, limit %p)",
    (os, height, distance, limit) => {
        const read = new Set<number>();
        const host = fixedList(os, {
            dataSource: {
                getIndex: (key: string) => Number(key),
                getItem: (id: number) => {
                    read.add(id);
                    return { id };
                },
                getKey: String,
                getLength: () => 20000,
                getRevision: () => 0,
                subscribe: () => () => {},
            },
            estimatedItemSize: height,
            getFixedItemSize: () => height,
            initialScrollIndex: 10000,
        });
        try {
            const { scroll } = host.list.getState();
            read.clear();
            act(() => void host.list.scrollToOffset({ animated: true, offset: scroll + distance }));
            for (let i = 0; i < 6; i++) host.tick(16);
            expect(read.size).toBeLessThanOrEqual(limit);
        } finally {
            host.restore();
        }
    },
);

test.each(platforms)("an animated scroll to the end never sizes a missing row on %s", (os) => {
    const sized: unknown[] = [];
    const host = fixedList(os, {
        contentContainerStyle: { paddingBottom: 900, paddingTop: 50 },
        data: Array.from({ length: 200 }, (_, id) => ({ id })),
        getFixedItemSize: (item: Item) => {
            sized.push(item);
            return 100;
        },
        initialScrollIndex: 170,
    });
    try {
        for (const run of [
            () => host.list.scrollToEnd({ animated: true }),
            () => host.list.scrollToOffset({ animated: true, offset: 1e6 }),
        ]) {
            act(() => void run());
            for (let i = 0; i < 6; i++) host.tick(16);
        }
        expect(sized.length).toBeGreaterThan(0);
        expect(sized).not.toContain(undefined);
    } finally {
        host.restore();
    }
});

test.each(platforms.flatMap((os) => [1, -1].map((sign) => [os, sign] as const)))(
    "an instant jump keeps the rows of the next fling frame on %s (direction %p)",
    (os, sign) => {
        const host = fixedList(os, {
            data: Array.from({ length: 500 }, (_, id) => ({ id })),
            getFixedItemSize: () => 100,
            initialScrollIndex: 200,
        });
        try {
            const step = 90 * sign;
            let y = 20000 + (sign < 0 ? 15 : 0);
            host.send("onScrollBeginDrag", y);
            host.send("onScrollEndDrag", y);
            host.send("onMomentumScrollBegin", y);
            for (let i = 0; i < 11; i++) {
                y += step;
                host.send("onScroll", y);
                host.tick(16);
            }
            act(() => void host.list.scrollToOffset({ animated: false, offset: 37300 }));
            // Native can draw one more step of the fling before the jump lands.
            y += step;
            for (let i = Math.floor(y / 100); i * 100 < y + H; i++) expect([...host.mounted]).toContain(i);
            for (let i = 373; i < 378; i++) expect([...host.mounted]).toContain(i);
        } finally {
            host.restore();
        }
    },
);

test.each(platforms)("the first rows a data source adds right after opening animate on %s", (os) => {
    let count = 200;
    let notify!: (batch: DataSourceMutationBatch) => void;
    const host = fixedList(os, {
        dataSource: {
            getIndex: (key: string) => Number(key),
            getItem: (id: number) => ({ id }),
            getKey: String,
            getLength: () => count,
            getRevision: () => count,
            subscribe: (listener: typeof notify) => {
                notify = listener;
                return () => {};
            },
        },
        getFixedItemSize: () => 100,
        initialScrollAtEnd: true,
        maintainScrollAtEnd: { animated: true },
    });
    try {
        host.commands.length = 0;
        count++;
        act(() =>
            notify({
                length: 201,
                operations: [{ deleteCount: 0, index: 200, insertCount: 1, type: "splice" }],
                previousLength: 200,
                previousRevision: 200,
                revision: 201,
            }),
        );
        for (let i = 0; i < 6; i++) host.tick(16);
        expect(host.commands).toEqual([{ animated: true, y: 19600 }]);
    } finally {
        host.restore();
    }
});

test.each(["android", "ios"] as const)(
    "an animated scroll to the end follows a chat that grows during each glide on %s",
    async (os) => {
        const host = chat(os, false, false);
        try {
            host.drag(-600);
            host.settle();
            host.commands.length = 0;
            let resolved = -1;
            act(
                () =>
                    void host.ref.current!.scrollToEnd({ animated: true }).then(() => {
                        resolved = host.commands.length;
                    }),
            );
            for (let i = 0; i < 240; i++) {
                if (i % 8 === 0) host.change((rows) => [...rows, { id: 5000 + i }]);
                host.frame();
                await act(async () => {});
            }
            host.settle();
            expect(host.gap()).toBe(0);
            expect(host.ref.current!.getState().isFollowingEnd).toBe(true);
            // The glides stay bounded. Then the list follows its end as usual.
            expect(resolved).toBeGreaterThan(0);
            expect(host.commands.filter((command) => command.animated).length).toBeLessThanOrEqual(4);
        } finally {
            host.restore();
        }
    },
);

test.each(["android", "ios"] as const)(
    "a cancel at the end of an animated scroll stops a growing chat from following on %s",
    (os) => {
        const host = chat(os, false, false, 16, true, 60, 5);
        const { ref } = host;
        try {
            host.drag(-600);
            host.settle();
            host.commands.length = 0;
            // The list calls onEndReached as it finishes its last glide.
            let armed = false;
            const { push } = host.reached;
            host.reached.push = (length) => {
                if (armed) ref.current!.cancelScroll();
                return push.call(host.reached, length);
            };
            act(() => void ref.current!.scrollToEnd({ animated: true }));
            for (let i = 0; i < 240; i++) {
                armed = host.commands.length === 3;
                if (i % 8 === 0) host.change((rows) => [...rows, { id: 5000 + i }]);
                host.frame();
            }
            host.settle();
            expect(host.commands.length).toBe(3);
            expect(ref.current!.getState().isFollowingEnd).toBe(false);
        } finally {
            host.restore();
        }
    },
);
