import * as React from "react";
import { PixelRatio, Text, View } from "react-native";

import type { LegendList, LegendListRef, SynchronousScrollAdapter } from "@legendapp/list/react-native";
import { createDataSource, type DataSource } from "@/data-source";

type Message = {
    id: number;
    author: string;
    text: string;
    quote?: string;
    media?: { height: number; width: number; color: string };
};
type Arm = "base" | "rewrite";
type Mode = "array" | "collection";
type Input = { arm: Arm; mode: Mode; source?: DataSource<Message>; key: number };
type Options = {
    base: typeof LegendList;
    rewrite: typeof LegendList;
    adapter: SynchronousScrollAdapter;
    rounds?: number;
};
// Deterministic integer hash -> [0, 1).
function rand(i: number, salt: number) {
    let x = (Math.imul(i + 1, 0x9e3779b1) ^ Math.imul(salt + 7, 0x85ebca6b)) >>> 0;
    x ^= x >>> 16;
    x = Math.imul(x, 0x7feb352d) >>> 0;
    x ^= x >>> 15;
    x = Math.imul(x, 0x846ca68b) >>> 0;
    x ^= x >>> 16;
    return (x >>> 0) / 4294967296;
}
const words =
    "a an the to of in on it is was for and but or so we you they this that with from about just really maybe still very bring meeting tomorrow afternoon weekend photo video message thread reply update deploy release review numbers chart market price token budget schedule dinner coffee airport lunch flight hotel tickets concert parking groceries birthday presents interesting complicated straightforward unfortunately definitely approximately implementation conversation recommendations".split(
        " ",
    );
const authors = ["Ana", "Ben", "Chidi", "Dana", "Eli", "Farah", "Gus", "Hana"];
const colors = ["#d7c4a3", "#a3c4d7", "#c4d7a3", "#d7a3c4", "#b0b0d0"];
function sentence(i: number, salt: number, count: number) {
    const out: string[] = [];
    for (let w = 0; w < count; w++) out.push(words[Math.floor(rand(i * 131 + w, salt) * words.length)]);
    return out.join(" ");
}
function makeMessages(count: number): Message[] {
    return Array.from({ length: count }, (_, id) => {
        const r = rand(id, 1);
        // Mostly short chat lines, some paragraphs, a few long posts.
        const length =
            r < 0.5
                ? 2 + Math.floor(rand(id, 2) * 10)
                : r < 0.85
                  ? 12 + Math.floor(rand(id, 3) * 30)
                  : 45 + Math.floor(rand(id, 4) * 60);
        const m = rand(id, 5);
        const media =
            m < 0.2
                ? {
                      color: colors[id % colors.length],
                      height: [96, 140, 180, 220, 300][Math.floor(rand(id, 6) * 5)],
                      width: [180, 240, 296][Math.floor(rand(id, 7) * 3)],
                  }
                : undefined;
        const quote = rand(id, 8) < 0.12 ? sentence(id, 9, 6 + Math.floor(rand(id, 10) * 20)) : undefined;
        return { author: authors[id % authors.length], id, media, quote, text: sentence(id, 11, length) };
    });
}

const width = 320;
const height = 600;
const targets = [6000, 80, 8200, 1200];
const settleLimit = 4000;
const checkpoints = [500, 2500];
const delay = (n: number) => new Promise<void>((done) => setTimeout(done, n));
const nextFrame = () => new Promise<void>((done) => requestAnimationFrame(() => done()));
const tolerance = 1 / PixelRatio.get() + 0.01;

type Box = { id: number; top: number; bottom: number };
type Scan = { gap: number; overlap: number; order: number; rows: number; topId: number | null };

