import * as React from "react";
import { Platform, View } from "react-native";

import { createDataSource } from "@/data-source";
import { LegendList, type LegendListRef } from "@/experimental/react-native";
import { afterEach, expect, test } from "bun:test";
import { act } from "../helpers/testingLibrary";
import TestRenderer, { type ReactTestRenderer } from "../helpers/testRenderer";

const system = Platform.OS;
const environment = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean };
const actEnvironment = environment.IS_REACT_ACT_ENVIRONMENT;
let tree: ReactTestRenderer | undefined;

afterEach(() => {
    environment.IS_REACT_ACT_ENVIRONMENT = actEnvironment;
    act(() => tree?.unmount());
    tree = undefined;
    Object.assign(Platform, { OS: system });
});

// React Native can mount the visible rows between tasks. act() would drain both tasks at once.
async function until(done: () => boolean) {
    for (let i = 0; i < 100 && !done(); i++) await new Promise((resolve) => setImmediate(resolve));
    expect(done()).toBe(true);
}

const fixed = () => 50;
function open(
    widenInLoad: boolean,
    initialCount = 100,
    adapter = false,
    changed?: {
        alignItemsAtEnd?: boolean;
        stickyHeaderIndices?: number[];
        getFixedItemSize?: (item: number) => number;
        numColumns?: number;
    },
) {
    const Controller = () => null;
    const synchronous = adapter ? { getController: () => Controller } : undefined;
    const rendered = new Set<number>();
    // The rows rendered by the end of the task that loaded the list or committed new props.
    const tasks: number[][] = [];
    const endOfTask = () => queueMicrotask(() => tasks.push([...rendered]));
    let update!: (next: { wide?: boolean; count?: number }) => void;
    let host: any;
    function App() {
        const [state, set] = React.useState({ count: initialCount, wide: false });
        update = (next) => set((last) => ({ ...last, ...next }));
        React.useLayoutEffect(() => {
            if (!widenInLoad && host) endOfTask();
        }, [state]);
        return (
            <LegendList
                data={React.useMemo(() => Array.from({ length: state.count }, (_, index) => index), [state.count])}
                drawDistance={state.wide ? 300 : 50}
                getFixedItemSize={fixed}
                keyExtractor={String}
                onLoad={() => {
                    if (!widenInLoad) return;
                    endOfTask();
                    update({ count: 100, wide: true });
                }}
                recycleItems
                renderItem={({ item }) => {
                    rendered.add(item);
                    return <View style={{ height: 50 }} />;
                }}
                renderScrollComponent={(props) => {
                    host = props;
                    expect(props).not.toHaveProperty("drawDistance");
                    return <View>{props.children}</View>;
                }}
                synchronous={synchronous}
                {...(state.wide && changed)}
            />
        );
    }
    act(() => {
        tree = TestRenderer.create(<App />);
    });
    tasks.length = 0;
    const layout = () => host.onLayout({ nativeEvent: { layout: { height: 400, width: 300, x: 0, y: 0 } } });
    return { layout, rendered, tasks, update: (next: Parameters<typeof update>[0]) => update(next) };
}

test.each(["ios", "android"] as const)("mounts the first rows on %s before a buffer raised in onLoad", async (os) => {
    Object.assign(Platform, { OS: os });
    const { layout, rendered, tasks } = open(true);
    environment.IS_REACT_ACT_ENVIRONMENT = false;
    layout();
    await until(() => rendered.has(13));
    expect(tasks).toHaveLength(1);
    expect(tasks[0]).toContain(7);
    expect(tasks[0]).not.toContain(12);
});

test("after opening, apply a new draw distance together with a data change", async () => {
    Object.assign(Platform, { OS: "ios" });
    const { layout, rendered, tasks, update } = open(false);
    act(layout);
    await act(async () => update({ count: 5 }));
    rendered.clear();
    tasks.length = 0;
    environment.IS_REACT_ACT_ENVIRONMENT = false;
    update({ count: 100, wide: true });
    await until(() => rendered.has(13));
    expect(tasks[0]).toContain(7);
    expect(tasks[0]).toContain(12);
});

