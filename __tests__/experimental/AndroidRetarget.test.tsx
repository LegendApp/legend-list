import * as React from "react";
import { Platform } from "react-native";

import { LegendList } from "@/experimental/react-native";
import type { Handle } from "@/experimental/useViewport";
import { expect, test } from "bun:test";
import { act } from "../helpers/testingLibrary";
import TestRenderer, { type ReactTestRenderer } from "../helpers/testRenderer";
import { installFakeClock } from "../helpers/webScrollHarness";

// Mirrors benchmarks/independent/android feed: 2000 rows of 48..248 dp, estimate 100, 600 dp viewport.
const H = 600,
    N = 2000,
    GLIDE = 250;
const feedHeight = (id: number) => 48 + ((id * 7919) % 11) * 20;
// ReactScrollView.startFlingAnimator: an ObjectAnimator with the default AccelerateDecelerate curve.
// A new animated scrollTo cancels it and restarts from the current offset at zero velocity.
const ease = (t: number) => (1 - Math.cos(Math.PI * t)) / 2;

// A fake Android host: animated scrollTo glides for 250 ms like ReactScrollView, instant scrollTo applies on
// the next frame, and every committed row lays out (measures) on the frame after its render.
function feed() {
    const saved = Platform.OS;
    Object.assign(Platform, { OS: "android" });
    const clock = installFakeClock();
    const base = Date.now();
    const realDate = Date.now;
    const realPerf = performance.now.bind(performance);
    Date.now = () => base + clock.now;
    performance.now = () => clock.now;
    const ref = React.createRef<Handle>();
    let surface!: any;
    let y = 0;
    let glide: { from: number; to: number; t0: number } | undefined;
    let instant: number | undefined;
    const commands: { y: number; animated: boolean }[] = [];
    const rendered = new Set<number>();
    const measured = new Set<number>();
    const mounted = new Set<number>();
    const Row = ({ id }: { id: number }) => {
        React.useLayoutEffect(() => {
            mounted.add(id);
            return () => {
                mounted.delete(id);
            };
        }, [id]);
        return null;
    };
    // Pixels of the viewport no mounted row covers, at the offset the host is showing.
    const uncovered = () => {
        const state = ref.current!.getState();
        const spans = [...mounted]
            .map((i) => [state.positionAtIndex(i), state.positionAtIndex(i) + feedHeight(i)])
            .sort((a, b) => a[0] - b[0]);
        let at = y;
        let gap = 0;
        for (const [top, bottom] of spans) {
            if (bottom <= at) continue;
            if (top >= y + H) break;
            if (top > at) gap += top - at;
            at = Math.max(at, bottom);
        }
        return gap + Math.max(0, y + H - Math.max(at, y));
    };
    let gaps: number[] = [];
    const Host = React.forwardRef((props: any, forwarded) => {
        surface = props;
        React.useImperativeHandle(forwarded, () => ({
            scrollTo: ({ y: to, animated }: { y: number; animated: boolean }) => {
                commands.push({ animated, y: to });
                // UI-thread commands apply in order: an instant write just before a glide is its start.
                if (animated) {
                    glide = { from: instant ?? y, t0: clock.now, to };
                    instant = undefined;
                } else {
                    glide = undefined;
                    instant = to;
                }
            },
        }));
        return <>{props.children}</>;
    });
    let tree!: ReactTestRenderer;
    act(() => {
        tree = TestRenderer.create(
            <LegendList
                data={Array.from({ length: N }, (_, i) => i)}
                drawDistance={250}
                estimatedItemSize={100}
                keyExtractor={String}
                maintainVisibleContentPosition
                recycleItems
                ref={ref}
                renderItem={({ item }: { item: number }) => {
                    rendered.add(item);
                    return <Row id={item} />;
                }}
                renderScrollComponent={(props) => <Host {...props} />}
            />,
        );
    });
    act(() => surface.onLayout({ nativeEvent: { layout: { height: H, width: 300 } } }));
    const report = () => {
        const total = ref.current!.getState().contentLength;
        act(() => {
            surface.onContentSizeChange(300, total);
            surface.onScroll({
                nativeEvent: {
                    contentOffset: { y },
                    contentSize: { height: total },
                    layoutMeasurement: { height: H },
                },
            });
        });
    };
    const layout = () => {
        const fresh = [...rendered].filter((i) => !measured.has(i));
        if (!fresh.length) return;
        act(() => {
            for (const i of fresh) {
                measured.add(i);
                ref.current!.setItemSize(String(i), { height: feedHeight(i), width: 300 });
            }
        });
    };
    // One display frame: JS frame callbacks, then native motion and its scroll event, then layout.
    const frame = (interval = 16) => {
        act(() => clock.tick(interval));
        let moved = false;
        if (instant !== undefined) {
            y = instant;
            instant = undefined;
            moved = true;
        } else if (glide) {
            const t = Math.min(1, (clock.now - glide.t0) / GLIDE);
            y = glide.from + (glide.to - glide.from) * ease(t);
            if (t >= 1) glide = undefined;
            moved = true;
        }
        if (moved) {
            // ScrollView.scrollTo clamps to the mounted content, like the animator's setScrollY.
            y = Math.max(0, Math.min(y, ref.current!.getState().contentLength - H));
            gaps.push(Math.round(uncovered()));
            report();
        }
        layout();
    };
    layout();
    for (let i = 0; i < 10; i++) frame();
    async function jump(name: string, run: () => Promise<void> | void, drawInterval = 16) {
        commands.length = 0;
        gaps = [];
        let done = false;
        const from = y;
        act(() => {
            void Promise.resolve(run()).then(() => {
                done = true;
            });
        });
        const path: number[] = [];
        let frames = 0;
        for (; frames < 200 && !(done && !glide && instant === undefined); frames++) {
            frame(glide ? drawInterval : 16);
            path.push(y);
            await Promise.resolve();
        }
        expect(done).toBe(true);
        const end = y;
        const dir = Math.sign(end - from);
        // Distance the native glide travelled beyond the final position before coming back.
        const overshoot = Math.max(0, ...path.map((p) => (p - end) * dir));
        return {
            animated: commands.filter((c) => c.animated).length,
            blankFrames: gaps.filter((g) => g > 1).length,
            name,
            overshoot: Math.round(overshoot),
        };
    }
    // A finger stops the native animator, drags the list, and lifts without momentum.
    function drag(distance: number) {
        glide = undefined;
        instant = undefined;
        const issued = commands.length;
        const event = () => ({
            nativeEvent: { contentOffset: { y }, contentSize: { height: total() }, layoutMeasurement: { height: H } },
        });
        act(() => surface.onScrollBeginDrag(event()));
        for (let i = 0; i < 5; i++) {
            act(() => clock.tick(16));
            y = Math.max(0, y + distance / 5);
            report();
            layout();
        }
        act(() => surface.onScrollEndDrag(event()));
        for (let i = 0; i < 60; i++) frame();
        return commands.slice(issued);
    }
    const total = () => ref.current!.getState().contentLength;
    return {
        drag,
        frame,
        jump,
        ref,
        restore() {
            act(() => tree.unmount());
            clock.restore();
            Date.now = realDate;
            performance.now = realPerf;
            Object.assign(Platform, { OS: saved });
        },
        target: (index: number) => ref.current!.getState().positionAtIndex(index),
        get y() {
            return y;
        },
    };
}

