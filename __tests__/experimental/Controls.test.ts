import { createDataSource } from "@/data-source";
import { Controls } from "@/experimental/Controls";
import { acknowledge, expectOffset, nativeMotion } from "@/experimental/nativeMotion";
import type { ListProps } from "@/experimental/useViewport";
import { Viewport } from "@/experimental/Viewport";
import { expect, spyOn, test } from "bun:test";
import { sourceFor } from "../helpers/sourceFor";
import { useWebHost } from "../helpers/useWebHost";

function setup(props: Record<string, unknown>) {
    const view = new Viewport<number>();
    const controls = new Controls(view, () => controls.commit());
    const apply = (next: Record<string, unknown>) => {
        controls.props = next as unknown as ListProps<number>;
        view.update({ height: 200, inputs: next });
        controls.commit();
    };
    apply({ drawDistance: 150, estimatedItemSize: 50, renderItem: () => null, ...props });
    const scroll = (y: number) => {
        controls.scroll(y - view.scroll);
        view.update({ observed: y });
        controls.commit();
    };
    return { apply, controls, scroll, view };
}

test("measurement batches publish only a changed layout from the current frame", () => {
    const view = new Viewport<number>();
    const published: number[] = [];
    const controls = new Controls(view, (frame) => published.push(frame.total));
    const first = view.update({ height: 100, inputs: { data: [0, 1, 2], estimatedItemSize: 50 } });
    const row = first.rows[0]!;
    controls.measureRows(first, []);
    controls.measureRows(first, [[row, 60]]);
    controls.measureRows(first, [[row, 90]]);
    controls.measureRows(view.frame, [[row, 60]]);
    expect(published).toEqual([160]);
    expect(view.geometry.known(0)).toBe(60);
});

test("adaptive rendering uses the weighted speed instead of a single fast frame", () => {
    let now = 1000;
    const clock = spyOn(performance, "now").mockImplementation(() => now);
    const { controls, scroll } = setup({
        data: Array.from({ length: 100 }, (_, i) => i),
        experimental_adaptiveRender: { enterVelocity: 3 },
        getFixedItemSize: () => 50,
    });
    try {
        now += 16;
        scroll(16);
        now += 16;
        scroll(32);
        now += 32;
        scroll(160);
        expect(controls.mode).toBe("normal");
        now += 16;
        scroll(224);
        expect(controls.mode).toBe("light");
    } finally {
        controls.events.dispose();
        clock.mockRestore();
    }
});

test("a web jump over one viewport forces light mode even below the speed threshold", () => {
    useWebHost();
    const { controls, scroll } = setup({
        data: Array.from({ length: 100 }, (_, i) => i),
        experimental_adaptiveRender: { enterVelocity: Infinity },
        getFixedItemSize: () => 50,
    });
    try {
        scroll(200);
        expect(controls.mode).toBe("normal");
        scroll(401);
        expect(controls.mode).toBe("light");
    } finally {
        controls.events.dispose();
    }
});

test.each(["macos", true, false])("only macOS adapter jumps clear the fling history (adapter %p)", (synchronous) => {
    const { controls, scroll } = setup({
        data: Array.from({ length: 100 }, (_, i) => i),
        native: true,
        synchronous,
    });
    let now = 1000;
    const timer = spyOn(performance, "now").mockImplementation(() => now);
    const velocity = () => controls.ref.getState().scrollVelocity;
    try {
        scroll(20);
        now += 16;
        scroll(420);
        expect(velocity()).toBe(25);
        now += 16;
        scroll(821);
        if (synchronous === "macos") expect(velocity()).toBe(0);
        else expect(velocity()).toBeGreaterThan(25);
        now += 16;
        scroll(837);
        if (synchronous === "macos") expect(velocity()).toBe(0);
        else expect(velocity()).toBeGreaterThan(1);
        now += 16;
        scroll(805);
        expect(velocity()).toBe(-2);
    } finally {
        timer.mockRestore();
    }
});