test("onLoad can fill the viewport and grow the buffer in one commit when data changes", async () => {
    Object.assign(Platform, { OS: "ios" });
    const { layout, rendered, tasks } = open(true, 3);
    environment.IS_REACT_ACT_ENVIRONMENT = false;
    layout();
    await until(() => rendered.has(13));
    expect(tasks).toHaveLength(1);
    expect(tasks[0]).toContain(7);
    expect(tasks[0]).toContain(12);
});

test("a native window can accept the wider buffer in the same commit", async () => {
    Object.assign(Platform, { OS: "ios" });
    const { layout, rendered, tasks } = open(true, 100, true);
    environment.IS_REACT_ACT_ENVIRONMENT = false;
    layout();
    await until(() => rendered.has(13));
    expect(tasks).toHaveLength(1);
    expect(tasks[0]).toContain(12);
});

// Both props also move or restyle visible rows, so those rows cannot wait for the next task.
test.each([
    { alignItemsAtEnd: true },
    { stickyHeaderIndices: [50] },
    // Resizing the first two rows or changing columns can preserve the total height.
    { getFixedItemSize: (item: number) => (item === 0 ? 25 : item === 1 ? 75 : 50) },
    { getFixedItemSize: () => 100, numColumns: 2 },
])("places visible rows in the commit that also changes %o", async (changed) => {
    Object.assign(Platform, { OS: "ios" });
    const { layout, rendered, tasks } = open(true, 100, false, changed);
    environment.IS_REACT_ACT_ENVIRONMENT = false;
    layout();
    await until(() => rendered.has(13));
    expect(tasks[0]).toContain(7);
    expect(tasks[0]).toContain(12);
});

test.each([
    ["ios", "an array"],
    ["android", "an array"],
    ["android", "a data source"],
])("on %s, rows from %s that arrive after an empty opening paint before the full buffer", async (os, kind) => {
    Object.assign(Platform, { OS: os });
    const rows = Array.from({ length: 100 }, (_, index) => index);
    let stored: number[] = [];
    const source = createDataSource<number>({
        getItem: (index) => stored[index],
        getKey: String,
        getLength: () => stored.length,
    });
    const rendered = new Set<number>();
    let host: any;
    const list = (data: number[]) => (
        <LegendList
            {...(kind === "an array" ? { data, keyExtractor: String } : { dataSource: source })}
            estimatedItemSize={50}
            recycleItems
            renderItem={({ index }: { index: number }) => {
                rendered.add(index);
                return <View />;
            }}
            renderScrollComponent={(props) => {
                host = props;
                return <View>{props.children}</View>;
            }}
        />
    );
    act(() => {
        tree = TestRenderer.create(list([]));
    });
    act(() => host.onLayout({ nativeEvent: { layout: { height: 400, width: 300, x: 0, y: 0 } } }));
    const pause = (ms: number) => act(() => new Promise<void>((resolve) => setTimeout(resolve, ms)));
    await pause(200);
    act(() => {
        stored = rows;
        if (kind === "an array") tree!.update(list(rows));
        else source.insert(0, rows.length);
    });
    expect(rendered.has(7)).toBe(true);
    expect(rendered.has(12)).toBe(false);
    // The rest of the buffer still follows without a scroll.
    await pause(200);
    expect(rendered.has(15)).toBe(true);
});

test("a buffer raised while opening at the end still follows the end", () => {
    Object.assign(Platform, { OS: "ios" });
    const data = Array.from({ length: 30 }, (_, index) => index);
    const ref = React.createRef<LegendListRef>();
    const follow = { animated: false, on: { dataChange: true } };
    let host: any;
    const list = (drawDistance: number) => (
        <LegendList
            data={data}
            drawDistance={drawDistance}
            initialScrollAtEnd
            keyExtractor={String}
            maintainScrollAtEnd={follow}
            ref={ref}
            renderItem={() => <View />}
            renderScrollComponent={(props) => {
                host = props;
                return <View>{props.children}</View>;
            }}
        />
    );
    act(() => {
        tree = TestRenderer.create(list(50));
    });
    act(() => host.onLayout({ nativeEvent: { layout: { height: 400, width: 300, x: 0, y: 0 } } }));
    const state = () => ref.current!.getState();
    // This list follows new data but not measurements, so growing rows leave it short of the end.
    act(() => ref.current!.setItemSize("29", { height: 300, width: 300 }));
    expect(state().isAtEnd).toBe(false);
    act(() => tree!.update(list(300)));
    expect(state().isAtEnd).toBe(true);
});