// Rows from 48 to 248 dp with a 100 dp estimate: every far jump crosses rows it has never measured.
const far = [1500, 40, 900, 1880, 0, 1200, 300];

test("Android jumps on estimated rows land in one native glide without retargeting", async () => {
    const list = feed();
    const rows: (Awaited<ReturnType<typeof list.jump>> & { landed?: number })[] = [];
    const to = async (index: number, interval = 16) => {
        const r = await list.jump(
            `index${index}`,
            () => list.ref.current!.scrollToIndex({ animated: true, index, viewPosition: 0 }),
            interval,
        );
        rows.push({ ...r, landed: Math.round(list.y - list.target(index)) });
    };
    try {
        for (const index of far) {
            await to(index);
            // At the 74 ms draw interval in the recording, the list exposed 195 px after row 1212.
            if (index === 1200) await to(1210, 74);
        }
        rows.push(await list.jump("end", () => list.ref.current!.scrollToEnd({ animated: true })));
        expect(list.ref.current!.getState().isAtEnd).toBe(true);
        await to(1000);
        await to(988, 74);
        // The recorded return to the top included draws three vsyncs apart.
        rows.push(
            await list.jump("offset0", () => list.ref.current!.scrollToOffset({ animated: true, offset: 0 }), 48),
        );
        expect(list.y).toBe(0);
    } finally {
        list.restore();
    }
    for (const r of rows) expect({ landed: r.landed ?? 0, name: r.name }).toEqual({ landed: 0, name: r.name });
    // One animated command, no reversal, and the host never shows a viewport without rows.
    expect(rows.map((r) => `${r.name}:${r.animated}:${r.overshoot}:${r.blankFrames}`)).toEqual(
        rows.map((r) => `${r.name}:1:0:0`),
    );
});

test("a drag during an Android far jump's preparation or glide keeps the user's position", async () => {
    const list = feed();
    try {
        for (const frames of [0, 1, 2, 6]) {
            const from = list.y;
            let done = false;
            act(() => {
                void list.ref.current!.scrollToIndex({ animated: true, index: from < 1000 ? 1500 : 200 }).then(() => {
                    done = true;
                });
            });
            for (let i = 0; i < frames; i++) list.frame();
            // No glide resumes under the finger, and the list agrees with where the host left it.
            const after = list.drag(-120).filter((c) => c.animated);
            await Promise.resolve();
            expect({ after, done, scroll: Math.round(list.ref.current!.getState().scroll) }).toEqual({
                after: [],
                done: true,
                scroll: Math.round(list.y),
            });
        }
        const r = await list.jump("after", () =>
            list.ref.current!.scrollToIndex({ animated: true, index: 700, viewPosition: 0 }),
        );
        expect([r.animated, r.overshoot, r.blankFrames, Math.round(list.y - list.target(700))]).toEqual([1, 0, 0, 0]);
    } finally {
        list.restore();
    }
});