test.each([false, true])("instant jumps clear velocity without steering the buffer (native %p)", async (native) => {
    const data = Array.from({ length: 100 }, (_, i) => i);
    const { controls, scroll, view } = setup({ data, drawDistance: 100, getFixedItemSize: () => 50, native });
    view.drawLimit = Infinity;
    const state = controls.ref.getState;
    let now = 1000;
    const timer = spyOn(performance, "now").mockImplementation(() => now);
    try {
        scroll(1500);
        expect(state().scrollVelocity).toBe(0);
        now += 16;
        scroll(1200);
        expect(state().scrollVelocity).toBeLessThan(0);
        await controls.ref.scrollToOffset({ animated: false, offset: 2500 });
        expect(state()).toMatchObject({ scroll: 2500, scrollVelocity: 0, startBuffered: 47 });
        now += 16;
        scroll(2600);
        expect(state().scrollVelocity).toBe(0);
        now += 16;
        scroll(2632);
        expect(state().scrollVelocity).toBe(2);
        await controls.ref.scrollToIndex({ animated: false, index: 20 });
        expect(state()).toMatchObject({ scroll: 1000, scrollVelocity: 0, startBuffered: 19 });
        await controls.ref.scrollToEnd({ animated: false });
        expect(state().scrollVelocity).toBe(0);
    } finally {
        timer.mockRestore();
    }
});

test("an instant web end jump releases on the final measurement before another row arrives", async () => {
    const data = Array.from({ length: 100 }, (_, i) => i);
    const { apply, controls, view } = setup({ data, native: false });
    const done = controls.ref.scrollToEnd({ animated: false });
    expect(controls.moving).toBe(true);
    controls.publish(view.update({ frame: view.frame, measurements: view.frame.rows.map((row) => [row, 60]) }));
    expect(view.scroll).toBe(view.frame.total - view.height);
    expect(controls.moving).toBe(false);
    await done;
    const landed = view.scroll;
    apply({ ...view.inputs, data: [...data, 100] });
    expect(view.scroll).toBe(landed);
    expect(view.frame.total - view.height).toBeGreaterThan(landed);
});

function measureRows(controls: Controls<number>, view: Viewport<number>, size: (index: number) => number) {
    for (let pass = 0; pass < 10; pass++) {
        const rows = view.frame.rows.filter((row) => !row.fixed && view.geometry.known(row.index) === undefined);
        if (!rows.length) return;
        controls.publish(view.update({ frame: view.frame, measurements: rows.map((row) => [row, size(row.index)]) }));
    }
    throw new Error("Rows did not settle in ten measurement passes");
}
const screenTop = (view: Viewport<number>, index: number) => view.positionAtIndex(index) + view.leading - view.scroll;
const centered = (view: Viewport<number>, index: number, size: number) =>
    screenTop(view, index) - (view.height - size) / 2;

test.each([false, true])(
    "a replacing instant jump lands on its own row after late measurements (native %p)",
    async (native) => {
        const data = Array.from({ length: 400 }, (_, i) => i);
        const { controls, view } = setup({ data, keyExtractor: String, native });
        const first = controls.ref.scrollToIndex({ animated: false, index: 300, viewPosition: 0.5 });
        const second = controls.ref.scrollToIndex({ animated: false, index: 200, viewPosition: 0.5 });
        await first;
        expect(controls.moving).toBe(true);
        measureRows(controls, view, (i) => (i === 199 || i === 200 ? 110 : 50));
        await second;
        expect(controls.moving).toBe(false);
        expect(view.landing).toBeUndefined();
        expect(centered(view, 200, 110)).toBe(0);
    },
);

test.each([false, true])(
    "a reader's scroll ends an instant jump before its destination measures (native %p)",
    async (native) => {
        const data = Array.from({ length: 400 }, (_, i) => i);
        const { controls, scroll, view } = setup({ data, keyExtractor: String, native });
        const done = controls.ref.scrollToIndex({ animated: false, index: 200, viewPosition: 0.5 });
        controls.gesture();
        await done;
        scroll(view.scroll - 120);
        const anchor = view.start;
        const y = screenTop(view, anchor);
        measureRows(controls, view, (i) => (i === 199 || i === 200 ? 110 : 60));
        expect(view.landing).toBeUndefined();
        expect(screenTop(view, anchor)).toBe(y);
        expect(Math.abs(centered(view, 200, 110))).toBeGreaterThan(50);
    },
);

test("aligning a distant indexed jump does not scan the collection for its own key", async () => {
    let reads = 0;
    const dataSourceRows = Array.from({ length: 10_000 }, (_, i) => i);
    const dataSource = sourceFor(dataSourceRows, (item) => {
        reads++;
        return String(item);
    });
    const { controls, view } = setup({ dataSource, native: false });
    const done = controls.ref.scrollToIndex({ animated: false, index: 9000, viewPosition: 0.5 });
    measureRows(controls, view, () => 60);
    await done;
    expect(centered(view, 9000, 60)).toBe(0);
    expect(reads).toBeLessThan(100);
});

