import React from "react";
import { AppRegistry, NativeModules, Text, View } from "react-native";
import { synchronousScroll as adapter } from "./node_modules/@legendapp/list-synchronous-scroll/src/index.native";
import { LegendList as base } from "./perf-base";
import { nativeUneven } from "./perf-fixture";
import { LegendList as rewrite } from "./perf-rewrite";

const Uneven = nativeUneven({ base, rewrite, adapter, rounds: 1 });
const probe = NativeModules.ViewportProbe;
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const data = Array.from({ length: 10000 }, (_, i) => i);
const headers = data.filter((i) => i % 25 === 0);
const end = data.length * 80 - 600;

function check(frame) {
    const { y, height, rows } = frame;
    if (height !== 600) throw Error("unexpected viewport " + height);
    if (y < 0 || y > end) return; // UIKit overscroll
    const header = Math.floor(y / 2000) * 25;
    const top = Math.min(y, (header + 24) * 80);
    if (!rows.some(([id, start]) => id === header && Math.abs(start - top) < 0.6))
        throw Error("header " + header + " missing or displaced at " + y);
    let edge = y;
    for (const [, start, bottom] of rows.sort((a, b) => a[1] - b[1])) {
        if (start > edge + 0.5) throw Error("uncovered " + edge + " to " + start);
        edge = Math.max(edge, bottom);
    }
    if (edge < y + height - 0.5) throw Error("uncovered " + edge + " to " + (y + height));
}

function verify({ samples, ticks }, state, target) {
    let index = -1;
    const positions = new Set();
    for (const tick of ticks) {
        while (samples[index + 1]?.t < tick) index++;
        if (index < 0) continue;
        try {
            check(samples[index]);
        } catch (error) {
            const { y, rows } = samples[index];
            throw Error(error.message + " at y=" + y + " rows=" + rows.map(([id]) => id).join(","));
        }
        positions.add(samples[index].y);
    }
    if (positions.size < 3) throw Error("no sampled motion");
    const last = samples.at(-1);
    check(last);
    if (Math.abs(state.scroll - last.y) >= 1 || state.activeStickyIndex !== Math.floor(last.y / 2000) * 25)
        throw Error("native and JS disagree at " + last.y);
    if (target !== undefined && Math.abs(last.y - target) >= 1)
        throw Error("expected " + target + " landed at " + last.y);
    if (target === undefined && state.activeStickyIndex < 4025) throw Error("did not cross header 4025");
}

const renderItem = ({ index }) => (
    <View
        nativeID={"bench/o" + index}
        collapsable={false}
        style={{ height: 80, backgroundColor: index % 25 === 0 ? "#456" : "#cef" }}
    >
        <Text>{index}</Text>
    </View>
);
const fixed = () => 80;

function App() {
    const list = React.useRef(null);
    const flags = React.useRef("");
    const [mode, setMode] = React.useState("base native");
    const List = mode.startsWith("base") ? base : rewrite;
    const [status, setStatus] = React.useState("Fixed jumps");
    React.useEffect(() => {
        let stage;
        async function run() {
            if (__DEV__ || !global.HermesInternal || !adapter.getController() || !adapter.getStickyHeader())
                throw Error("requires Release Hermes and both Fabric components");
            for (const name of ["base native", "rewrite native", "base fallback", "rewrite fallback", "gesture"]) {
                stage = name;
                setMode(name);
                await wait(650);
                if (name === "gesture") {
                    await list.current.scrollToIndex({ index: 4015, animated: false, viewPosition: 0 });
                    await wait(500);
                    flags.current = "";
                    await probe.start();
                    setStatus("Fixed complete. Ready for swipe");
                    for (let i = 0; i < 300 && !flags.current.includes("F"); i++) await wait(100);
                    await wait(350);
                    verify(await probe.stop(), list.current.getState());
                    if (flags.current !== "BEMF") throw Error("gesture callbacks " + flags.current);
                    continue;
                }
                for (const offset of [end, 0]) {
                    stage = name + " to " + offset;
                    await probe.start();
                    await list.current.scrollToOffset({ offset, animated: true });
                    await wait(350);
                    verify(await probe.stop(), list.current.getState(), offset);
                }
            }
            setMode("uneven");
        }
        run().catch((error) => {
            const checkpoint =
                stage === "gesture" && flags.current.includes("B") ? "DONE functional" : "Fixed complete.";
            setStatus(checkpoint + " FAIL " + stage + " " + String(error));
        });
    }, []);
    if (mode === "uneven") return <Uneven />;
    return (
        <View style={{ flex: 1, paddingTop: 70, backgroundColor: "white" }}>
            <Text accessible accessibilityLabel={status} style={{ height: 50 }}>
                {status}
            </Text>
            <View collapsable={false} nativeID="bench" style={{ height: 600, width: 320, backgroundColor: "#ff00ff" }}>
                <List
                    key={mode}
                    ref={list}
                    data={data}
                    synchronous={mode.endsWith("fallback") ? undefined : adapter}
                    getFixedItemSize={fixed}
                    estimatedItemSize={80}
                    drawDistance={250}
                    recycleItems
                    keyExtractor={String}
                    stickyHeaderIndices={headers}
                    renderItem={renderItem}
                    onScrollBeginDrag={() => (flags.current += "B")}
                    onScrollEndDrag={() => (flags.current += "E")}
                    onMomentumScrollBegin={() => (flags.current += "M")}
                    onMomentumScrollEnd={() => (flags.current += "F")}
                />
            </View>
        </View>
    );
}

AppRegistry.registerComponent("Fixture", () => App);
