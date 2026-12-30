import BootSplash from "react-native-bootsplash";
import React, { useState, useMemo, useRef, useEffect } from "react";
import {
  AppRegistry,
  I18nManager,
  AccessibilityInfo,
  View,
  Text,
  Pressable,
  RefreshControl,
  ScrollView,
  TextInput,
  Keyboard,
} from "react-native";
import { KeyboardProvider } from "react-native-keyboard-controller";
import { LinearTransition, useSharedValue } from "react-native-reanimated";
import * as sync from "./control";
import { AnimatedLegendList } from "@legendapp/list/reanimated";
import { KeyboardAwareLegendList } from "@legendapp/list/keyboard";
const exp = { AnimatedLegendList, KeyboardAwareLegendList };
const delay = (ms) => new Promise((r) => setTimeout(r, ms));
const frame = () => new Promise((r) => requestAnimationFrame(r));
const measure = (v) =>
  new Promise((r) => {
    if (!v) return r(null);
    v.measureInWindow((x, y, w, h) =>
      r([x, y, w, h].map((n) => Math.round(n * 10) / 10))
    );
    setTimeout(() => r(null), 140);
  });
const size = () => 50,
  key = (i) => String(i),
  base = Array.from({ length: 200 }, (_, i) => i),
  headers = base.filter((i) => i % 10 === 0);