test("an instant jump follows its row when data arrives before the row measures", async () => {
    const data = Array.from({ length: 400 }, (_, i) => i);
    const { apply, controls, view } = setup({ data, keyExtractor: String, native: false });
    const done = controls.ref.scrollToIndex({ animated: false, index: 200, viewPosition: 0.5 });
    apply({ ...view.inputs, data: [-5, -4, -3, -2, -1, ...data] });
    measureRows(controls, view, (i) => (i === 205 ? 110 : 50));
    await done;
    expect(centered(view, 205, 110)).toBe(0);
});

test("a native jump acknowledged before its destination measures writes the corrected offset before releasing", async () => {
    const view = new Viewport<number>();
    const writes: number[] = [];
    const controls = new Controls(view, () => {
        if (controls.moving && view.scroll !== writes.at(-1)) {
            writes.push(view.scroll);
            expectOffset(controls, view.scroll);
        }
        controls.commit();
    });
    controls.host = { current: { scrollTo() {} } };
    const unmount = nativeMotion(controls, false).mount();
    const props = {
        data: Array.from({ length: 400 }, (_, i) => i),
        estimatedItemSize: 50,
        keyExtractor: String,
        native: true,
        renderItem: () => null,
    };
    controls.props = props as unknown as ListProps<number>;
    view.update({ height: 300, inputs: props });
    controls.commit();
    const done = controls.ref.scrollToIndex({ animated: false, index: 200, viewPosition: 0.5 });
    expect(writes).toHaveLength(1);
    expect(acknowledge(controls, writes[0]!, 0.5)).toBe(true);
    expect(controls.moving).toBe(true);
    measureRows(controls, view, (i) => (i === 199 ? 110 : 50));
    expect(writes.at(-1)).toBe(writes[0]! + 60);
    // The receipt for the estimated destination arrives late and must not redirect the landing.
    expect(acknowledge(controls, writes[0]!, 0.5)).toBe(true);
    expect(acknowledge(controls, writes.at(-1)!, 0.5)).toBe(true);
    await done;
    unmount();
    expect(centered(view, 200, 50)).toBe(0);
});

test.each([false, true])("resolves a position listener's key only after data changes (collection %p)", (collection) => {
    let reads = 0;
    const keyExtractor = (item: number) => {
        reads++;
        return item === -3 ? "late" : String(item);
    };
    const values = Array.from({ length: 10000 }, (_, i) => i);
    const sourceRows = values.slice();
    const source = sourceFor(sourceRows, keyExtractor);
    const base = { estimatedItemSize: 50 };
    const list = (data: number[]) => (collection ? { ...base, dataSource: source } : { ...base, data, keyExtractor });
    const { apply, controls, scroll } = setup(list(values));
    const positions: string[] = [];
    const listen = (key: string) => controls.ref.getState().listenToPosition(key, (y) => positions.push(`${key}@${y}`));
    scroll(10);
    const stop = [listen("9999"), listen("late")];
    reads = 0;
    for (let y = 1; y <= 20; y++) scroll(10 + (y % 2));
    expect(reads).toBe(0);
    expect(positions).toEqual([]);

    // A prepend shifts the cached index. Only the probes and the missing key read keys.
    const prepended = [-2, -1, ...values];
    if (collection) {
        sourceRows.unshift(-2, -1);
        source.insert(0, 2);
    }
    apply(list(prepended));
    expect(positions).toEqual(["9999@500050"]);
    const scan = reads;
    expect(scan).toBeLessThan(2 * prepended.length);
    reads = 0;
    scroll(10);
    expect(reads).toBe(0);

    // A late key appears, and a removed key stops reporting until it returns.
    const late = [...prepended, -3];
    if (collection) {
        sourceRows.push(-3);
        source.insert(sourceRows.length - 1);
    }
    apply(list(late));
    expect(positions.at(-1)).toBe(`late@${(late.length - 1) * 50}`);
    const removed = late.filter((item) => item !== 9999);
    if (collection) {
        sourceRows.splice(late.indexOf(9999), 1);
        source.remove(late.indexOf(9999));
    }
    apply(list(removed));
    const count = positions.length;
    reads = 0;
    scroll(11);
    expect(reads).toBe(0);
    expect(positions).toHaveLength(count);
    for (const fn of stop) fn();
});

test("a position listener follows a distant key without loading its row", () => {
    let added = 0;
    const loaded: number[] = [];
    const source = createDataSource({
        getIndex: (key) => Number(key) + added,
        getItem(index) {
            if (index > 9000) loaded.push(index);
            return index - added;
        },
        getKey: (index) => String(index - added),
        getLength: () => 10000 + added,
    });
    const { controls, view } = setup({ dataSource: source });
    const detach = source.subscribe((edit) => {
        view.mutate(source, edit);
        controls.commit();
    });
    const positions: number[] = [];
    const stop = controls.ref.getState().listenToPosition("9999", (y) => positions.push(y));
    added = 2;
    source.insert(0, added);
    expect(positions).toEqual([500050]);
    expect(loaded).toEqual([]);
    stop();
    detach();
});

