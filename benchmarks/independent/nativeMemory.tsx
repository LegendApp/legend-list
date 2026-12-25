import * as React from "react";
import { findNodeHandle, NativeModules, PixelRatio, type ScrollView, Text, View } from "react-native";

import type { LegendList, LegendListRef, SynchronousScrollAdapter } from "@legendapp/list/react-native";
import { createDataSource, type DataSource } from "@/data-source";

type Message = { id: number; words: number };
type Scene = { data: Message[] } | { dataSource: DataSource<Message> };
type Options = {
    base: typeof LegendList;
    rewrite: typeof LegendList;
    arm: "base" | "rewrite";
    adapter: SynchronousScrollAdapter;
    steps?: number;
    richText?: boolean;
    passes?: number;
    report: (line: string) => void;
    mode?: "feedChat" | "chatOnly";
    snapMs?: number;
};
type Draw = { first: string; last: string; bottom: number; top: number; y: number; frames: number; gap: number };
const probe = NativeModules.ListMemory as {
    cpu(): number;
    memory(): Record<string, number>;
    observe(tag: number, start: boolean): Promise<Draw>;
    heap?(collect: boolean): string;
};
const frame = () => new Promise<void>((done) => requestAnimationFrame(() => done()));
const delay = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));
const words =
    "I reviewed the new photos from our weekend trip and found a few favorites we should print for the wall near the kitchen window. "
        .repeat(6)
        .split(" ");
const create = (id: number) => ({ id, words: 4 + (Math.abs(id * 37) % 41) });
const key = (item: Message) => String(item.id);
const follow = { animated: false };

