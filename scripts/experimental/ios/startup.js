import React from "react";
import { AppRegistry, View, Text, NativeModules } from "react-native";
import { LegendList as sync } from "./perf-base";
import { LegendList as rewrite } from "./perf-rewrite";
import { synchronousScroll } from "./node_modules/@legendapp/list-synchronous-scroll/src/index.native";

const data = Array.from({ length: 1000 }, (_, i) => i);
const probe = NativeModules.ViewportProbe;
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const plan = ["sync", "rewrite", "rewrite", "sync"];
const heights = [41, 89, 223, 53, 137, 61];
function App() {
  const [step, show] = React.useState(-1);
  const [report, setReport] = React.useState("Starting chat");
  const refs = React.useRef();
  const List = plan[step] === "sync" ? sync : rewrite;
  React.useEffect(() => {
    async function run() {
      if (
        __DEV__ ||
        !global.HermesInternal ||
        !synchronousScroll.getController()
      )
        throw Error("Release adapter missing");
      const output = [];
      for (let i = 0; i < plan.length; i++) {
        await pause(400);
        const r = { arm: plan[i], start: performance.now(), renders: 0 };
        refs.current = r;
        show(i);
        let recording = false;
        for (let j = 0; j < 60 && !recording; j++) {
          try {
            await probe.start();
            recording = true;
          } catch {
            await pause(4);
          }
        }
        if (!recording) throw Error("No list");
        const first = performance.now() - r.start;
        await pause(900);
        const { samples, ticks } = await probe.stop();
        const visible = [];
        for (const t of ticks) {
          const s = samples.findLast((x) => x.t <= t);
          if (s?.rows.length) visible.push(s);
        }
        const misses = visible.filter((s) => {
          const last = s.rows.find(([id]) => id === 999);
          if (!last || Math.abs(last[2] - s.y - s.height) > 1) return true;
          let y = s.y;
          for (const [, a, b] of [...s.rows].sort((a, b) => a[1] - b[1])) {
            if (a > y + 1) return true;
            y = Math.max(y, b);
          }
          return y < s.y + s.height - 1;
        });
        const firstVisible = visible.length
          ? Math.round(first + 1000 * (visible[0].t - samples[0].t))
          : -1;
        const record = {
          arm: r.arm,
          load: r.load,
          firstVisible,
          observed: Math.round(first),
          frames: visible.length,
          misses: misses.length,
          renders: r.renders,
        };
        output.push(JSON.stringify(record));
        show(-1);
      }
      setReport(["Startup complete", ...output].join("\n"));
    }
    run().catch((e) => setReport("Startup error " + String(e)));
  }, []);
  return (
    <View style={{ paddingTop: 80, flex: 1 }}>
      {step < 0 ? (
        <Text accessible accessibilityLabel={report}>
          {report}
        </Text>
      ) : (
        <View
          nativeID="bench"
          collapsable={false}
          style={{ height: 600, width: 320, backgroundColor: "magenta" }}
        >
          <List
            data={data}
            keyExtractor={String}
            initialScrollAtEnd
            maintainScrollAtEnd
            recycleItems
            synchronous={synchronousScroll}
            estimatedItemSize={80}
            onLoad={() => {
              const r = refs.current;
              r.load ??= Math.round(performance.now() - r.start);
            }}
            renderItem={({ item }) => {
              refs.current.renders++;
              return (
                <View
                  nativeID={"bench/o" + item}
                  collapsable={false}
                  style={{
                    height: heights[item % heights.length],
                    backgroundColor: "#cef",
                  }}
                >
                  <Text>{item}</Text>
                </View>
              );
            }}
          />
        </View>
      )}
    </View>
  );
}
AppRegistry.registerComponent("Fixture", () => App);