test("a position callback can edit the collection and later listeners see the new layout", () => {
    const sourceRows = [0, 1, 2, 3, 4];
    const source = sourceFor(sourceRows);
    const { controls, view } = setup({ dataSource: source, estimatedItemSize: 50 });
    const detach = source.subscribe((edit) => {
        view.mutate(source, edit);
        controls.commit();
    });
    const seen: string[] = [];
    const state = controls.ref.getState();
    const stops = [
        state.listenToPosition("4", (y) => {
            seen.push(`4@${y}`);
            if (y === 350) {
                sourceRows.unshift(-1);
                source.insert(0, 1);
            }
        }),
        state.listenToPosition("3", (y) => seen.push(`3@${y}`)),
    ];
    sourceRows.unshift(-2, -3, -4);
    source.insert(0, 3);
    expect(seen).toEqual(["4@350", "4@400", "3@350"]);
    for (const stop of stops) stop();
    detach();
});

test("lastItemKeys only reads the indexed tail once per change across listeners", () => {
    let length = 1_000_000;
    const reads: number[] = [];
    const dataSource = createDataSource({
        getItem: (index) => index,
        getKey: (index) => {
            if (index >= 999_999) reads.push(index);
            return String(index);
        },
        getLength: () => length,
    });
    const { controls, view, scroll } = setup({ dataSource });
    const detach = dataSource.subscribe((edit) => controls.publish(view.mutate(dataSource, edit)));
    const tails: string[][] = [];
    const listen = () => controls.state().listen("lastItemKeys", (keys) => tails.push(keys));
    expect(reads).toEqual([]);
    const stops = [listen(), listen()];
    scroll(10);
    scroll(20);
    expect(reads).toEqual([999_999]);
    expect(tails).toEqual([]);
    const append = () => {
        length++;
        dataSource.insert(length - 1, 1);
    };
    append();
    expect(tails).toEqual([["1000000"], ["1000000"]]);
    for (const stop of stops) stop();
    append();
    expect(reads).toEqual([999_999, 1_000_000]);
    detach();
});

test("state listeners avoid snapshots and keep unchanged snap offsets", () => {
    const { controls, view, scroll } = setup({
        data: Array.from({ length: 100 }, (_, i) => i),
        snapToIndices: [0, 5, 10],
    });
    const names = [
        "activeStickyIndex",
        "isAtEnd",
        "isAtStart",
        "isFollowingEnd",
        "isNearEnd",
        "isNearStart",
        "isWithinMaintainScrollAtEndThreshold",
        "snapToOffsets",
    ] as const;
    let snapshots = 0;
    const snapshot = controls.state;
    controls.state = () => {
        snapshots++;
        return snapshot();
    };
    let offsets = 0;
    const position = view.positionAtIndex;
    view.positionAtIndex = (index) => {
        offsets++;
        return position(index);
    };
    const state = snapshot();
    offsets = 0;
    controls.commit();
    const base = offsets;
    const values: Record<string, unknown[]> = {};
    const stops = names.map((name) =>
        state.listen(name, (value) => {
            values[name] = [...(values[name] ?? []), value];
        }),
    );
    const first = controls.snapOffsets(controls.props.snapToIndices);
    expect(first).toEqual([0, 250, 500]);
    offsets = 0;
    controls.commit();
    expect(offsets).toBe(base);
    scroll(10);
    expect(snapshots).toBe(0);
    expect(values).toEqual({ isAtStart: [false] });
    // A measurement after the last snap index keeps the same array.
    controls.publish(view.update({ frame: view.frame, measurements: [[{ fixed: false, index: 11, key: "11" }, 80]] }));
    expect(controls.snapOffsets(controls.props.snapToIndices)).toBe(first);
    controls.publish(view.update({ frame: view.frame, measurements: [[{ fixed: false, index: 1, key: "1" }, 80]] }));
    expect(values.snapToOffsets).toEqual([[0, 280, 530]]);
    expect(state.isAtStart).toBe(true);
    expect(snapshot().isAtStart).toBe(false);
    for (const stop of stops) stop();
});

