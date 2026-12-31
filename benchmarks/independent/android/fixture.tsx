// The host supplies ListMemory draw snapshots and ViewportProbe.fling.
// GESTURE and RECORD messages request external input and recording.
// Magenta (#ff00ff) is painted behind every list. Any magenta pixel in a recording is uncovered list area.
import * as React from "react";
import { findNodeHandle, NativeModules, PixelRatio, Text, View } from "react-native";

type Draw = {
    first?: string;
    last?: string;
    top?: number;
    bottom?: number;
    y: number;
    height: number;
    frames: number;
    misses: number;
    worst: number;
    gap: number;
    maxMounted?: number;
    drops?: number;
    slow?: number;
    durations?: number;
    interval50?: number;
    interval95?: number;
    interval99?: number;
    duration50?: number;
    duration95?: number;
    duration99?: number;
};
const probe = NativeModules.ListMemory as {
    cpu(): number;
    memory(): Record<string, number>;
    observe(tag: number, start: boolean): Promise<Draw>;
};
const viewport = NativeModules.ViewportProbe as { fling(tag: number, label: string): void };
const frame = () => new Promise<void>((done) => requestAnimationFrame(() => done()));
const delay = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));
const now = () => performance.now();
const px = PixelRatio.get();
const W = 360;
const MAGENTA = "#ff00ff";
type Row = { id: number };
const key = (r: Row) => String(r.id);
const measure = (node: View | null | undefined) =>
    new Promise<[number, number, number, number] | undefined>((done) => {
        if (!node) return done(undefined);
        const t = setTimeout(() => done(undefined), 1000);
        node.measureInWindow((x, y, w, h) => {
            clearTimeout(t);
            done([x, y, w, h]);
        });
    });
// Native draw summary without row ids (those are logged separately).
const metrics = (d: Draw) => ({
    drops: d.drops,
    duration50: d.duration50,
    duration95: d.duration95,
    duration99: d.duration99,
    durations: d.durations,
    frames: d.frames,
    gap: d.gap,
    interval50: d.interval50,
    interval95: d.interval95,
    interval99: d.interval99,
    maxMounted: d.maxMounted,
    misses: d.misses,
    slow: d.slow,
    worst: d.worst,
});
const at = (d: Draw) => ({ bottom: d.bottom, first: d.first, gap: d.gap, last: d.last, top: d.top, y: d.y });
// Variable-height feed rows: 48..248 dp, estimate 100 dp, so every jump lands through estimate corrections.
const feedHeight = (id: number) => 48 + ((id * 7919) % 11) * 20;

