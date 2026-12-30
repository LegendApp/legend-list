import React from "react";
import { AppRegistry, NativeModules, Text, View } from "react-native";
import { synchronousScroll as adapter } from "./node_modules/@legendapp/list-synchronous-scroll/src/index.native";
import { LegendList as base } from "./perf-base";
import { LegendList as rewrite } from "./perf-rewrite";

const probe = NativeModules.ViewportProbe;
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const data = Array.from({ length: 100000 }, (_, i) => i);
const padding = { paddingTop: 24501.00002 };
const type = (item) => (item % 2 ? "short" : "long");
const modes = ["fling", "large", "replace", "below", "above"];

function check({ y, height, rows }, tolerance, lines) {
    let edge = y;
    let last;
    for (const [id, top, bottom] of rows.sort((a, b) => a[1] - b[1])) {
        if (last !== undefined && id !== last + 1) throw Error("order " + last + "/" + id);
        if (lines && bottom - top !== 21) throw Error("line " + id + " height " + (bottom - top));
        if (top > edge + tolerance || (last !== undefined && top < edge - tolerance))
            throw Error("edge " + edge + "/" + top + " row " + id);
        edge = bottom;
        last = id;
    }
    if (height !== 600 || edge < y + height - tolerance) throw Error("bottom " + edge + "/" + (y + height));
    return last;
}

function Case({ arm, mode, done }) {
    const List = arm === "base" ? base : rewrite;
    const large = mode === "large";
    // Move the same 21 pt editor lines across Yoga's single-precision boundary.
    const lines = mode === "below" || mode === "above";
    const inset = 2 ** 24 - 21 * data.length + (mode === "above" ? 4096 : -4096);
    const ref = React.useRef();
    const [status, setStatus] = React.useState("Mounting");
    const drag = React.useRef(false);
    const touched = React.useRef();
    const renders = React.useRef(0);
    const renderItem = React.useCallback(
        ({ index }) => {
            renders.current++;
            const height = lines ? 21 : large ? (index % 2 ? 181 : 209) : index % 2 ? 32 : 96;
            return (
                <View
                    nativeID={"bench/o" + index}
                    collapsable={false}
                    onTouchStart={lines ? () => { touched.current = index; } : undefined}
                    style={{ height, backgroundColor: "#cef" }}
                >
                    <Text>{index}</Text>
                </View>
            );
        },
        [large, lines],
    );
    React.useEffect(() => {
        async function run() {
            await wait(600);
            const initial = renders.current;
            await probe.start();
            if (mode === "fling") {
                setStatus("Swipe " + arm);
                for (let i = 0; i < 200 && !drag.current; i++) await wait(50);
                await wait(2200);
            } else if (large || lines) {
                await wait(150);
            } else {
                // Reverse twice before the first destination can settle.
                for (const offset of [16000, 3200, 9600]) {
                    void ref.current.scrollToOffset({ animated: false, offset });
                    await new Promise(requestAnimationFrame);
                }
                await wait(700);
            }
            const { samples, ticks } = await probe.stop();
            const last = samples.at(-1);
            const tolerance = large ? 2 : 0.5;
            const moves = new Set();
            let index = 0;
            let failed = 0;
            let first;
            for (const tick of ticks) {
                while (samples[index + 1]?.t < tick) index++;
                if (samples[index].t > tick) continue;
                const sample = samples[index];
                moves.add(sample.y);
                try {
                    check(sample, tolerance, lines);
                } catch (error) {
                    failed++;
                    first ??= error.message;
                }
            }
            const row = check(last, tolerance, lines);
            const detail = " initial=" + initial + " y=" + last.y + " row=" + row + " moves=" + moves.size;
            if (initial === 0 || initial > (lines ? 60 : large ? 6 : 19)) throw Error("initial renders" + detail);
            if (!moves.size) throw Error("no sampled frames");
            if (lines && (Math.abs(last.y + last.height - (inset + data.length * 21)) > 0.5 || row !== data.length - 1))
                throw Error("editor end" + detail);
            if (lines) {
                // The list begins at y=100. Its last row ends at 700. A tap at 395
                // must reach the fifteenth row from the bottom on both sides of 2^24.
                setStatus("Tap " + arm + " " + mode);
                for (let i = 0; i < 160 && touched.current == null; i++) await wait(50);
                if (touched.current !== data.length - 15) throw Error("editor hit " + touched.current + detail);
            }
            if (
                large &&
                (Math.abs(last.y - (data.length * 195 + padding.paddingTop - last.height)) >= 2 ||
                    row !== data.length - 1 ||
                    Math.abs(last.rows.at(-1)[2] - last.y - last.height) > 2)
            )
                throw Error("large end" + detail);
            if (mode === "fling" && (!drag.current || moves.size < 3 || last.y < 600)) throw Error("no fling" + detail);
            if (mode === "replace" && (moves.size < 2 || Math.abs(last.y - 9600) > 0.5))
                throw Error("final jump" + detail);
            if (failed) throw Error(failed + " frames " + first + detail);
            return detail;
        }
        run().then(
            (detail) => done("OK" + detail),
            (error) => done("FAIL " + error.message),
        );
    }, []);
    return (
        <>
            <Text accessible accessibilityLabel={status} style={{ height: 25 }}>
                {status}
            </Text>
            <View collapsable={false} nativeID="bench" style={{ height: 600, width: 320, backgroundColor: "#ff00ff" }}>
                <List
                    ref={ref}
                    data={data}
                    synchronous={mode === "replace" ? undefined : adapter}
                    contentContainerStyle={lines ? { paddingTop: inset } : large ? padding : undefined}
                    initialScrollAtEnd={large || lines}
                    maintainScrollAtEnd={large || lines}
                    estimatedItemSize={lines ? 21 : large ? 195 : 64}
                    getFixedItemSize={lines ? () => 21 : undefined}
                    getItemType={type}
                    drawDistance={250}
                    onScrollBeginDrag={() => {
                        drag.current = true;
                    }}
                    recycleItems
                    keyExtractor={String}
                    renderItem={renderItem}
                />
            </View>
        </>
    );
}

function App() {
    const [results, setResults] = React.useState([]);
    const arm = results.length < modes.length ? "base" : "rewrite";
    const mode = modes[results.length % modes.length];
    const done = (result) => setResults([...results, arm + " " + mode + " " + result]);
    return (
        <View style={{ flex: 1, paddingTop: 75, backgroundColor: "white" }}>
            {results.length < 2 * modes.length ? (
                <Case key={results.length} arm={arm} mode={mode} done={done} />
            ) : (
                <>
                    <Text>Precision complete</Text>
                    {results.map((line) => (
                        <Text key={line} accessible accessibilityLabel={line}>
                            {line}
                        </Text>
                    ))}
                </>
            )}
        </View>
    );
}
AppRegistry.registerComponent("Fixture", () => App);