const transition = LinearTransition.duration(380);
const modes = ["animated", "sticky", "rtl", "keyboard"];
function Test({ arm, mode, finish }) {
  const [rows, set] = useState(base),
    list = useRef(null),
    host = useRef(null),
    input = useRef(null);
  const state = useRef({ refs: new Map(), heads: [], last: 0 }).current;
  const composer = useSharedValue(0),
    offset = useSharedValue(0),
    shared = useMemo(() => ({ scrollOffset: offset }), [offset]);
  // measureInWindow returns the final layout even during a transition.
  const active = useSharedValue(0);
  const longMoves = useSharedValue(0);
  const tracked = useMemo(() => {
    const build = transition.build();
    return (values) => {
      "worklet";
      const animation = build(values);
      const distance = Math.abs(values.currentOriginY - values.targetOriginY);
      if (distance > 51) longMoves.value++;
      if (Math.abs(distance - 50) < 1) {
        active.value++;
        animation.callback = () => {
          active.value--;
        };
      }
      return animation;
    };
  }, [active, longMoves]);
  const horizontal = mode === "rtl",
    sticky = mode === "sticky",
    keyboard = mode === "keyboard";
  const List = (arm === "sync" ? sync : exp)[
    keyboard ? "KeyboardAwareLegendList" : "AnimatedLegendList"
  ];
  const renderItem = useMemo(
    () =>
      ({ item }) =>
        (
          <View
            collapsable={false}
            ref={(v) => {
              if (v) state.refs.set(item, v);
              else state.refs.delete(item);
            }}
            style={{
              height: 50,
              width: horizontal ? 50 : "100%",
              justifyContent: "center",
              backgroundColor:
                sticky && item % 10 === 0
                  ? "#fac735"
                  : item % 2
                  ? "#dedddd"
                  : "#e4edff",
            }}
          >
            <Text style={{ fontSize: 19, color: "#112233" }}>{item}</Text>
          </View>
        ),
    []
  );
  useEffect(() => {
    let cancelled = false;
    (async () => {
      const result = { arm, mode, rtl: I18nManager.isRTL },
        l = () => list.current,
        pos = async (id) => {
          const [h, b] = await Promise.all([
            measure(host.current),
            measure(state.refs.get(id)),
          ]);
          if (!(h && b)) return null;
          return (
            Math.round(
              (horizontal ? h[0] + h[2] - b[0] - b[2] : b[1] - h[1]) * 10
            ) / 10
          );
        };
      const sample = async (id) => {
        const s = l().getState();
        return [
          Math.round(s.scroll),
          s.start,
          s.activeStickyIndex,
          Math.round(offset.value),
          await pos(id),
        ];
      };
      const jump = async (index) => {
        l().scrollToIndex({ index, animated: false });
        await delay(890);
      };
      await delay(arm === "sync" && mode === "animated" ? 5400 : 950);
      if (keyboard) {
        let height = 0;
        const hidden = Keyboard.addListener(
          "keyboardDidHide",
          () => (result.hidden = true)
        );
        const listener = Keyboard.addListener(
          "keyboardDidShow",
          (e) => (height = e.endCoordinates.height)
        );
        l().scrollToEnd({ animated: false });
        await delay(500);
        result.closed = await sample(199);
        input.current.focus();
        await delay(1350);
        result.open = await sample(199);
        result.height = height;
        result.focus = input.current.isFocused();
        Keyboard.dismiss();
        await delay(1160);
        result.returned = await sample(199);
        listener.remove();
        hidden.remove();
        composer.value = 112;
        await delay(870);
        result.raised = await sample(199);
        composer.value = 0;
        await delay(870);
        result.cleared = await sample(199);
      } else {
        result.initial = await sample(0);
        await jump(33);
        result.jump = await sample(33);
        result.neighbor = await pos(34);
        if (sticky) {
          result.pin = await pos(30);
          l().scrollToOffset({ offset: 1980, animated: false });
          await delay(500);
          result.push = await pos(30);
          result.next = await pos(40);
          await jump(42);
          result.newpin = await pos(40);
          result.events = state.heads;
        }
        if (mode === "animated") {
          const moved = base.slice();
          moved[35] = 36;
          moved[36] = 35;
          set(moved);
          const samples = [];
          const t = Date.now();
          while (Date.now() - t < 520) {
            await frame();
            samples.push(await pos(35));
          }
          result.swap = [
            samples[0],
            samples.filter((y) => y > 100 && y < 150).length,
            samples.at(-1),
          ];
          // Pair each placement with the native scroll offset (Reanimated scroll handler),
          // so score.py can tell a late scroll from a misplaced row.
          result.landing = [];
          const start = Date.now();
          l().scrollToIndex({ index: 165, animated: false });
          while (Date.now() - start < 470) {
            await frame();
            const top = await pos(165);
            result.landing.push([Date.now() - start, Math.round(offset.value), top]);
          }
          result.far = await sample(165);
          set([-2, -1, ...moved]);
          await delay(750);
          result.prepend = await sample(165);
        }
        await jump(3);
        result.back = await sample(3);
        if (mode === "animated") {
          // The two prepended rows put key 3 at y=100. Recycle the window
          // while 3 and 4 are swapping, before their 380 ms transition ends.
          const edited = [-2, -1, ...base];
          [edited[5], edited[6]] = [edited[6], edited[5]];
          const start = Date.now();
          const initial = active.value;
          set(edited);
          do {
            await frame();
          } while (active.value <= initial && Date.now() - start < 240);
          const prior = new Set(state.refs.values());
          const before = longMoves.value;
          const overlap = {
            active: active.value - initial,
            elapsed: Date.now() - start,
            samples: 0,
            missing: 0,
            error: 0,
          };
          l().scrollToIndex({ index: 123, animated: false });
          const visible = edited.slice(123, 131);
          do {
            await frame();
            if (Math.abs(offset.value - 6150) > 1) continue;
            const positions = await Promise.all(visible.map(pos));
            overlap.samples++;
            positions.forEach((y, i) => {
              if (y == null) overlap.missing++;
              else overlap.error = Math.max(overlap.error, Math.abs(y - i * 50));
            });
          } while (Date.now() - start < 620);
          overlap.longMoves = longMoves.value - before;
          overlap.reused = visible.filter((id) => prior.has(state.refs.get(id))).length;
          overlap.settled = await sample(visible[0]);
          result.overlap = overlap;
        }
      }
      if (!cancelled) finish(result);
    })().catch((e) => finish({ arm, mode, error: String(e) }));
    return () => {
      cancelled = true;
    };
  }, []);
  return (
    <View style={{ flex: 1 }}>
      <View
        ref={host}
        collapsable={false}
        style={{
          height: keyboard ? 550 : horizontal ? 60 : 360,
          width: 330,
          backgroundColor: "magenta",
        }}
      >
        <List
          ref={list}
          data={rows}
          keyExtractor={key}
          renderItem={renderItem}
          recycleItems
          getFixedItemSize={size}
          estimatedItemSize={50}
          drawDistance={190}
          horizontal={horizontal}
          rtl={I18nManager.isRTL ? undefined : horizontal}
          maintainVisibleContentPosition
          {...(keyboard
            ? {
                contentInsetEndAdjustment: composer,
                maintainScrollAtEnd: true,
                alignItemsAtEnd: true,
              }
            : { sharedValues: shared, itemLayoutAnimation: mode === "animated" ? tracked : transition })}
          {...(sticky
            ? {
                stickyHeaderIndices: headers,
                onStickyHeaderChange: ({ index }) => state.heads.push(index),
              }
            : {})}
          style={{ flex: 1 }}
        />
      </View>
      {keyboard && (
        <TextInput
          ref={input}
          style={{ backgroundColor: "#def", height: 42 }}
          placeholder="Keyboard test"
        />
      )}
    </View>
  );
}
function Entry({ item }) {
  return (
    <View accessible accessibilityLabel={"Entry " + item} style={{ height: 50 }}>
      <Text>Entry {item}</Text>
    </View>
  );
}
function Manual({ arm }) {
  const List = (arm === "sync" ? sync : exp).AnimatedLegendList;
  const [count, setCount] = useState(0),
    [pending, setPending] = useState(false);
  const list = useRef(null);
  const refresh = () => {
    setCount((n) => n + 1);
    setPending(true);
    setTimeout(() => setPending(false), 650);
  };
  return (
    <View style={{ flex: 1 }}>
      <Text
        accessible
        accessibilityLabel={
          arm + " refresh " + count + (pending ? " pending" : " settled")
        }
      >
        {arm} refresh {count}
      </Text>
      <Pressable
        onPress={() =>
          arm === "plain"
            ? list.current.scrollTo({ y: 120 * 50, animated: false })
            : list.current.scrollToIndex({ index: 120, animated: false })
        }
        accessibilityRole="button"
        accessibilityLabel="Show row 120"
        style={{ height: 50 }}
      >
        <Text>Show row 120</Text>
      </Pressable>
      <View style={{ height: 400 }}>
        {arm === "plain" ? (
          <ScrollView
            ref={list}
            refreshControl={<RefreshControl refreshing={pending} onRefresh={refresh} />}
          >
            {base.map((item) => <Entry key={item} item={item} />)}
          </ScrollView>
        ) : (
          <List
            ref={list}
            data={base}
            keyExtractor={key}
            recycleItems
            estimatedItemSize={50}
            getFixedItemSize={size}
            style={{ flex: 1 }}
            refreshing={pending}
            onRefresh={refresh}
            renderItem={Entry}
          />
        )}
      </View>
    </View>
  );
}
function Action({ label, action }) {
  return (
    <Pressable
      onPress={action}
      accessibilityRole="button"
      accessibilityLabel={label}
      style={{ height: 48 }}
    >
      <Text>{label}</Text>
    </Pressable>
  );
}
function App() {
  useEffect(() => {
    BootSplash.hide({ fade: false });
  }, []);
  const [out, set] = useState([]),
    [arm, select] = useState(null),
    [screenReader, sr] = useState(null);
  useEffect(() => {
    AccessibilityInfo.isScreenReaderEnabled().then(sr);
  }, []);
  const n = out.length;
  return (
    <KeyboardProvider>
      <View
        style={{
          backgroundColor: "white",
          flex: 1,
          paddingTop: 57,
          paddingLeft: 12,
        }}
      >
        <Text style={{ fontSize: 16, color: "#111" }}>
          {n === 8 ? "DONE" : "Running " + n}
        </Text>
        {n < 8 ? (
          <Test
            key={n}
            arm={n % 2 ? "exp" : "sync"}
            mode={modes[n >> 1]}
            finish={(v) => set((old) => [...old, v])}
          />
        ) : (
          <>
            <Text>
              {"ScreenReader " +
                String(screenReader) +
                " RTL " +
                String(I18nManager.isRTL)}
            </Text>
            <View style={{ flexDirection: "row", justifyContent: "space-around" }}>
              <Action label="Test plain" action={() => select("plain")} />
              <Action label="Test sync" action={() => select("sync")} />
            </View>
            <Action label="Test rewrite" action={() => select("exp")} />
            {arm ? (
              <Manual key={arm} arm={arm} />
            ) : (
              out.map((o, i) => (
                <Text
                  style={{ fontSize: 8, color: "#111" }}
                  key={i}
                  accessible
                  accessibilityLabel={JSON.stringify(o)}
                >
                  {JSON.stringify(o)}
                </Text>
              ))
            )}
          </>
        )}
      </View>
    </KeyboardProvider>
  );
}
AppRegistry.registerComponent("main", () => App);
