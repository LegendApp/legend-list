import React from "react";
import { AppRegistry, NativeModules, Text, View } from "react-native";
import { count, end, verify } from "./coverage";
import jumpRounds from "./jumpRounds";
import { synchronousScroll as adapter } from "./node_modules/@legendapp/list-synchronous-scroll/src/index.native";
import { LegendList as base } from "./perf-base";
import { nativeUneven } from "./perf-fixture";
import { LegendList as rewrite } from "./perf-rewrite";

const Uneven = nativeUneven({ base, rewrite, adapter, rounds: 1 });
const probe = NativeModules.ViewportProbe;
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const data = Array.from({ length: count }, (_, i) => i);
const headers = data.filter((i) => i % 25 === 0);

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

// Repeat the same long jump with and without a JS stall during the fast segment.
async function traceJumps(list, setMode, setStatus, trace) {
    const results = [];
    for (let round = 0; round < jumpRounds; round++) {
        const modes = ["base native", "rewrite native", "base fallback", "rewrite fallback"];
        for (const mode of round % 2 ? modes.reverse() : modes) {
            setMode(mode + " " + round);
            await wait(650);
            for (const delay of [0, 34]) {
                for (const offset of [end, 0]) {
                    const record = { round, mode, offset, delay, events: [] };
                    await probe.start();
                    trace.current = record;
                    await list.current.scrollToOffset({ offset, animated: true });
                    await wait(350);
                    trace.current = null;
                    const data = await probe.stop();
                    try {
                        verify(data, list.current.getState(), offset);
                        if (delay && !record.paused) throw Error("missed load trigger");
                    } catch (error) {
                        record.failure = String(error);
                    }
                    results.push({ ...record, ...data });
                }
            }
        }
    }
    await probe.save(JSON.stringify(results));
    const failures = results.filter((r) => r.failure);
    setStatus("Trace complete. jumps=" + results.length + " failures=" + failures.length);
}

function App() {
    const trace = React.useRef(null);
    const onScroll = React.useCallback((event) => {
        const record = trace.current;
        if (!record) return;
        const y = event.nativeEvent.contentOffset.y;
        record.events.push(y);
        const remaining = Math.abs(y - record.offset);
        if (record.delay && !record.paused && remaining > 900 && remaining < 1600) {
            record.paused = y;
            const until = performance.now() + record.delay;
            while (performance.now() < until) { /* Simulate a busy JS thread. */ }
        }
    }, []);
    const list = React.useRef(null);
    const flags = React.useRef("");
    const failures = React.useRef([]);
    const [mode, setMode] = React.useState("base native");
    const List = mode.startsWith("base") ? base : rewrite;
    const [status, setStatus] = React.useState("Fixed jumps");
    React.useEffect(() => {
        let stage;
        function score(samples, offset) {
            try {
                verify(samples, list.current.getState(), offset);
            } catch (error) {
                failures.current.push(stage + " " + String(error));
            }
        }
        async function run() {
            if (__DEV__ || !global.HermesInternal || !adapter.getController() || !adapter.getStickyHeader())
                throw Error("requires Release Hermes and both Fabric components");
            if (jumpRounds) return traceJumps(list, setMode, setStatus, trace);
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
                    score(await probe.stop());
                    if (flags.current !== "BEMF") failures.current.push("gesture callbacks " + flags.current);
                    continue;
                }
                for (const offset of [end, 0]) {
                    stage = name + " to " + offset;
                    await probe.start();
                    await list.current.scrollToOffset({ offset, animated: true });
                    await wait(350);
                    score(await probe.stop(), offset);
                }
            }
            setMode("uneven");
        }
        run().catch((error) => {
            const checkpoint =
                jumpRounds ? "Trace complete." : stage === "gesture" && flags.current.includes("B") ? "DONE functional" : "Fixed complete.";
            setStatus(checkpoint + " FAIL " + stage + " " + String(error));
        });
    }, []);
    if (mode === "uneven") return <Uneven priorFailures={failures.current} />;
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
                    synchronous={mode.includes("fallback") ? undefined : adapter}
                    onScroll={jumpRounds ? onScroll : undefined}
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