export function nativeUneven(options: Options) {
    const { adapter, rounds = 2 } = options;
    const data = makeMessages(10_000);
    const count = data.length;
    const list = React.createRef<LegendListRef>();
    const host = React.createRef<View>();
    const nodes = new Map<number, View>();

    let lastOffset = 0;
    let lastScrollAt = 0;
    const keyExtractor = (item: Message) => String(item.id);
    function onScroll(event: { nativeEvent: { contentOffset: { y: number } } }) {
        lastOffset = event.nativeEvent.contentOffset.y;
        lastScrollAt = Date.now();
    }
    function renderItem({ item: row }: { item: Message | undefined }) {
        if (!row) throw Error("Missing message");
        let mine: View | null = null;
        return (
            <View
                accessibilityLabel={`msg ${row.id}`}
                accessible
                collapsable={false}
                ref={(node) => {
                    if (node) {
                        mine = node;
                        nodes.set(row.id, node);
                    } else if (mine && nodes.get(row.id) === mine) nodes.delete(row.id);
                }}
                style={{
                    backgroundColor: row.id % 2 ? "#eef4fb" : "#ffffff",
                    paddingHorizontal: 12,
                    paddingVertical: 8,
                }}
            >
                <Text style={{ color: "#4a5a6a", fontSize: 12 }}>
                    {row.author} · #{row.id}
                </Text>
                {row.quote ? (
                    <View style={{ borderColor: "#9ab", borderLeftWidth: 3, marginTop: 4, paddingLeft: 6 }}>
                        <Text numberOfLines={2} style={{ color: "#456", fontSize: 13 }}>
                            {row.quote}
                        </Text>
                    </View>
                ) : null}
                <Text style={{ color: "#123", fontSize: 15, lineHeight: 20, marginTop: 4 }}>{row.text}</Text>
                {row.media ? (
                    <View
                        style={{
                            backgroundColor: row.media.color,
                            borderRadius: 8,
                            height: row.media.height,
                            marginTop: 6,
                            width: row.media.width,
                        }}
                    />
                ) : null}
            </View>
        );
    }
    function measure(node: View) {
        return new Promise<[number, number] | undefined>((resolve) => {
            const timer = setTimeout(() => resolve(undefined), 500);
            node.measureInWindow((_x, y, _w, h) => {
                clearTimeout(timer);
                resolve(h ? [y, h] : undefined);
            });
        });
    }
    let hostY = 0;
    async function rowTop(id: number) {
        const node = nodes.get(id);
        if (!node) return undefined;
        const m = await measure(node);
        return m ? m[0] - hostY : undefined;
    }
    async function scan(): Promise<Scan> {
        const boxes: Box[] = [];
        await Promise.all(
            Array.from(nodes, async ([id, node]) => {
                const m = await measure(node);
                if (!m) return;
                const top = m[0] - hostY;
                const bottom = top + m[1];
                if (bottom > tolerance && top < height - tolerance) boxes.push({ bottom, id, top });
            }),
        );
        boxes.sort((a, b) => a.top - b.top || a.id - b.id);
        if (!boxes.length) return { gap: height, order: 0, overlap: 0, rows: 0, topId: null };
        let gap = Math.max(0, boxes[0].top);
        const last = boxes[boxes.length - 1];
        if (last.id !== count - 1) gap = Math.max(gap, height - last.bottom);
        let overlap = 0;
        let order = 0;
        let reach = boxes[0].bottom;
        for (let i = 1; i < boxes.length; i++) {
            const d = boxes[i].top - reach;
            if (d > tolerance) gap = Math.max(gap, d);
            if (d < -tolerance) overlap = Math.max(overlap, -d);
            if (boxes[i].id !== boxes[i - 1].id + 1) order++;
            reach = Math.max(reach, boxes[i].bottom);
        }
        const r = (n: number) => Math.round(n * 10) / 10;
        return {
            gap: gap > tolerance ? r(gap) : 0,
            order,
            overlap: r(overlap),
            rows: boxes.length,
            topId: boxes[0].id,
        };
    }
    async function quiet() {
        for (let i = 0; i < 80 && Date.now() - lastScrollAt < 150; i++) await delay(25);
        await nextFrame();
        await nextFrame();
    }
    const r1 = (n: number | undefined) => (n === undefined ? null : Math.round(n * 10) / 10);
    async function jump(target: number) {
        await quiet();
        let error: string | undefined;
        let resolved = false;
        const command = list.current!.scrollToIndex({ animated: false, index: target, viewPosition: 0 });
        Promise.resolve(command).then(
            () => {
                resolved = true;
            },
            (e) => {
                error = String(e);
            },
        );
        // Wait until the target row is aligned for 250ms, or give up after settleLimit.
        const start = Date.now();
        let alignedSince: number | undefined;
        let aligned = false;
        while (Date.now() - start < settleLimit) {
            await nextFrame();
            const y = await rowTop(target);
            if (y !== undefined && Math.abs(y) <= tolerance) {
                alignedSince ??= Date.now();
                if (Date.now() - alignedSince >= 250) {
                    aligned = true;
                    break;
                }
            } else alignedSince = undefined;
        }
        const offsetAtSettle = lastOffset;

        const checks = [];
        let waited = 0;
        for (const at of checkpoints) {
            await delay(at - waited);
            waited = at;
            await nextFrame();
            const y = await rowTop(target);
            const s = await scan();
            checks.push({ at, y, ...s });
        }
        const problems: string[] = [];
        if (!aligned) problems.push("never-aligned");
        if (error) problems.push(`error=${error}`);
        if (!resolved) problems.push("unresolved");
        for (const c of checks) {
            if (c.y === undefined) problems.push(`@${c.at}:target-unmounted`);
            else if (Math.abs(c.y) > tolerance) problems.push(`@${c.at}:y=${c.y}`);
            if (c.topId !== target) problems.push(`@${c.at}:topId=${c.topId}`);
            if (c.gap) problems.push(`@${c.at}:gap=${c.gap}`);
            if (c.overlap) problems.push(`@${c.at}:overlap=${c.overlap}`);
            if (c.order) problems.push(`@${c.at}:order=${c.order}`);
        }
        if (Math.abs(lastOffset - offsetAtSettle) > tolerance)
            problems.push(`drift=${r1(lastOffset - offsetAtSettle)}`);
        return { checks: checks.map(({ at, y, topId }) => [at, r1(y), topId]), problems, target };
    }

    return function Functional({ priorFailures = [] }: { priorFailures?: readonly string[] } = {}) {
        const [input, setInput] = React.useState<Input>();
        const [status, setStatus] = React.useState("Starting");
        const [lines, setLines] = React.useState<string[]>([]);
        React.useEffect(() => {
            let running = true;
            const out: string[] = [];
            const failures = [...priorFailures];
            let key = 0;
            async function mount(arm: Arm, mode: Mode) {
                setInput(undefined);
                await nextFrame();
                await nextFrame();
                nodes.clear();
                lastOffset = 0;
                const source =
                    mode === "collection"
                        ? createDataSource({
                              getItem: (i) => data[i],
                              getKey: (i) => keyExtractor(data[i]),
                              getLength: () => data.length,
                          })
                        : undefined;
                setInput({ arm, key: ++key, mode, source });
                for (let i = 0; i < 120 && !nodes.has(3); i++) await nextFrame();
                if (!nodes.has(3)) throw Error("Initial rows missing");
                await delay(300);
                hostY = (await measure(host.current!))![0];
                const s = await scan();
                if (s.topId !== 0 || s.gap || s.overlap || s.order) throw Error(`bad initial ${JSON.stringify(s)}`);
            }
            async function run() {
                if (!adapter.getController()) throw Error("Missing native controller");
                for (let round = 0; round < rounds; round++) {
                    for (const mode of ["array", "collection"] as Mode[]) {
                        for (const arm of (round % 2 ? ["base", "rewrite"] : ["rewrite", "base"]) as Arm[]) {
                            if (!running) return;
                            const tag = `${round} ${mode} ${arm}`;
                            setStatus(tag);
                            try {
                                await mount(arm, mode);
                                const jumps = [];
                                for (const target of targets) jumps.push(await jump(target));
                                const line = JSON.stringify({ arm, jumps, mode, round });
                                out.push(line);
                                for (const j of jumps)
                                    if (j.problems.length) failures.push(`${tag} ${j.target} ${j.problems.join(" ")}`);
                            } catch (e) {
                                const text = `${tag} THROW ${String(e)}`;
                                failures.push(text);
                                out.push(JSON.stringify({ arm, error: String(e), mode, round }));
                            }
                        }
                    }
                }
                setInput(undefined);
                const done = `DONE functional ${rounds} rounds failures=${failures.length}`;
                setLines([...failures.map((f) => `FAILURE ${f}`), ...out]);
                setStatus(done);
            }
            run().catch((err) => {
                const text = `FAIL ${String(err)}`;
                setLines([...failures.map((f) => `FAILURE ${f}`), ...out]);
                setStatus(text);
            });
            return () => {
                running = false;
            };
        }, []);
        if (status.startsWith("DONE") || status.startsWith("FAIL"))
            return (
                <View style={{ backgroundColor: "white", flex: 1, paddingTop: 60 }}>
                    <Text accessibilityLabel={status} accessible style={{ color: "#112233" }}>
                        {status}
                    </Text>
                    {lines.map((line, i) => (
                        <Text
                            accessibilityLabel={`R${i} ${line}`}
                            accessible
                            key={i}
                            numberOfLines={2}
                            style={{ fontSize: 7 }}
                        >
                            {line}
                        </Text>
                    ))}
                </View>
            );
        const List = input ? options[input.arm] : undefined;
        const props = {
            drawDistance: 250,
            estimatedItemSize: 120,
            maintainVisibleContentPosition: true,
            onScroll,
            recycleItems: true,
            ref: list,
            renderItem,
            style: { height, width },
            synchronous: adapter,
        };
        return (
            <View style={{ backgroundColor: "white", flex: 1, paddingTop: 60 }}>
                <Text accessibilityLabel={`status ${status}`} accessible style={{ color: "#112233", height: 30 }}>
                    {status}
                </Text>
                <View collapsable={false} ref={host} style={{ backgroundColor: "#ff00ff", height, width }}>
                    {input &&
                        List &&
                        (input.source ? (
                            <List key={input.key} {...props} dataSource={input.source} />
                        ) : (
                            <List key={input.key} {...props} data={data} keyExtractor={keyExtractor} />
                        ))}
                </View>
            </View>
        );
    };
}