test("end listeners match snapshots as a reader enters and leaves the follow threshold", () => {
    const { controls, scroll } = setup({
        data: Array.from({ length: 100 }, (_, i) => i),
        getFixedItemSize: () => 50,
        maintainScrollAtEnd: true,
        maintainScrollAtEndThreshold: 0.1,
        onEndReachedThreshold: 0.5,
    });
    const snapshot = controls.ref.getState;
    const changes: Record<string, boolean[]> = {};
    const stops = (["isAtEnd", "isFollowingEnd", "isNearEnd", "isWithinMaintainScrollAtEndThreshold"] as const).map(
        (name) =>
            snapshot().listen(name, (value) => {
                expect(value).toBe(snapshot()[name]);
                changes[name] = [...(changes[name] ?? []), value];
            }),
    );
    for (const y of [4700, 4780, 4800, 4790, 4700, 4699]) scroll(y);
    for (const stop of stops) stop();
    expect(changes).toEqual({
        isAtEnd: [true, false],
        isFollowingEnd: [true, false],
        isNearEnd: [true, false],
        isWithinMaintainScrollAtEndThreshold: [true, false],
    });
});

test.each(["array", "source"])(
    "a macOS end jump follows wrapped %s heights after the first native receipt",
    async (form) => {
        const { Platform } = await import("react-native");
        const os = Platform.OS;
        Object.assign(Platform, { OS: "macos" });
        const view = new Viewport<Line>();
        const writes: number[] = [];
        const controls = new Controls(view, () => {
            if (controls.moving && view.scroll !== writes.at(-1)) {
                writes.push(view.scroll);
                expectOffset(controls, view.scroll);
            }
            controls.commit();
        });
        controls.host = { current: { scrollTo() {} } };
        const unmount = nativeMotion(controls, false).mount();
        const count = 210_000;
        const lines = Array.from({ length: count }, (_, id) => ({ height: 21, id }));
        type Line = (typeof lines)[number];
        const keyExtractor = (line: Line) => String(line.id);
        const source = sourceFor(lines, keyExtractor);
        const input = () => (form === "array" ? { data: lines.slice(), keyExtractor } : { dataSource: source });
        const props = {
            ...input(),
            estimatedItemSize: 21,
            getFixedItemSize: (line: Line) => line.height,
            native: true,
            renderItem: () => null,
        };
        const stop = source.subscribe((edit) => controls.publish(view.mutate(source, edit)));
        try {
            controls.props = props as unknown as ListProps<Line>;
            view.update({ height: 564, inputs: props });
            controls.commit();
            const done = controls.ref.scrollToIndex({ animated: false, index: count - 2 });
            expect(acknowledge(controls, writes[0]!, 0.5)).toBe(true);
            lines[count - 3] = { height: 63, id: count - 3 };
            if (form === "source") source.update(count - 3);
            else {
                const next = { ...props, ...input() };
                controls.props = next as unknown as ListProps<Line>;
                controls.publish(view.update({ height: 564, inputs: next }));
            }
            expect(writes.at(-1)).toBe(writes[0]! + 42);
            expect(screenTop(view, count - 2)).toBe(522);
            controls.gesture();
            expect(controls.moving).toBe(false);
            await done;
        } finally {
            stop();
            unmount();
            Object.assign(Platform, { OS: os });
        }
    },
);

test("position listeners follow a source move without searching once per key", () => {
    const data = Array.from({ length: 2_000 }, (_, i) => i);
    let reads = 0;
    const source = sourceFor(data, (id) => {
        reads++;
        return String(id);
    });
    const { view, controls } = setup({ dataSource: source });
    const unsubscribe = source.subscribe((edit) => {
        view.mutate(source, edit);
        controls.commit();
    });
    // More listeners than the cache keeps for individual key lookups.
    const positions = new Map<number, number>();
    const state = controls.ref.getState();
    const stops = Array.from({ length: 150 }, (_, i) => {
        const key = 100 + 10 * i;
        return state.listenToPosition(String(key), (top) => positions.set(key, top));
    });
    reads = 0;
    data.splice(1_800, 0, ...data.splice(100, 2));
    source.move(100, 1_800, 2);
    expect(positions.size).toBe(stops.length);
    for (const [key, top] of positions) expect(top).toBe(data.indexOf(key) * 50);
    expect(reads).toBeLessThan(4 * stops.length);
    reads = 0;
    source.batch(() => {
        data.splice(70, 0, -1);
        source.insert(70, 1);
        data.splice(1_750, 4);
        source.remove(1_750, 4);
    });
    for (const [key, top] of positions) expect(top).toBe(data.indexOf(key) * 50);
    expect(reads).toBeLessThan(4 * stops.length);
    for (const stop of stops) stop();
    unsubscribe();
});
