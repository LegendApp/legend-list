import React from "react";
import { AppRegistry, Text, View } from "react-native";

import { LegendList as base } from "./perf-base";
import { LegendList as rewrite } from "./perf-rewrite";

async function bounded(request) {
    let timer;
    try {
        return await Promise.race([
            request,
            new Promise((_, reject) => {
                timer = setTimeout(() => reject(Error("jump timeout")), 2500);
            }),
        ]);
    } finally {
        clearTimeout(timer);
    }
}

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const rows = Array.from({ length: 315 }, (_, i) => i);
const sizes = [];
for (const dir of [0, 2, 3, 1]) {
    for (let file = dir; file < 48; file += 4) {
        sizes.push(undefined, 40);
        for (let hunk = 0; hunk < 1 + (file % 5); hunk++) {
            sizes.push(54, ...Array(5 + 2 * (2 + ((file * 7) % 11))).fill(22));
        }
    }
}
const files = sizes.map((_, i) => i);
const fixed = (i) => sizes[i];
const type = (i) => (sizes[i] === undefined ? "group" : "line");
const message = (i) => [93, 93, 93, 69, 183, 148, 129, 93, 93, 262][i % 10];
const width = () => 80;
const scenarios = ["files", "refresh", "chat0", "chat10", "ltr", "rtl"];

async function bounds(view) {
    if (!view) throw Error("missing host");
    return new Promise((resolve, reject) => {
        const timeout = setTimeout(() => reject(Error("missing measurement")), 1000);
        view.measureInWindow((x, y, w, h) => {
            clearTimeout(timeout);
            resolve({ h, w, x, y });
        });
    });
}

function App() {
    const list = React.useRef(null);
    const root = React.useRef(null);

    const [input, setInput] = React.useState(null);
    const [result, setResult] = React.useState(null);
    const horizontal = input?.horizontal;
    const chat = input?.chat;
    const views = input?.views;
    const renderItem = React.useCallback(
        ({ item }) => {
            const size = horizontal ? { width: 80 } : { height: chat ? message(item) : (fixed(item) ?? 43) };
            return (
                <View
                    collapsable={false}
                    ref={(view) => {
                        if (view) views.set(item, view);
                        else views.delete(item);
                    }}
                    style={size}
                >
                    <Text>{item}</Text>
                </View>
            );
        },
        [horizontal, chat, views],
    );

    React.useEffect(() => {
        const lines = [];
        let failed = 0;

        async function run(arm, name) {
            const chat = name.startsWith("chat");
            const horizontal = name === "ltr" || name === "rtl";
            const key = arm + " " + name;
            const views = new Map();
            const initial = {
                arm,
                chat,
                data: chat ? rows.slice(-35) : horizontal ? rows : files,
                horizontal,
                key,
                name,
                views,
            };
            setInput(initial);
            await wait(600);
            const outer = await bounds(root.current);
            if (outer.w !== 320 || outer.h !== 584 || !global.HermesInternal || __DEV__) throw Error("invalid fixture");
            const values = [];
            async function check(id, expected, bottom = false) {
                const node = views.get(id);
                const position = node ? await bounds(node) : undefined;
                const delta =
                    position && position.w > 0 && position.h > 0
                        ? horizontal
                            ? position.x - outer.x - expected
                            : position.y - outer.y + (bottom ? position.h : 0) - expected
                        : undefined;
                if (delta == null) {
                    const current = await Promise.all([...views].map(async ([i, v]) => [i, await bounds(v)]));
                    const visible = current
                        .filter(([, r]) =>
                            horizontal
                                ? r.x < outer.x + outer.w && r.x + r.w > outer.x
                                : r.y < outer.y + outer.h && r.y + r.h > outer.y,
                        )
                        .map(([i]) => i);
                    values.push(
                        visible.length ? "showing" + Math.min(...visible) + "-" + Math.max(...visible) : "empty",
                    );
                } else values.push(Math.round(delta * 10) / 10);
                if (!(Math.abs(delta) <= 2)) failed++;
            }
            const jump = async (index) => {
                const request =
                    index < 0
                        ? list.current.scrollToEnd({ animated: false })
                        : list.current.scrollToIndex({ animated: false, index, viewPosition: 0 });
                await bounded(request);
                await wait(950);
            };
            if (chat) {
                const pad = name === "chat0" ? 0 : 10;
                for (let length = 70; length <= rows.length; length += 35) {
                    await bounded(list.current.scrollToOffset({ animated: false, offset: 0 }));
                    await wait(300);
                    const first = rows.length - length + 35;
                    await check(first, pad);
                    setInput({ ...initial, data: rows.slice(-length) });
                    await wait(length === rows.length ? 1500 : 400);
                    await check(first, pad);
                }
            } else if (horizontal) {
                for (const index of [0, 157, 311, 0]) {
                    await jump(index);
                    await check(index, name === "rtl" ? 240 : 0);
                }
            } else {
                for (const index of [-1, 1470, 0, -1]) {
                    await jump(index);
                    await check(index < 0 ? files.length - 1 : index, index < 0 ? outer.h : 0, index < 0);
                    setInput({ ...initial });
                    await wait(400);
                    await check(index < 0 ? files.length - 1 : index, index < 0 ? outer.h : 0, index < 0);
                }
            }
            return values.join(",");
        }

        async function compare() {
            for (const [i, name] of scenarios.entries()) {
                for (const arm of i % 2 ? ["rewrite", "base"] : ["base", "rewrite"]) {
                    try {
                        lines.push(arm + " " + name + " " + (await run(arm, name)));
                    } catch (error) {
                        failed++;
                        lines.push(arm + " " + name + " " + String(error));
                    }
                }
            }
            setResult(["App cases complete " + lines.length + "/12 failures=" + failed, ...lines]);
        }
        compare();
    }, []);

    if (result)
        return (
            <View style={{ paddingTop: 70 }}>
                {result.map((line) => (
                    <Text accessibilityLabel={line} accessible key={line} style={{ fontSize: 11, marginBottom: 5 }}>
                        {line}
                    </Text>
                ))}
            </View>
        );
    if (!input) return null;
    const List = input.arm === "base" ? base : rewrite;
    const props = input.horizontal
        ? { estimatedItemSize: 80, getFixedItemSize: width, horizontal: true, rtl: input.name === "rtl" }
        : input.chat
          ? {
                contentContainerStyle: { paddingBottom: 8, paddingTop: input.name === "chat0" ? 0 : 10 },
                initialScrollAtEnd: true,
                maintainScrollAtEnd: true,
                maintainVisibleContentPosition: true,
            }
          : {
                estimatedItemSize: 22,
                getFixedItemSize: input.name === "refresh" ? (i) => fixed(i) : fixed,
                getItemType: input.name === "refresh" ? (i) => type(i) : type,
            };
    return (
        <View style={{ paddingTop: 70 }}>
            <Text>{input.key}</Text>
            <View collapsable={false} ref={root} style={{ height: 584, width: 320 }}>
                <List
                    {...props}
                    data={input.data}
                    key={input.key}
                    keyExtractor={String}
                    recycleItems
                    ref={list}
                    renderItem={renderItem}
                />
            </View>
        </View>
    );
}

AppRegistry.registerComponent("Fixture", () => App);
