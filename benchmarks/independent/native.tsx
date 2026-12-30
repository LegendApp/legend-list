// Mount this fixture with the two prebundled native entries and the same Fabric adapter.
import * as React from "react";
import {
    type NativeScrollEvent,
    type NativeSyntheticEvent,
    PixelRatio,
    Platform,
    type ScrollView,
    Text,
    View,
} from "react-native";

import type { LegendList, LegendListRef, SynchronousScrollAdapter } from "@legendapp/list/react-native";
import { createDataSource, type DataSource } from "@/data-source";

type Item = { id: number; value: number; height?: number };
type Arm = "base" | "rewrite";
type Mode = "fixed" | "dynamic" | "collection";
type Input = { data: Item[]; source?: DataSource<Item>; mode: Mode; arm: Arm; round: number };
type Options = {
    base: typeof LegendList;
    rewrite: typeof LegendList;
    adapter: SynchronousScrollAdapter;
    pairs: number;
    mountOnly?: boolean;
    modes: Mode[];
    cpu?: () => number;
    itemSize?: number;
    visibleRow?: (key: string) => Promise<[number, number]>;
    report: (s: string) => void;
};

const delay = (n: number) => new Promise<void>((done) => setTimeout(done, n));
const nextFrame = () =>
    String(Platform.OS) === "macos" ? delay(16) : new Promise<void>((done) => requestAnimationFrame(() => done()));
const counts = () => ({ boundaries: 0, keys: 0, renders: 0, scrolled: 0, sizes: 0 });
const id = (i: number) => ({ id: i, value: 0 });
const clock = () => performance.now();

const width = 320;

