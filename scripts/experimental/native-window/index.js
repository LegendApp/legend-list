import React from "react";
import { AppRegistry, NativeModules, PixelRatio, Platform, Text, View, findNodeHandle } from "react-native";
import { synchronousScroll } from "./node_modules/@legendapp/list-synchronous-scroll/src/index.native";
import { LegendList as sync } from "./perf-base";
import { LegendList as rewrite } from "./perf-rewrite";
import { check } from "./score";

const android = Platform.OS === "android";
const probe = NativeModules.ViewportProbe;
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const rows = Array.from({ length: 2000 }, (_, i) => i);
const target = 601;
const cases = [
    ["sync", "quiet"], ["rewrite", "quiet"], ["rewrite", "observer"],
    ["sync", "observer"], ["sync", "fallback"], ["rewrite", "fallback"],
];

function instrument(counts) {
    const Controller = synchronousScroll.getController();
    if (!Controller || __DEV__ || !global.HermesInternal) throw Error("Release Fabric adapter required");
    function Monitor(props) {
        React.useLayoutEffect(() => {
            counts.distance = props.windowDistance ?? 0;
            counts.suppress = !!props.suppressScrollEvents;
        });
        const onWindow = React.useCallback((event) => {
            counts.windows++;
            const { currentOffset, offset, before, after, speed, viewport } = event;
            if (![currentOffset, offset, before, after, speed, viewport].every(Number.isFinite) ||
                before < 0 || after < 0 || viewport <= 0) counts.invalid++;
            props.onWindow(event);
        }, [props.onWindow]);
        return <Controller {...props} onWindow={props.onWindow && onWindow} />;
    }
    return { ...synchronousScroll, getController: () => Monitor };
}

function iosGap({ y, height, rows: visible }) {
    let edge = y;
    let gap = 0;
    for (const [, top, bottom] of visible.sort((a, b) => a[1] - b[1])) {
        gap = Math.max(gap, top - edge);
        edge = Math.max(edge, bottom);
    }
    return Math.max(gap, y + height - edge);
}

function iosCoverage({ samples, ticks }) {
    let i = -1;
    let misses = 0;
    let worst = 0;
    let frames = 0;
    for (const tick of ticks) {
        while (samples[i + 1]?.t <= tick) i++;
        if (i < 0 || samples[i].y < 0) continue;
        const gap = iosGap(samples[i]);
        if (gap > 1 / PixelRatio.get() + 0.01) misses++;
        worst = Math.max(worst, gap);
        frames++;
    }
    const last = samples.at(-1);
    const drawn = last.rows.map(([index]) => index);
    return { frames, misses, worst, y: last.y, gap: iosGap(last), first: Math.min(...drawn), last: Math.max(...drawn) };
}

const startProbe = (tag) => android ? NativeModules.ListMemory.observe(tag, true) : probe.start();
const stopProbe = async (tag) => android ? NativeModules.ListMemory.observe(tag, false) : iosCoverage(await probe.stop());

// Raw host jumps into never-rendered rows after each trial. They bypass the List's
// imperative API and add no listener, so the trial's own suppression state is what they test.
const jumps = [80000, 112000, 20000];
async function rawJumps(list, tag, counts) {
    const scale = android ? PixelRatio.get() : 1;
    const rest = async () => {
        await wait(40);
        const draw = await stopProbe(tag);
        const row = (id) => typeof id === "string" ? Number(id.slice(7)) : id;
        return { frames: draw.frames, misses: draw.misses, worst: draw.worst / scale, y: draw.y / scale, gap: draw.gap / scale, first: row(draw.first), last: row(draw.last) };
    };
    const out = [];
    // A second raw command in the same UI batch supersedes the first one before either target has rows.
    const replace = android && counts.arm === "rewrite" && counts.mode !== "fallback";
    for (const y of replace ? [...jumps, 64000] : jumps) {
        const start = { rn: counts.rn, js: counts.js, windows: counts.windows };
        counts.seen = new Set();
        global.__windowScrollEvent = (attached) => {
            counts.rn++;
            if (attached) counts.js++;
        };
        await startProbe(tag);
        if (y === 64000) {
            counts.superseded = 0;
            list.getNativeScrollRef().scrollTo({ y: 100000, animated: false });
        }
        list.getNativeScrollRef().scrollTo({ y, animated: false });
        const begun = Date.now();
        let settle;
        let snap, frames = 0, misses = 0, worst = 0;
        do {
            if (snap) await startProbe(tag);
            snap = await rest();
            frames += snap.frames;
            misses += snap.misses;
            worst = Math.max(worst, snap.worst);
            if (settle === undefined && Math.abs(snap.y - y) <= 1 && snap.gap <= 1) settle = Date.now() - begun;
        } while (Date.now() - begun < 1200);
        global.__windowScrollEvent = undefined;
        out.push({
            y, at: Math.round(snap.y), gap: Math.round(snap.gap), frames, misses, worst, settle, first: snap.first, last: snap.last,
            mounted: counts.seen.size, rn: counts.rn - start.rn, js: counts.js - start.js,
            windows: counts.windows - start.windows, suppress: counts.suppress, superseded: counts.superseded,
        });
        counts.seen = undefined;
    }
    return out;
}