export function finalFixture({
    lists,
    adapter,
    arm,
    group,
    report,
}: {
    lists: Record<string, any>;
    adapter: any;
    arm: string;
    group: string;
    report: (s: string) => void;
}) {
    const List = lists[arm];
    if (!List) throw Error(`Unknown arm ${arm}`);
    const log = (o: object) => report(JSON.stringify(o));
    let setScene: (n: React.ReactNode) => void = () => {};
    const record = async (op: "start" | "stop", name: string) => {
        log({ name, op, stage: "RECORD" });
        // The runner starts or stops screenrecord in its action thread; give it time before moving.
        await delay(op === "start" ? 3500 : 1200);
    };
    const until = async (read: () => number, maxMs: number, quietMs = 500) => {
        const t0 = now();
        let last = read(),
            still = now(),
            moved = false;
        while (now() - t0 < maxMs) {
            await frame();
            const v = read();
            if (v !== last) {
                last = v;
                still = now();
                moved = true;
            } else if (now() - still > quietMs && (moved || now() - t0 > 1500)) break;
        }
        return now() - t0;
    };

    // ---------- nested: vertical list of horizontal recycled lists ----------
    async function nested(present: boolean) {
        const outer = React.createRef<any>();
        const outerHost = React.createRef<View>();
        const OH = 600,
            RH = 150,
            IW = 110,
            IH = 100,
            STEP = 170,
            STEPS = 40;
        const rows: Row[] = Array.from({ length: 300 }, (_, id) => ({ id }));
        const itemsCache = new Map<number, { id: string; j: number }[]>();
        const items = (r: number) => {
            let v = itemsCache.get(r);
            if (!v) {
                v = Array.from({ length: 40 }, (_, j) => ({ id: `${r}:${j}`, j }));
                itemsCache.set(r, v);
            }
            return v;
        };
        const innerRefs = new Map<number, any>();
        const innerHosts = new Map<number, View>();
        const innerNodes = new Map<string, View>();
        const innerX = new Map<number, number>();
        let outerY = 0;
        const renderInner = ({ item }: { item: { id: string; j: number } }) => (
            <View
                collapsable={false}
                ref={(n) => {
                    if (n) innerNodes.set(item.id, n);
                    else innerNodes.delete(item.id);
                }}
                style={{
                    alignItems: "center",
                    backgroundColor: item.j & 1 ? "#f3c98b" : "#9bd3ae",
                    height: IH,
                    justifyContent: "center",
                    width: IW,
                }}
            >
                <Text style={{ color: "#222" }}>{item.id}</Text>
            </View>
        );
        const ikey = (it: { id: string }) => it.id;
        const ifixed = () => IW;
        const renderRow = ({ item }: { item: Row }) => (
            <View
                collapsable={false}
                nativeID={`bench/o${item.id}`}
                style={{ backgroundColor: item.id & 1 ? "#fff" : "#eef", height: RH, width: W }}
            >
                <Text style={{ color: "#123", height: 30, paddingLeft: 8 }}>Outer {item.id}</Text>
                <View
                    collapsable={false}
                    ref={(n) => {
                        if (n) innerHosts.set(item.id, n);
                        else innerHosts.delete(item.id);
                    }}
                    style={{ backgroundColor: MAGENTA, height: IH, width: W }}
                >
                    <List
                        data={items(item.id)}
                        estimatedItemSize={IW}
                        getFixedItemSize={ifixed}
                        horizontal
                        keyExtractor={ikey}
                        onScroll={(e: any) => innerX.set(item.id, e.nativeEvent.contentOffset.x)}
                        recycleItems
                        ref={(r: any) => {
                            if (r) innerRefs.set(item.id, r);
                            else innerRefs.delete(item.id);
                        }}
                        renderItem={renderInner}
                        style={{ height: IH, width: W }}
                    />
                </View>
                <View style={{ height: RH - 30 - IH }} />
            </View>
        );
        const ofixed = () => RH;
        setScene(
            <View collapsable={false} ref={outerHost} style={{ backgroundColor: MAGENTA, height: OH, width: W }}>
                <List
                    data={rows}
                    drawDistance={250}
                    estimatedItemSize={RH}
                    getFixedItemSize={ofixed}
                    keyExtractor={key}
                    onScroll={(e: any) => {
                        outerY = e.nativeEvent.contentOffset.y;
                    }}
                    recycleItems
                    ref={outer}
                    renderItem={renderRow}
                    style={{ height: OH, width: W }}
                    synchronous={adapter}
                />
            </View>,
        );
        for (let i = 0; i < 120 && !outer.current?.getNativeScrollRef(); i++) await frame();
        await delay(600);
        const box = await measure(outerHost.current);
        log({ box: box?.map((v) => Math.round(v * px)), stage: "nestedBox" });
        const native = () => outer.current.getNativeScrollRef();
        const tag = () => findNodeHandle(native())!;
        const state = () => {
            const s = outer.current.getState?.();
            return s ? { end: s.end, scroll: s.scroll, start: s.start } : undefined;
        };
        const reset = async () => {
            native().scrollTo({ animated: false, y: 0 });
            await delay(400);
        };
        // N1 programmatic walk, one scrollTo per JS frame, native coverage on every drawn frame.
        if (present) await record("start", "nestedWalk");
        await probe.observe(tag(), true);
        for (let i = 1; i <= STEPS; i++) {
            native().scrollTo({ animated: false, y: i * STEP });
            await frame();
        }
        await frame();
        const walk = await probe.observe(tag(), false);
        if (present) await record("stop", "nestedWalk");
        await delay(300);
        const walkSettled = await probe.observe(tag(), false);
        log({
            end: at(walk),
            expectFirst: `bench/o${Math.floor((STEPS * STEP) / RH)}`,
            expectTopPx: -Math.round(((STEPS * STEP) % RH) * px),
            settled: at(walkSettled),
            stage: "nestedWalk",
            walk: metrics(walk),
        });
        // N1b same walk, snapshot after each step (draw state one frame after the request), every step logged.
        await reset();
        const steps: (number | string | undefined)[][] = [];
        for (let i = 1; i <= STEPS; i++) {
            native().scrollTo({ animated: false, y: i * STEP });
            await frame();
            const d = await probe.observe(tag(), false);
            const s = state();
            steps.push([i, d.y, d.gap, d.first, d.top, d.last, d.bottom, s?.start, s?.end, s?.scroll]);
        }
        log({
            fields: ["i", "y", "gap", "first", "top", "last", "bottom", "start", "end", "scroll"],
            stage: "nestedSteps",
            steps,
        });
        if (present) {
            log({ stage: "presentDone" });
            setScene(null);
            await frame();
            return;
        }
        // N2 programmatic horizontal walk on the first fully visible row.
        const base = STEPS * STEP;
        const r0 = Math.ceil(base / RH);
        async function hcover(r: number) {
            const host = await measure(innerHosts.get(r));
            if (!host) return { missingHost: true, r };
            const [hx] = host;
            const found: [string, number, number][] = [];
            await Promise.all(
                Array.from(innerNodes, async ([id, n]) => {
                    if (!id.startsWith(`${r}:`)) return;
                    const m = await measure(n);
                    if (m && m[2] > 0 && m[0] + m[2] > hx && m[0] < hx + W)
                        found.push([id, m[0] - hx, m[0] - hx + m[2]]);
                }),
            );
            found.sort((a, b) => a[1] - b[1]);
            let edge = 0,
                gap = 0;
            for (const [, l, rr] of found) {
                gap = Math.max(gap, l - edge);
                edge = Math.max(edge, rr);
            }
            gap = Math.max(gap, W - edge);
            return {
                first: found[0]?.[0],
                firstX: found[0] ? Math.round(found[0][1] * 10) / 10 : undefined,
                gap: Math.round(gap * 10) / 10,
                n: found.length,
                r,
                x: innerX.get(r) ?? 0,
            };
        }
        native().scrollTo({ animated: false, y: base });
        await delay(400);
        const hsamples: any[] = [];
        for (let k = 1; k <= 20; k++) {
            innerRefs.get(r0)?.scrollToOffset({ animated: false, offset: k * 130 });
            await frame();
            hsamples.push(await hcover(r0));
        }
        await delay(300);
        const hSettled = await hcover(r0);
        log({
            expectFirst: `${r0}:${Math.floor(2600 / IW)}`,
            expectFirstX: -(2600 % IW),
            hSettled,
            misses: hsamples.filter((s) => !(s.gap <= 1)).length,
            r0,
            stage: "nestedHWalk",
            worstGap: Math.max(...hsamples.map((s) => s.gap ?? 999)),
        });
        // N3 recycling: far rows were never scrolled horizontally; r0 comes back at its own offset.
        native().scrollTo({ animated: false, y: base + 40 * RH });
        await delay(400);
        const farFirst = Math.ceil((base + 40 * RH) / RH);
        const farRows: any[] = [];
        for (let r = farFirst; r < farFirst + 3; r++) farRows.push(await hcover(r));
        native().scrollTo({ animated: false, y: base });
        await delay(400);
        const back = await hcover(r0);
        log({
            back,
            expect: "far rows first r:0 at x 0; back keeps r0 at offset 2600 or resets to 0 consistently",
            farRows,
            stage: "nestedRecycle",
        });
        // N4 native momentum on the outer list (ReactScrollView.fling(14000 px/s)).
        await reset();
        await probe.observe(tag(), true);
        viewport.fling(tag(), "nested");
        const flingMs = await until(() => outerY, 6000);
        const fling = await probe.observe(tag(), false);
        await delay(300);
        log({
            moved: outerY,
            ms: Math.round(flingMs),
            stage: "nestedFling",
            ...metrics(fling),
            end: at(await probe.observe(tag(), false)),
        });
        // Release the viewport to real swipe input.
        const oh = await measure(outerHost.current);
        const gesture = async (
            name: string,
            args: number[],
            read: () => number,
            cover: () => Promise<any>,
            nativeTag?: number,
        ) => {
            const before = read();
            const samples: any[] = [];
            if (nativeTag) await probe.observe(nativeTag, true);
            log({ args: args.map((a) => Math.round(a * px)), name, stage: "GESTURE" });
            const t0 = now();
            let last = before,
                still = now();
            while (now() - t0 < 9000) {
                await frame();
                const v = read();
                if (v !== last) {
                    last = v;
                    still = now();
                    if (!nativeTag) samples.push(await cover());
                } else if (last !== before && now() - still > 700) break;
            }
            const draw = nativeTag ? await probe.observe(nativeTag, false) : undefined;
            await delay(200);
            const end = await cover();
            log({
                after: read(),
                before,
                moved: read() - before,
                name,
                stage: "gesture",
                ...(draw
                    ? metrics(draw)
                    : {
                          misses: samples.filter((s) => !(s.gap <= 2)).length,
                          samples: samples.length,
                          worstGap: Math.max(0, ...samples.map((s) => s.gap ?? 999)),
                      }),
                end,
            });
        };
        native().scrollTo({ animated: false, y: base });
        await delay(400);
        const [ox, oy, , ohh] = oh!;
        const vcover = async () => at(await probe.observe(tag(), false));
        await gesture("vflingForward", [ox + W / 2, oy + ohh - 60, ox + W / 2, oy + 80], () => outerY, vcover, tag());
        await delay(300);
        const vr = Math.ceil(outerY / RH) + 1;
        const vh = await measure(innerHosts.get(vr));
        if (vh) {
            await gesture(
                "hflingForward",
                [vh[0] + W - 40, vh[1] + IH / 2, vh[0] + 90, vh[1] + IH / 2],
                () => innerX.get(vr) ?? 0,
                () => hcover(vr),
            );
            await delay(300);
            await gesture(
                "hflingBack",
                [vh[0] + 90, vh[1] + IH / 2, vh[0] + W - 40, vh[1] + IH / 2],
                () => innerX.get(vr) ?? 0,
                () => hcover(vr),
            );
        } else log({ error: "no visible inner host", name: "hfling", stage: "gesture", vr });
        await delay(300);
        await gesture("vflingBack", [ox + W / 2, oy + 80, ox + W / 2, oy + ohh - 60], () => outerY, vcover, tag());
        setScene(null);
        await frame();
        await frame();
    }

    // ---------- feed: animated jumps and native momentum on variable-height rows ----------
    async function feed(present: boolean) {
        const ref = React.createRef<any>();
        const hostRef = React.createRef<View>();
        const N = 2000,
            OH = 600;
        const data: Row[] = Array.from({ length: N }, (_, id) => ({ id }));
        const nodes = new Map<number, View>();
        async function topOf(index: number) {
            const [host, row] = await Promise.all([measure(hostRef.current), measure(nodes.get(index))]);
            return host && row ? Math.round((row[1] - host[1]) * px) : null;
        }
        let y = 0;
        const renderItem = ({ item }: { item: Row }) => (
            <View
                collapsable={false}
                nativeID={`bench/${item.id}`}
                ref={(node) => {
                    if (node) nodes.set(item.id, node);
                    else nodes.delete(item.id);
                }}
                style={{ backgroundColor: item.id & 1 ? "#cde6fb" : "#e0efff", height: feedHeight(item.id), width: W }}
            >
                <Text style={{ color: "#0b263d", paddingLeft: 10 }}>Row {item.id}</Text>
            </View>
        );
        const showFeed = (rows: Row[]) =>
            setScene(
                <View collapsable={false} ref={hostRef} style={{ backgroundColor: MAGENTA, height: OH, width: W }}>
                    <List
                        data={rows}
                        drawDistance={250}
                        estimatedItemSize={100}
                        keyExtractor={key}
                        maintainVisibleContentPosition
                        onScroll={(e: any) => {
                            y = e.nativeEvent.contentOffset.y;
                        }}
                        recycleItems
                        ref={ref}
                        renderItem={renderItem}
                        style={{ height: OH, width: W }}
                        synchronous={adapter}
                    />
                </View>,
            );
        showFeed(data);
        for (let i = 0; i < 120 && !ref.current?.getNativeScrollRef(); i++) await frame();
        await delay(700);
        const tag = () => findNodeHandle(ref.current.getNativeScrollRef())!;
        // Animated jumps. Each target lands at the top (viewPosition 0) except the explicit end.
        const jumps: [string, () => unknown, (d: Draw) => boolean][] = [];
        for (const index of [1500, 40, 900, 1880, 0, 1200, 1210, 300])
            jumps.push([
                `index${index}`,
                () => ref.current.scrollToIndex({ animated: true, index, viewPosition: 0 }),
                (d) => d.first === `bench/${index}` && Math.abs(d.top ?? 99) <= 2 && d.gap <= 2,
            ]);
        jumps.push([
            "end",
            () => ref.current.scrollToEnd({ animated: true }),
            (d) => d.last === `bench/${N - 1}` && Math.abs(d.bottom ?? 99) <= 2 && d.gap <= 2,
        ]);
        jumps.push([
            "index1000",
            () => ref.current.scrollToIndex({ animated: true, index: 1000, viewPosition: 0 }),
            (d) => d.first === "bench/1000" && Math.abs(d.top ?? 99) <= 2 && d.gap <= 2,
        ]);
        jumps.push([
            "offset0",
            () => ref.current.scrollToOffset({ animated: true, offset: 0 }),
            (d) => d.first === "bench/0" && Math.abs(d.top ?? 99) <= 2 && d.gap <= 2,
        ]);
        if (present) await record("start", "jumps");
        for (const [name, run, ok] of jumps) {
            await probe.observe(tag(), true);
            const result = run();
            const ms = await until(() => y, 5000);
            const act = await probe.observe(tag(), false);
            const index = name.startsWith("index") ? Number(name.slice(5)) : undefined;
            const targetAtEndPx = index === undefined ? undefined : await topOf(index);
            await delay(400);
            const settled = await probe.observe(tag(), false);
            const targetPx = index === undefined ? undefined : await topOf(index);
            const st = ref.current.getState?.();
            log({
                ms: Math.round(ms),
                name,
                ok: ok(settled),
                okEnd: ok(act),
                promise: typeof (result as any)?.then === "function",
                stage: "jump",
                targetAtEndPx,
                targetPx,
                ...metrics(act),
                end: at(act),
                scroll: st?.scroll,
                settled: at(settled),
                start: st?.start,
            });
        }
        if (present) {
            await record("stop", "jumps");
            setScene(null);
            await frame();
            return;
        }
        // Native momentum from the top, twice in the same direction.
        for (const name of ["flingTop", "flingAgain"]) {
            if (name === "flingTop") {
                ref.current.scrollToOffset({ animated: false, offset: 0 });
                await delay(500);
            }
            const before = y;
            await probe.observe(tag(), true);
            const c0 = probe.cpu();
            viewport.fling(tag(), name);
            const ms = await until(() => y, 8000);
            const cpu = probe.cpu() - c0;
            const act = await probe.observe(tag(), false);
            await delay(300);
            log({
                cpu,
                moved: y - before,
                ms: Math.round(ms),
                name,
                stage: "fling",
                ...metrics(act),
                settled: at(await probe.observe(tag(), false)),
            });
        }
        // Real swipe gestures over the same rows.
        const box = await measure(hostRef.current);
        if (box) {
            const [ox, oy, , oh] = box;
            for (const [name, a] of [
                ["swipeForward", [ox + W / 2, oy + oh - 60, ox + W / 2, oy + 80]],
                ["swipeBack", [ox + W / 2, oy + 80, ox + W / 2, oy + oh - 60]],
            ] as const) {
                const before = y;
                await probe.observe(tag(), true);
                log({ args: a.map((v) => Math.round(v * px)), name, stage: "GESTURE" });
                const ms = await until(() => y, 9000, 700);
                const act = await probe.observe(tag(), false);
                await delay(200);
                log({
                    moved: y - before,
                    ms: Math.round(ms),
                    name,
                    stage: "swipe",
                    ...metrics(act),
                    settled: at(await probe.observe(tag(), false)),
                });
            }
        }

        // Replace the data generation while the native fling still owns the offset.
        // An append changes no visible indices, so any extra movement must be momentum.
        ref.current.scrollToOffset({ animated: false, offset: 0 });
        await delay(500);
        await probe.observe(tag(), true);
        viewport.fling(tag(), "flingDuringEdit");
        for (let i = 0; i < 60 && y < 100; i++) await frame();
        if (y < 100) throw Error("No motion before feed edit");
        const atEdit = y;
        showFeed([...data, { id: N }]);
        await until(() => y, 8000);
        const draw = await probe.observe(tag(), false);
        log({ ...metrics(draw), moved: y - atEdit, stage: "flingDuringEdit" });
        if (y <= atEdit || !draw.frames || draw.misses) throw Error("Lost momentum or coverage during feed edit");
        setScene(null);
        await frame();
        await frame();
    }

    return function App() {
        const [scene, set] = React.useState<React.ReactNode>(null);
        const [status, setStatus] = React.useState(`${arm} ${group}`);
        setScene = set;
        React.useEffect(() => {
            (async () => {
                await delay(800);
                log({ mem: probe.memory(), stage: "start" });
                const present = group === "present";
                await nested(present);
                await feed(present);
                log({ mem: probe.memory(), stage: "end" });
            })().then(
                () => {
                    report("DONE");
                    setStatus(`DONE ${arm} ${group}`);
                },
                (e) => {
                    report(`FAIL ${String(e?.stack ?? e).slice(0, 600)}`);
                    setStatus(`FAIL ${String(e)}`);
                },
            );
        }, []);
        return (
            <View style={{ backgroundColor: "white", flex: 1, paddingTop: 60 }}>
                <Text style={{ color: "#112233", height: 30 }}>{status}</Text>
                {scene}
            </View>
        );
    };
}