function position(node: View) {
    return new Promise<number>((resolve, reject) => {
        const timer = setTimeout(() => reject(Error("Native view did not measure")), 2000);
        node.measureInWindow((_x, y, w, h) => {
            clearTimeout(timer);
            if (!w || !h) reject(Error("Empty measured row"));
            else resolve(y);
        });
    });
}
export function nativeBenchmark(options: Options) {
    const { adapter, pairs, modes, cpu, report } = options;
    const stages = options.mountOnly ? ["mount"] : ["mount", "seek", "scroll", "paced", "prepend"];
    const itemSize = options.itemSize ?? 50;
    const height = itemSize * 8;
    const list = React.createRef<LegendListRef>();
    const host = React.createRef<View>();
    const nodes = new Map<number, View>();
    let mountedAt: number | undefined;
    let mountRenders = 0;
    let firstPosition: number[] | undefined;
    let onStartReached: (() => void) | undefined;
    let stats = counts();
    const lifecycle: string[] = [];
    const mixedPage = (row: Item) => (row.id === 10 ? undefined : itemSize);
    let order: number[] | undefined;
    const keyExtractor = (item: Item) => {
        stats.keys++;
        return String(item.id);
    };
    const fixed = () => {
        stats.sizes++;
        return itemSize;
    };
    const mixedSize = (row: Item) => (row.id % 5 === 0 ? undefined : row.height);
    let observe: ((offset: number) => void) | undefined;
    function onScroll(event: NativeSyntheticEvent<NativeScrollEvent>) {
        stats.scrolled++;
        observe?.(event.nativeEvent.contentOffset.y);
    }
    async function move(index: number, frames: number[], promises: number[], jump: boolean) {
        const start = clock();
        const target = index * itemSize;
        const landed = new Promise<void>((done, fail) => {
            const timeout = setTimeout(() => fail(Error(`No native offset for ${index}`)), 2000);
            observe = (offset) => {
                if (Math.abs(offset - target) > 1) return;
                clearTimeout(timeout);
                observe = undefined;
                frames.push(clock() - start);
                done();
            };
        });
        const result = jump
            ? list.current!.scrollToIndex({ animated: false, index, viewPosition: 0 })
            : list.current!.scrollToOffset({ animated: false, offset: target });
        await Promise.all([landed, result.then(() => promises.push(clock() - start))]);
    }
    function renderItem({ item }: { item: Item | undefined }) {
        stats.renders++;
        const row = item!;
        order?.push(row.id);
        return (
            <View
                collapsable={false}
                ref={(node) => {
                    if (node) {
                        if (row.id === 0 && firstPosition?.length === 0 && list.current)
                            firstPosition.push(list.current.getState().positionAtIndex(1));
                        if (row.id === 7 && mountedAt === undefined) {
                            mountedAt = clock();
                            mountRenders = stats.renders;
                        }
                        nodes.set(row.id, node);
                    } else nodes.delete(row.id);
                }}
                style={{ backgroundColor: row.id % 2 ? "#e0efff" : "#cde6fb", height: row.height ?? itemSize }}
                testID={`bench-row-${row.id}`}
            >
                <Text style={{ color: "#0b263d", padding: 10 }}>
                    Row {row.id} v{row.value}
                </Text>
            </View>
        );
    }
    return function Benchmark() {
        const [samples] = React.useState(() => new Map<string, number[][]>());
        const [input, setInput] = React.useState<Input>();
        const [status, setStatus] = React.useState("Warming up");
        React.useEffect(() => {
            let running = true;
            let phase = "mount";
            async function locate(expected: number) {
                const row = nodes.get(expected);
                if (!row) throw Error(`Missing row ${expected}`);
                if (options.visibleRow) return options.visibleRow(`bench-row-${expected}`);
                const [top, origin] = await Promise.all([position(row), position(host.current!)]);
                return [list.current!.getState().scroll, top - origin];
            }
            async function check(expected: number, index = expected) {
                const row = nodes.get(expected);
                const state = list.current?.getState();
                if (!row || !state) throw Error(`Missing row ${expected} at ${index}`);
                const [offset, y] = await locate(expected);
                // A partial pixel of the preceding row can count as visible in logical coordinates.
                const pixel = 1 / PixelRatio.get() + 0.01;
                const boundary =
                    state.start === index - 1 &&
                    Math.abs(state.positionAtIndex(index) - state.scroll) <= pixel &&
                    Math.abs(y) <= pixel;
                if (boundary) stats.boundaries++;
                if (
                    (state.start !== index && !boundary) ||
                    Math.abs(state.scroll - index * itemSize) > 1 ||
                    Math.abs(offset - state.scroll) > 1 ||
                    !Number.isFinite(y) ||
                    Math.abs(y) > 1
                )
                    throw Error(
                        JSON.stringify({
                            expected,
                            index,
                            offset,
                            position: state.positionAtIndex(index),
                            scroll: state.scroll,
                            start: state.start,
                            y,
                        }),
                    );
            }
            async function run() {
                if (!adapter.getController()) throw Error("Missing native controller");
                // A fitting end-aligned list exercises mount order without moving the scroll view.
                for (const arm of ["base", "rewrite"] as const) {
                    for (const late of [false, true]) {
                        phase = `${arm} initial end`;
                        const fittingRows: Input = { arm, data: [id(0), id(1)], mode: "fixed", round: -1 };
                        order = [];
                        if (late) {
                            setInput({ ...fittingRows, data: [] });
                            await delay(180);
                        }
                        setInput(fittingRows);
                        await delay(250);
                        await check(0);
                        const second = options.visibleRow
                            ? (await options.visibleRow("bench-row-1"))[1]
                            : (await position(nodes.get(1)!)) - (await position(host.current!));
                        if (
                            order[0] !== 1 ||
                            order[1] !== 0 ||
                            !Number.isFinite(second) ||
                            Math.abs(second - itemSize) > 1
                        )
                            throw Error(`End alignment ${JSON.stringify({ arm, late, order, second })}`);
                        report(`End alignment ${JSON.stringify({ arm, late, order, second })}`);
                        order = undefined;
                        setInput(undefined);
                        await nextFrame();
                        await nextFrame();
                    }
                    // Run animated navigation on a fresh surface and verify the mounted rows before timing.
                    const trip: Input = {
                        arm,
                        data: Array.from({ length: 200 }, (_, i) => id(i)),
                        mode: "fixed",
                        round: -2,
                    };
                    phase = `${arm} motion`;
                    setInput(trip);
                    await delay(300);
                    for (const index of [96, 99, 192]) {
                        phase = `${arm} motion ${index}`;
                        const command =
                            index === 192
                                ? list.current!.scrollToEnd({ animated: true })
                                : list.current!.scrollToIndex({ animated: true, index, viewPosition: 0 });
                        await Promise.race([
                            command,
                            delay(5000).then(() => {
                                throw Error("Animation did not complete");
                            }),
                        ]);
                        await delay(90);
                        await check(index);
                    }
                    setInput({ ...trip, data: [...trip.data, id(200)] });
                    await delay(350);
                    await check(193);
                    report(`Motion PASS ${arm}`);
                    for (const round of [-3, -4]) {
                        setInput(undefined);
                        await nextFrame();
                        await nextFrame();
                        phase = `${arm} measured start ${round}`;
                        setInput({ ...trip, mode: "dynamic", round });
                        await delay(650);
                        const index = round === -3 ? 100 : 96;
                        const [offset, y] = await locate(index);
                        const state = list.current!.getState();
                        const details = JSON.stringify({
                            arm,
                            index,
                            offset,
                            round,
                            scroll: state.scroll,
                            start: state.start,
                            y,
                        });
                        if (
                            !Number.isFinite(y) ||
                            Math.abs(y) > 1 ||
                            (options.visibleRow && Math.abs(offset - index * itemSize) > 1)
                        )
                            throw Error(details);
                        if (Math.abs(state.scroll - index * itemSize) > 1 || Math.abs(state.start - index) > 1) {
                            // Some pinned builds seed AppKit without receiving an initial onScroll.
                            if (arm === "rewrite") throw Error(details);
                            report(`Stale reference state ${details}`);
                        }
                        report(`Start PASS ${details}`);
                    }
                    setInput(undefined);
                    await nextFrame();
                    await nextFrame();
                    phase = `${arm} surviving rows`;
                    const data = trip.data.map((row) => ({ ...row, height: itemSize * [1, 1.5, 1, 0.5][row.id % 4] }));
                    setInput({ ...trip, data, round: -5 });
                    await delay(700);
                    let maxShift = 0;
                    let completed = 0;
                    for (let pass = 0; pass < 6; pass++) {
                        const state = list.current!.getState();
                        const key = state.start;
                        if (arm === "base" && !nodes.has(key)) {
                            report(`Missing reference row ${key} before pass ${pass}`);
                            break;
                        }
                        const [offset, before] = await locate(key);
                        const distance = 5 * itemSize;
                        (list.current!.getNativeScrollRef() as ScrollView).scrollTo({
                            animated: false,
                            y: offset - distance,
                        });
                        await delay(250);
                        if (arm === "base" && !nodes.has(key)) {
                            report(`Lost reference row ${key} on pass ${pass}`);
                            continue;
                        }
                        const [next, after] = await locate(key);
                        completed++;
                        const shift = Math.abs(after - before - distance);
                        if (!Number.isFinite(shift)) throw Error("Invalid measurement");
                        maxShift = Math.max(maxShift, shift);
                        if (shift > 1)
                            report(
                                `Row shifted ${JSON.stringify({ after, arm, before, distance, key, next, offset, pass })}`,
                            );
                    }
                    report(`Anchor ${arm} max shift ${maxShift} over ${completed}/6 steps`);
                    if (arm === "rewrite" && maxShift > 1) throw Error(`Row shifted by ${maxShift}`);
                    setInput(undefined);
                    await nextFrame();
                    await nextFrame();

                    phase = `${arm} sticky handoff`;
                    const headers = { ...trip, round: -8 };
                    setInput(headers);
                    await delay(340);
                    const scrollHost = list.current!.getNativeScrollRef() as ScrollView;
                    const stickyPositions: number[] = [];
                    for (const [units, key, expected] of [
                        [2.5, 0, 10],
                        [5.5, 0, -itemSize / 2],
                        [7.5, 6, 10],
                        [14, 12, 10],
                        [2, 0, 10],
                    ]) {
                        scrollHost.scrollTo({ animated: false, y: units * itemSize });
                        await delay(240);
                        const [, top] = await locate(key);
                        stickyPositions.push(top);
                        if (!Number.isFinite(top) || Math.abs(expected - top) > 1) {
                            report(`Sticky offset ${JSON.stringify({ arm, expected, key, top, units })}`);
                            if (arm === "rewrite") throw Error("Sticky position");
                        }
                    }
                    setInput({ ...headers, round: -9 });
                    await delay(220);
                    const [, normal] = await locate(0);
                    if (Math.abs(normal + 2 * itemSize) > 1) throw Error(`Disabled sticky at ${normal}`);
                    setInput(headers);
                    await delay(220);
                    const [, enabled] = await locate(0);
                    if (Math.abs(enabled - 10) > 1) throw Error(`Reattached sticky at ${enabled}`);
                    report(`Sticky ${arm} ${JSON.stringify({ enabled, normal, stickyPositions })}`);
                    setInput(undefined);
                    await nextFrame();
                    await nextFrame();
                    phase = `${arm} replacement`;
                    setInput({ ...trip, round: -10 });
                    await delay(350);
                    const jump = (row: number) =>
                        list.current!.scrollToOffset({ animated: false, offset: row * itemSize });
                    const replacements: [number, number?][] = [[132.5], [60.5], [6.5]];
                    if (Platform.OS === "android") replacements.push([84.5, 162], [18.5, 0]);
                    for (const [last, animateTo] of replacements) {
                        const requests: Promise<void>[] = [];
                        if (animateTo === undefined) {
                            requests.push(jump(96.5));
                            await nextFrame();
                            requests.push(jump(24.5));
                        } else {
                            const origin = list.current!.getState().scroll;
                            let moving = false;
                            observe = (offset) => {
                                if (Math.abs(offset - origin) > 1) moving = true;
                            };
                            requests.push(
                                list.current!.scrollToOffset({ animated: true, offset: animateTo * itemSize }),
                            );
                            for (let frame = 0; !moving && frame < 60; frame++) await nextFrame();
                            observe = undefined;
                            if (!moving) throw Error("Android animation never moved");
                        }
                        requests.push(jump(last));
                        await Promise.race([
                            Promise.all(requests),
                            delay(2000).then(() => {
                                throw Error("Unsettled replacement");
                            }),
                        ]);
                        await delay(240);
                        const [physical, top] = await locate(Math.ceil(last));
                        const [, pinned] = await locate(Math.floor(last));
                        const active = list.current!.getState().activeStickyIndex;
                        const result = { active, animateTo, arm, last, physical, pinned, top };
                        report(`Replacement ${JSON.stringify(result)}`);
                        if (
                            active !== Math.floor(last) ||
                            Math.abs(top - itemSize / 2) > 1 ||
                            Math.abs(physical - last * itemSize) > 1 ||
                            (arm === "rewrite" && Math.abs(pinned - 10) > 1)
                        ) {
                            throw Error(`Replaced jump ${JSON.stringify(result)}`);
                        }
                    }
                    setInput(undefined);
                    await nextFrame();
                    await nextFrame();
                    phase = `${arm} remount`;
                    const tall: Input = {
                        ...trip,
                        data: [{ ...id(0), height: 2 * itemSize }, ...trip.data.slice(1)],
                        mode: "dynamic",
                        round: -11,
                    };
                    const initial: number[] = [];
                    for (let mount = 0; mount < 2; mount++) {
                        firstPosition = [];
                        setInput(tall);
                        await delay(350);
                        initial.push(firstPosition[0]);
                        const [, top] = await locate(1);
                        if (Math.abs(top - 2 * itemSize) > 1) throw Error(`Tall first row at ${top}`);
                        setInput(undefined);
                        await nextFrame();
                        await nextFrame();
                    }
                    firstPosition = undefined;
                    report(`Remount ${arm} ${JSON.stringify(initial)}`);
                    if (arm === "rewrite" && !(Math.abs(initial[1] - 2 * itemSize) <= 1))
                        throw Error("Missing remount measurement");
                    phase = `${arm} top paging`;
                    let chat = { ...trip, round: -12 };
                    let pages = 0,
                        armed = false;
                    onStartReached = () => {
                        if (!armed) return;
                        pages++;
                        if (pages > 2) return;
                        const added: Item[] = Array.from({ length: 30 }, (_, i) => id(i - pages * 30));
                        chat = { ...chat, data: added.concat(chat.data) };
                        setInput(chat);
                    };
                    setInput(chat);
                    await delay(300);
                    for (let page = 1; page <= 2; page++) {
                        await jump(60);
                        await delay(120);
                        armed = true;
                        await jump(0);
                        await delay(350);
                        const [, top] = await locate(-30 * (page - 1));
                        report(`Paging ${arm} ${page} ${pages} ${top}`);
                        if (pages !== page || Math.abs(top) > 1)
                            throw Error(`Page ${page} landed at ${top}, ${pages} deliveries`);
                        armed = false;
                    }
                    onStartReached = undefined;
                    setInput(undefined);
                    await nextFrame();
                    await nextFrame();
                    phase = `${arm} clipped anchor`;
                    const page = { ...trip, data: trip.data.slice(0, 35), round: -6 };
                    setInput(page);
                    await delay(300);
                    const native = list.current!.getNativeScrollRef() as ScrollView;
                    native.scrollTo({ animated: false, y: 22 * itemSize });
                    await delay(130);
                    native.scrollTo({ animated: false, y: 11.5 * itemSize });
                    await delay(180);
                    const beforePage = await locate(13);
                    const edits = [id(-2), id(-1), ...page.data.filter((row) => row.id !== 12)];
                    setInput({ ...page, data: edits });
                    await delay(200);
                    const removed = await locate(13);
                    setInput({
                        ...page,
                        data: edits.map((row) => (row.id === 10 ? { ...row, height: 1.7 * itemSize } : row)),
                    });
                    await delay(250);
                    const resized = await locate(13);
                    report(`Page ${arm} ${JSON.stringify({ beforePage, removed, resized })}`);
                    if (
                        arm === "rewrite" &&
                        [beforePage, removed, resized].some(
                            ([, y]) => !Number.isFinite(y) || Math.abs(y - 1.5 * itemSize) > 1,
                        )
                    )
                        throw Error("Clipped anchor moved");
                    setInput(undefined);
                    await nextFrame();
                    await nextFrame();

                    phase = `${arm} ready and trim`;
                    lifecycle.length = 0;
                    const measured: Input = { ...page, mode: "dynamic", round: -7 };
                    setInput({ ...measured, data: [] });
                    await delay(180);
                    if (lifecycle.length) throw Error(`Early ${lifecycle}`);
                    setInput(measured);
                    await delay(340);
                    report(`Ready ${arm} ${lifecycle}`);
                    if (lifecycle.join(",") !== "ready-normal,load,ready") throw Error("Missing ready callbacks");
                    const ready = list.current!.getState();
                    report(`Ready layout ${arm} ${ready.contentLength} / ${ready.scrollLength}`);
                    (list.current!.getNativeScrollRef() as ScrollView).scrollTo({ animated: false, y: 24 * itemSize });
                    await delay(160);
                    await check(24);
                    setInput({ ...measured, data: page.data.slice(5) });
                    await nextFrame();
                    await move(10, [], [], false);
                    await delay(200);
                    await check(15, 10);
                    report(`Trim PASS ${arm}`);
                    setInput(undefined);
                    await nextFrame();
                    await nextFrame();
                }
                for (let round = 0; round <= pairs; round++) {
                    for (const arm of (round % 2 ? ["base", "rewrite"] : ["rewrite", "base"]) as Arm[]) {
                        for (const mode of modes) {
                            if (!running) return;
                            const data = Array.from({ length: 10000 }, (_, i) => id(i));
                            const source =
                                mode === "collection"
                                    ? createDataSource({
                                          getItem: (i) => data[i],
                                          getKey: (i) => keyExtractor(data[i]),
                                          getLength: () => data.length,
                                      })
                                    : undefined;
                            let current = { arm, data, mode, round, source };
                            const tag = [round, arm, mode].join(" ");
                            setStatus(tag);
                            await delay(100);
                            const results = [];
                            for (const stage of stages) {
                                phase = `${tag} ${stage}`;
                                stats = counts();
                                let anchor = 0,
                                    index = 0;
                                const frames: number[] = [];
                                const promises: number[] = [];
                                let ticks = 0;
                                if (stage === "mount") {
                                    mountedAt = undefined;
                                    await nextFrame();
                                }
                                const startCpu = cpu?.();
                                const start = clock();
                                if (stage === "mount") {
                                    setInput(current);
                                    while (ticks < 120 && !nodes.has(7)) {
                                        await nextFrame();
                                        ticks++;
                                    }
                                    if (!nodes.has(7) || mountedAt === undefined) throw Error("Initial rows missing");
                                    frames.push(clock() - start);
                                    await delay(220);
                                } else if (stage === "seek") {
                                    for (const target of [6000, 80, 8200, 1200]) {
                                        await move(target, frames, promises, true);
                                        index = anchor = target;
                                        await nextFrame();
                                        await nextFrame();
                                        await check(anchor);
                                    }
                                } else if (stage === "scroll" || stage === "paced") {
                                    const paced = stage === "paced";
                                    for (let i = 1; i <= 20; i++) {
                                        index = anchor = (paced ? 1240 : 1200) + i * 2;
                                        const landed = move(anchor, frames, promises, false);
                                        if (paced) for (let frame = 0; frame < 3; frame++) await nextFrame();
                                        await landed;
                                        if (!paced) await nextFrame();
                                    }
                                } else {
                                    anchor = index = 1280;
                                    for (let i = 1; i <= 8; i++) {
                                        const before = clock();
                                        const added = [id(-2 * i), id(-2 * i + 1)];
                                        if (source) {
                                            data.unshift(...added);
                                            source.insert(0, added.length);
                                        } else {
                                            current = { ...current, data: added.concat(current.data) };
                                            setInput(current);
                                        }
                                        index += 2;
                                        await nextFrame();
                                        await nextFrame();
                                        frames.push(clock() - before);
                                    }
                                }
                                await nextFrame();
                                await nextFrame();
                                const ms = clock() - start;
                                const work = cpu && startCpu != null ? cpu() - startCpu : undefined;
                                await check(anchor, index);
                                const commit = stage === "mount" ? mountedAt! - start : undefined;
                                results.push({
                                    ms,
                                    stage,
                                    work,
                                    ...stats,
                                    commit,
                                    frames,
                                    mountRenders: commit === undefined ? undefined : mountRenders,
                                    mountTicks: commit === undefined ? undefined : ticks,
                                    promises,
                                });
                                if (round) {
                                    const label = `${mode} ${stage}`;
                                    const pairsForStage = samples.get(label) ?? [];
                                    const entry = pairsForStage[round - 1] ?? Array<number>(8).fill(0);
                                    const time = frames.reduce((sum, value) => sum + value, 0);
                                    entry.splice(
                                        arm === "base" ? 0 : 4,
                                        4,
                                        Math.round(ms * 10),
                                        Math.round(time * 10),
                                        Math.round((work ?? -1) * 10),
                                        stats.boundaries,
                                    );
                                    pairsForStage[round - 1] = entry;
                                    samples.set(label, pairsForStage);
                                }
                            }
                            report(JSON.stringify({ arm, mode, results, round, tag }));
                            setInput(undefined);
                            await nextFrame();
                            await nextFrame();
                        }
                    }
                }
                const message = `PASS ${Platform.OS} ${pairs} pairs ${modes.join(" ")}${options.mountOnly ? " (mount only)" : ""}`;
                report(message);
                setStatus(message);
            }
            run().catch((err) => {
                const text = `FAIL ${phase} ${String(err)}`;
                report(text);
                setStatus(text);
            });
            return () => {
                running = false;
            };
        }, []);
        if (status.startsWith("PASS"))
            return (
                <View style={{ backgroundColor: "white", flex: 1, paddingHorizontal: 12, paddingTop: 80 }}>
                    <Text style={{ color: "#112233", fontSize: 17 }}>{status}</Text>
                    <Text style={{ color: "#112233" }}>
                        Median ms · 005fa3f1 / rewrite · {cpu ? "process CPU" : "native events"}
                    </Text>
                    {Array.from(samples, ([label, both]) => {
                        const median = (field: number) => {
                            const numbers = both.map((pair) => pair[field]).sort((a, b) => a - b);
                            return (
                                (numbers[Math.floor((pairs - 1) / 2)] + numbers[Math.floor(pairs / 2)]) /
                                20
                            ).toFixed(1);
                        };
                        return (
                            <Text
                                accessibilityLabel={`sample ${label} ${JSON.stringify(both)}`}
                                accessible
                                key={label}
                                style={{ color: "#112233", fontSize: 15, marginTop: 8 }}
                            >
                                {label} · {median(cpu ? 2 : 1)} / {median(cpu ? 6 : 5)}
                            </Text>
                        );
                    })}
                </View>
            );
        const List = input ? options[input.arm] : options.base;
        const fitting = input?.round === -1;
        const mixed = input?.round === -5;
        const short = input?.round === -6 || input?.round === -7;
        const replacing = input?.round === -10;
        const props = {
            ...(input?.round === -7 && {
                experimental_adaptiveRender: {
                    initialMode: "light" as const,
                    onChange: (mode: string, reason: string) => lifecycle.push(`${reason}-${mode}`),
                },
                onLoad: () => lifecycle.push("load"),
                onReady: () => lifecycle.push("ready"),
            }),
            drawDistance: fitting || mixed ? 0 : 250,
            estimatedItemSize: itemSize,
            estimatedListSize:
                input && !mixed && input.round <= -3
                    ? { height: input.round === -3 ? height : height - 2 * itemSize, width }
                    : undefined,
            getFixedItemSize:
                input?.round === -6 ? mixedPage : mixed ? mixedSize : input?.mode === "dynamic" ? undefined : fixed,
            initialScrollAtEnd: fitting || mixed,
            initialScrollIndex:
                input?.round === -3 ? 100 : input?.round === -4 ? { index: 103, viewPosition: 1 } : undefined,
            maintainScrollAtEnd: input?.round === -2,
            maintainVisibleContentPosition: true,
            onScroll,
            onStartReached,
            recycleItems: !fitting,
            ref: list,
            renderItem,
            stickyHeaderConfig: replacing || input?.round === -8 ? { offset: 10 } : undefined,
            stickyHeaderIndices: replacing
                ? Array.from({ length: 34 }, (_, i) => 6 * i)
                : input?.round === -8
                  ? [0, 6, 12, 18]
                  : undefined,
            style: { height: fitting ? itemSize * 2 : height, width },
            synchronous: fitting || mixed || short || replacing || (input && input.round <= -11) ? undefined : adapter,
        };
        return (
            <View style={{ backgroundColor: "white", flex: 1, paddingTop: 80 }}>
                <Text style={{ color: "#112233", height: 85 }}>{status}</Text>
                <View collapsable={false} ref={host} style={{ backgroundColor: "#ff00ff", height, width }}>
                    {input &&
                        (input.source ? (
                            <List {...props} dataSource={input.source} />
                        ) : (
                            <List {...props} data={input.data} keyExtractor={keyExtractor} />
                        ))}
                </View>
            </View>
        );
    };
}