export function nativeMemory({
    base,
    rewrite,
    arm,
    adapter,
    steps = 480,
    richText = false,
    passes = 2,
    report,
    mode,
    snapMs = 2500,
}: Options) {
    if (!Number.isInteger(passes) || passes < 2) throw Error("Use at least two feed passes");
    const List = arm === "base" ? base : rewrite;
    const ref = React.createRef<LegendListRef>();
    let renders = 0;
    const renderItem = ({ item }: { item: Message | undefined }) => {
        renders++;
        const { id, words: length } = item!;
        const media = id % 7 === 0;
        return (
            <View
                collapsable={false}
                nativeID={`bench/${id}/${length}`}
                style={{ flexDirection: "row", paddingVertical: 6 }}
            >
                <View
                    style={{ backgroundColor: id % 2 ? "#82b0cd" : "#d7ad82", borderRadius: 16, height: 32, width: 32 }}
                />
                <View style={{ flex: 1, marginHorizontal: 10 }}>
                    <Text style={{ fontSize: 13, fontWeight: "600", lineHeight: 18 }}>
                        {id % 2 ? "Sam" : "Alex"} · {id}
                    </Text>
                    <Text style={{ fontSize: 15, lineHeight: 20 }}>
                        {richText
                            ? words.slice(0, length).map((word, index) => (
                                  <Text key={index} style={{ color: index % 5 ? "#242a34" : "#27638d" }}>
                                      {index ? " " : ""}
                                      {word}
                                  </Text>
                              ))
                            : words.slice(0, length).join(" ")}
                    </Text>
                    {media && (
                        <View
                            style={{ backgroundColor: "#bacfdf", height: 90 + Math.abs(id % 4) * 24, marginTop: 5 }}
                        />
                    )}
                    {id % 3 === 0 && (
                        <Text style={{ color: "#48705c", fontSize: 12, lineHeight: 17 }}>Liked by 3 people</Text>
                    )}
                </View>
            </View>
        );
    };
    const host = () => ref.current!.getNativeScrollRef() as ScrollView;
    const draw = (start = false) => probe.observe(findNodeHandle(host())!, start);
    function sample(stage: string, values: object = {}) {
        report(
            JSON.stringify({
                arm,
                stage,
                ...values,
                ...probe.memory(),
                heap: mode && probe.heap ? JSON.parse(probe.heap(false)) : undefined,
            }),
        );
    }
    async function snap(stage: string) {
        report(`SNAP ${stage}`);
        await delay(snapMs);
    }
    async function collect(prefix: string) {
        if (!probe.heap) return;
        for (let i = 0; i < 3; i++) {
            probe.heap(true);
            await delay(500);
            sample(prefix + i);
        }
    }
    async function measure(stage: string, work: () => Promise<void>) {
        renders = 0;
        await draw(true);
        const start = performance.now();
        const cpu = probe.cpu();
        await work();
        await frame();
        await frame();
        const elapsed = performance.now() - start;
        const used = probe.cpu() - cpu;
        const activity = await draw();
        await delay(350);
        const settled = await draw();
        sample(stage, { activity, cpu: used, elapsed, renders, settled });
        if (!settled.first || settled.gap > 2 || !activity.frames) throw Error(`Invalid viewport after ${stage}`);
        return settled;
    }
    async function walk(n: number) {
        for (let i = 1; i <= n; i++) {
            host().scrollTo({ animated: false, y: i * 320 });
            await frame();
        }
    }
    async function run(setScene: (scene: Scene | null) => void) {
        async function mount(scene: Scene, stage: string) {
            renders = 0;
            const start = performance.now();
            setScene(scene);
            for (let i = 0; i < 120; i++) {
                await frame();
                if (ref.current?.getNativeScrollRef()) {
                    const view = await draw();
                    if (view.first && view.gap <= 2) {
                        const ready = performance.now() - start;
                        await delay(450);
                        const settled = await draw();
                        sample(stage, { ready, renders, settled });
                        if (settled.gap > 2 || !settled.first) throw Error(`Failed to settle ${stage}`);
                        return settled;
                    }
                }
            }
            throw Error(`No coverage on ${stage}`);
        }
        async function clear() {
            setScene(null);
            await delay(700);
            if (ref.current) throw Error("List still mounted");
        }
        await mount({ data: Array.from({ length: 200 }, (_, i) => create(i)) }, "warmup");
        await walk(24);
        await clear();
        sample("warm");
        async function feed() {
            const data = Array.from({ length: 50000 }, (_, i) => create(i));
            sample("feedInput");
            await mount({ data }, "feedMount");
            for (let pass = 1; pass <= passes; pass++) {
                const stage = pass === 1 ? "scan" : pass === 2 ? "repeat" : `repeat${pass}`;
                if (pass > 1) {
                    host().scrollTo({ animated: false, y: 0 });
                    await delay(350);
                    const start = await draw();
                    if (start.y !== 0 || start.first !== "bench/0/4" || start.gap > 2) throw Error("Reset failed");
                    if (pass === 2) sample("reset", { settled: start });
                }
                const result = await measure(stage, () => walk(steps));
                if (
                    Math.abs(result.y - PixelRatio.getPixelSizeForLayoutSize(steps * 320)) >
                    PixelRatio.getPixelSizeForLayoutSize(320)
                )
                    throw Error("Scroll did not advance");
            }
            await measure("jumps", async () => {
                for (const y of [500000, 1800000, 3200000, 800000, 2100000, 1400000, 3400000, 400000]) {
                    host().scrollTo({ animated: false, y });
                    for (let i = 0; i < 6; i++) await frame();
                }
            });
            await clear();
        }
        if (mode !== "chatOnly") {
            await feed();
            sample("feedUnmount");
        }
        async function chat() {
            const rows = Array.from({ length: 10000 }, (_, i) => create(i));
            const dataSource = createDataSource({
                getItem: (i) => rows[i],
                getKey: (i) => key(rows[i]),
                getLength: () => rows.length,
            });
            sample("chatInput");
            const end = await mount({ dataSource }, "chatMount");
            if (end.last !== "bench/9999/24" || Math.abs(end.bottom) > 2) report("START_MISSED");
            const after = await measure("prepend", async () => {
                for (let i = 0; i < 24; i++) {
                    rows.unshift(...Array.from({ length: 10 }, (_, j) => create(j - 10 * (i + 1))));
                    dataSource.insert(0, 10);
                    await frame();
                    await frame();
                }
            });
            if (end.first !== after.first || Math.abs(end.top - after.top) > 2) report("ANCHOR_DRIFT");
            const result = await measure("stream", async () => {
                for (let id = 10000; id < 10008; id++) {
                    rows.push({ id, words: 4 });
                    dataSource.insert(rows.length - 1);
                    await frame();
                    for (let i = 1; i <= 8; i++) {
                        rows[rows.length - 1] = { id, words: 4 + i * 5 };
                        dataSource.update(rows.length - 1);
                        await frame();
                        await frame();
                    }
                }
            });
            if (result.last !== "bench/10007/44" || Math.abs(result.bottom) > 2) report("TAIL_MISSED");
            await clear();
        }
        await chat();
        sample("chatUnmount");
        if (mode) {
            // Idle after the workload: no list mounted, no forced GC until "collected".
            const idleStart = performance.now();
            for (const at of [0, 2000, 5000, 10000]) {
                await delay(Math.max(0, at - (performance.now() - idleStart)));
                sample(`idle${at / 1000}s`);
            }
            await snap("idle");
            if (probe.heap) {
                await collect("collected");
                await snap("collected");
            }
        } else {
            await delay(1500);
            sample("idle");
        }
        report("DONE");
    }
    return function MemoryApp() {
        const [scene, setScene] = React.useState<Scene | null>(null);
        React.useEffect(() => {
            run(setScene).catch((error) => report(`FAIL ${String(error)}`));
        }, []);
        const chat = scene && "dataSource" in scene;
        const props = {
            drawDistance: 650,
            estimatedItemSize: 136,
            initialScrollAtEnd: !!chat,
            maintainScrollAtEnd: chat ? follow : undefined,
            maintainVisibleContentPosition: true,
            recycleItems: true,
            ref,
            renderItem,
            style: { flex: 1, width: 340 },
            synchronous: adapter,
        };
        return (
            <View style={{ alignItems: "center", backgroundColor: "white", flex: 1, paddingTop: 60 }}>
                <Text>
                    Legend List · {arm} · {scene ? (chat ? "Chat" : "Feed") : "Idle"}
                </Text>
                {scene &&
                    ("dataSource" in scene ? (
                        <List {...props} dataSource={scene.dataSource} />
                    ) : (
                        <List {...props} data={scene.data} keyExtractor={key} />
                    ))}
            </View>
        );
    };
}