function measure(node) {
    return new Promise((resolve, reject) => {
        if (!node) return reject(Error("Missing native target"));
        const timer = setTimeout(() => reject(Error("No measurement")), 1500);
        node.measureInWindow((_, y, width, height) => {
            clearTimeout(timer);
            resolve({ y, height });
        });
    });
}

function Trial({ arm, mode, finish }) {
    const List = arm === "sync" ? sync : rewrite;
    const host = React.useRef(null);
    const list = React.useRef(null);
    const row = React.useRef(null);
    const previous = React.useRef(null);
    const dragged = React.useRef(false);
    const [counts] = React.useState(() => ({
        arm, mode, windows: 0, invalid: 0, rn: 0, js: 0, callbacks: 0, distance: 0, suppress: false, renders: 0,
    }));
    const [adapter] = React.useState(() => mode === "fallback" ? undefined : instrument(counts));
    const [grown, grow] = React.useState(false);
    const [status, show] = React.useState("Mount");
    const observed = React.useCallback((event) => {
        counts.callbacks++;
        counts.last = event.nativeEvent.contentOffset.y;
        if (counts.superseded !== undefined && Math.abs(counts.last - 100000) <= 1) counts.superseded++;
    }, [counts]);
    const drag = React.useCallback(() => { dragged.current = true; }, []);
    const renderItem = React.useCallback(({ index }) => {
        counts.renders++;
        counts.seen?.add(index);
        const height = (index % 2 ? 76 : 52) + (grown && index === target - 1 ? 32 : 0);
        return (
            <View collapsable={false} nativeID={"bench/o" + index} ref={index === target ? row : index === target - 1 ? previous : undefined}
                style={{ height, backgroundColor: "#cef" }}>
                <Text>{index}</Text>
            </View>
        );
    }, [grown, counts]);
    React.useEffect(() => {
        async function run() {
            await wait(600);
            const tag = findNodeHandle(list.current.getNativeScrollRef());
            await startProbe(tag);
            global.__windowScrollEvent = (attached) => {
                counts.rn++;
                if (attached) counts.js++;
            };
            if (android) probe.fling(tag, arm + " " + mode);
            else {
                show("Swipe " + arm + " " + mode);
                for (let i = 0; i < 600 && !dragged.current; i++) await wait(50);
            }
            await wait(2800);
            global.__windowScrollEvent = undefined;
            const draw = await stopProbe(tag);
            const scale = android ? PixelRatio.get() : 1;
            const result = {
                ...counts, frames: draw.frames, misses: draw.misses, worst: draw.worst / scale,
                last: counts.last == null ? undefined : Math.round(counts.last),
                travel: Math.round(draw.y / scale),
            };
            // A jump can uncover the whole viewport for one frame and still land exactly.
            await startProbe(tag);
            show("Measuring");
            await Promise.race([
                list.current.scrollToIndex({ index: target, viewPosition: 0, animated: false }),
                wait(3000).then(() => { throw Error("Jump timeout"); }),
            ]);
            await wait(500);
            const landing = await stopProbe(tag);
            result.landingFrames = landing.frames;
            result.landingMisses = landing.misses;
            result.landingWorst = landing.worst / scale;
            const position = async () => (await measure(row.current)).y - (await measure(host.current)).y;
            result.jump = await position();
            const before = await measure(previous.current);
            grow(true);
            await wait(700);
            result.after = await position();
            result.growth = (await measure(previous.current)).height - before.height;
            result.restored = counts.suppress;
            try {
                result.android = android;
                result.jumps = await rawJumps(list.current, tag, counts);
            } catch (error) {
                result.jumpError = String(error);
            }
            return result;
        }
        run().then(finish, (error) => finish({ arm, mode, error: String(error) }));
        return () => { global.__windowScrollEvent = undefined; };
    }, []);
    return (
        <>
            <Text accessibilityLabel={status} accessible>{status}</Text>
            <View ref={host} nativeID="bench" collapsable={false} style={{ height: 600, width: 320, backgroundColor: "magenta" }}>
                <List ref={list} data={rows} renderItem={renderItem} extraData={grown}
                    estimatedItemSize={64} drawDistance={250} keyExtractor={String} recycleItems
                    maintainVisibleContentPosition synchronous={adapter}
                    onScrollBeginDrag={drag} onScroll={mode === "observer" ? observed : undefined} />
            </View>
        </>
    );
}

function App() {
    const [results, update] = React.useState([]);
    const current = cases[results.length];
    const finish = (result) => {
        const entry = { ...result, failures: check(result) };
        console.log("WindowCheck " + JSON.stringify(entry));
        update((existing) => [...existing, entry]);
    };
    return (
        <View style={{ flex: 1, paddingTop: 74, backgroundColor: "white" }}>
            {current ? <Trial key={results.length} arm={current[0]} mode={current[1]} finish={finish} /> : (
                <>
                    <Text>Windows complete failures={results.filter((r) => r.failures.length).length}</Text>
                    {results.map((r) => {
                        const label = "WindowCheck " + JSON.stringify(r);
                        return <Text key={r.arm + r.mode} accessible accessibilityLabel={label} style={{ fontSize: 9 }}>{label}</Text>;
                    })}
                </>
            )}
        </View>
    );
}
AppRegistry.registerComponent(android ? "main" : "Fixture", () => App);
