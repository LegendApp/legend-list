import { createDataSource } from "@/data-source";
import { Controls } from "@/experimental/Controls";
import { subscribeRow } from "@/experimental/Events";
import { Geometry } from "@/experimental/Geometry";
import type { ListProps } from "@/experimental/useViewport";
import { Viewport } from "@/experimental/Viewport";
import { expect, test } from "bun:test";
import { sourceFor } from "../helpers/sourceFor";

const data = Array.from({ length: 100 }, (_, i) => i);
const inputs = { data, drawDistance: 100, estimatedItemSize: 50, keyExtractor: String, renderItem: () => null };
function mount(props: ListProps<number> = inputs) {
    const view = new Viewport<number>();
    const controls = new Controls(view, () => controls.commit());
    controls.props = props;
    view.update({ height: 200, inputs: props });
    controls.commit();
    return controls;
}

test("learns from positive sizes without moving the anchor or estimating hidden rows", () => {
    const geometry = new Geometry({ data, estimatedItemSize: 70, estimateFromRows: true });
    const sizes = new Map<number, number>();
    for (let i = 0; i < 150; i++) {
        const index = (i * 37) % 100;
        const size = i % 7 ? ((i % 11) + 1) * 10 : 0;
        sizes.set(index, size);
        geometry.measure(index, size);
        geometry.learn();
        const known = [...sizes.values()].filter((n) => n > 0);
        const avg = known.length ? known.reduce((a, b) => a + b) / known.length : 70;
        let offset = 0;
        for (let j = 0; j < data.length; j++) {
            const expected = sizes.get(j) ?? avg;
            expect(geometry.offset(j)).toBeCloseTo(offset, 6);
            if (expected) expect(geometry.at(offset + expected / 2)).toBe(j);
            offset += expected;
        }
        expect(geometry.total).toBeCloseTo(offset, 6);
    }
});

test("anchors the next surviving message when the first day marker disappears", () => {
    const v = new Viewport<number>();
    const original = { ...inputs, maintainVisibleContentPosition: true };
    v.update({ height: 200, inputs: original });
    v.update({ observed: 12 });
    v.update({ height: 200, inputs: { ...original, data: [-3, -2, -1, ...data.slice(1)] } });
    expect(v.scroll).toBe(112);
    expect(v.positionAtIndex(3) - v.scroll).toBe(38);
});

test.each([false, true])("a distant prepend keeps the same row without scanning the prefix (held %s)", (hold) => {
    let reads = 0;
    const rows = Array.from({ length: 100_000 }, (_, i) => i);
    const { view, ref } = mount({
        ...inputs,
        data: rows,
        keyExtractor: (item) => {
            reads++;
            return String(item);
        },
        maintainVisibleContentPosition: true,
    });
    view.update({ target: { offset: 4_000_005 } });
    if (hold) expect(ref.anchorVisibleContent()).toEqual({ key: "80000", offset: 5 });
    reads = 0;
    const frame = view.update({ height: 200, inputs: { ...view.inputs, data: [-1, ...rows] } });
    expect(view.scroll).toBe(4_000_055);
    expect(reads).toBeLessThan(50);
    reads = 0;
    const above = frame.rows.find((row) => row.item === 79999)!;
    view.update({ frame, measurements: [[above, 80]] });
    expect(view.scroll).toBe(4_000_085);
    expect(reads).toBeLessThan(50);
});

test("a held collection key survives reinsertion and releases on deletion", () => {
    const dataSourceRows = data.slice();
    const dataSource = sourceFor(dataSourceRows);
    const { view, ref } = mount({ dataSource, estimatedItemSize: 50, renderItem: () => null });
    const detach = dataSource.subscribe((edit) => view.mutate(dataSource, edit));
    view.update({ target: { offset: 512 } });
    expect(ref.anchorVisibleContent()).toEqual({ key: "10", offset: 12 });
    dataSource.batch(() => {
        dataSourceRows.splice(10, 1);
        dataSource.remove(10);
        dataSourceRows.splice(20, 0, 10);
        dataSource.insert(20, 1);
    });
    expect(view.scroll).toBe(1012);
    dataSourceRows.splice(20, 1);
    dataSource.remove(20);
    dataSourceRows.unshift(-1);
    dataSource.insert(0, 1);
    expect(view.scroll).toBe(1012);
    detach();
});

test("size reads reuse a live key map without computing type averages", () => {
    let types = 0;
    const { ref, view } = mount({
        ...inputs,
        getItemType: () => {
            types++;
            return "row";
        },
    });
    view.geometry.measure(0, 40, "0");
    types = 0;
    const sizes = ref.getState().sizes;
    expect(sizes.get("0")).toBe(40);
    expect(ref.getState().sizes).toBe(sizes);
    expect(types).toBe(0);
    view.geometry.measure(1, 50, "1");
    view.geometry.measure(0, 0, "0");
    expect(ref.getState().sizes).toBe(sizes);
    expect([...sizes]).toEqual([
        ["0", 0],
        ["1", 50],
    ]);
    expect(ref.getState().getAverageItemSizes().row).toEqual({ average: 50, count: 1 });
    view.geometry.reflow({ ...view.inputs, cross: 120 });
    expect(ref.getState().sizes.size).toBe(0);
    view.geometry.measure(1, 50, "1");
    expect([...ref.getState().sizes]).toEqual([["1", 50]]);
});

test("fixed size keys are confirmed again after a prepend even at an unchanged height", () => {
    const { ref, view } = mount({ ...inputs, getFixedItemSize: () => 50 });
    view.geometry.resolveTarget(80);
    expect(ref.getState().sizes.get("80")).toBe(50);
    view.update({ inputs: { ...view.inputs, data: [-1, ...data] } });
    const sizes = ref.getState().sizes;
    expect(sizes.has("80")).toBe(false);
    view.geometry.resolve(81);
    expect(sizes.get("80")).toBe(50);
});

test("remembers a held key, reports positions and sizes, and releases subscriptions", async () => {
    const sizes: number[] = [];
    const controls = mount({ ...inputs, onItemSizeChanged: (info) => sizes.push(info.size) });
    const { view, ref } = controls;
    await ref.scrollToOffset({ animated: false, offset: 112 });
    expect(ref.anchorVisibleContent()).toEqual({ key: "2", offset: 12 });
    const positions: number[] = [];
    const totals: number[] = [];
    const off = ref.getState().listenToPosition("2", (value) => positions.push(value));
    const unsubscribe = ref.getState().listen("totalSize", (value) => totals.push(value));
    ref.setItemSize("0", { height: 90, width: 200 });
    expect(ref.getState().positionByKey("2")).toBe(140);
    expect(ref.getState().sizes.get("0")).toBe(90);
    view.update({ height: 200, inputs: { ...view.inputs, data: [-1, ...data] } });
    controls.commit();
    expect(view.scroll).toBe(202);
    expect(positions).toEqual([140, 190]);
    expect(totals).toEqual([5040, 5090]);
    expect(sizes).toEqual([90]);
    off();
    unsubscribe();
    ref.clearCaches();
    expect(ref.getState().sizeAtIndex(1)).toBeUndefined();
    expect(totals).toHaveLength(2);
    expect(positions).toHaveLength(2);
});

test("distinguishes waiting, partial, and exact boundary visibility and reacts to occlusion", () => {
    const seen: number[][] = [];
    const controls = mount({
        ...inputs,
        viewabilityConfigCallbackPairs: [
            {
                onViewableItemsChanged: ({ viewableItems }) => seen.push(viewableItems.map((v) => v.index)),
                viewabilityConfig: { id: "read", itemVisiblePercentThreshold: 80, waitForInteraction: true },
            },
        ],
    });
    expect(seen).toEqual([]);
    controls.ref.recordInteraction?.();
    controls.view.update({ observed: 20 });
    controls.commit();
    controls.ref.reportViewabilityInsetEndInternal(50);
    expect(seen).toEqual([
        [0, 1, 2, 3],
        [1, 2, 3],
        [1, 2],
    ]);
});

test("does not reuse a live slot for another type and pushes sticky rows out of the way", () => {
    const v = new Viewport<number>();
    // Without the native sticky driver, the native list positions the active header itself.
    v.update({
        height: 200,
        inputs: {
            ...inputs,
            alwaysRender: { keys: ["90"] },
            getItemType: (i) => String(i % 3),
            native: true,
            stickyHeaderIndices: [0, 10, 20],
        },
    });
    const first = new Map(v.frame.rows.map((row) => [row.slot, row.type]));
    v.update({ observed: 475 });
    expect(v.frame.rows.find((row) => row.sticky)?.top).toBe(450);
    expect(v.frame.rows.find((row) => row.key === "90")?.index).toBe(90);
    for (const row of v.frame.rows) if (first.has(row.slot)) expect(row.type).toEqual(first.get(row.slot));
    v.update({ observed: 500 });
    expect(v.activeStickyIndex).toBe(10);
});

test("viewability counts the inline position when the fallback pins a header above a new row", () => {
    const seen: number[][] = [];
    const controls = mount({
        ...inputs,
        onViewableItemsChanged: ({ viewableItems }) => seen.push(viewableItems.map((item) => item.index)),
        stickyHeaderIndices: [0, 10],
        viewabilityConfig: { itemVisiblePercentThreshold: 1 },
    });
    const { view } = controls;
    expect(seen.at(-1)).toContain(0);
    view.update({ observed: 120 });
    controls.commit();
    expect(view.frame.rows.find((row) => row.sticky)?.top).toBe(120);
    expect(seen.at(-1)).toEqual([2, 3, 4, 5, 6]);
    view.update({ observed: 40 });
    controls.commit();
    expect(seen.at(-1)).toContain(0);
});

test("does not materialize intervening fixed headers during a long jump", () => {
    const rows = Array.from({ length: 100000 }, (_, i) => i);
    let reads = 0;
    const v = new Viewport<number>();
    v.update({
        height: 200,
        inputs: {
            ...inputs,
            data: rows,
            getFixedItemSize: () => {
                reads++;
                return 50;
            },
            native: true,
            stickyHeaderIndices: rows.filter((i) => i % 10 === 0),
        },
    });
    reads = 0;
    v.jump = { origin: 0, sent: [] };
    v.update({ target: { offset: 4500125 } });
    expect(v.activeStickyIndex).toBe(90000);
    expect(v.frame.rows.map((row) => row.index)).toContain(89990);
    expect(reads).toBeLessThan(40);
    expect(v.frame.rows.length).toBeLessThan(40);
});

test("limits end following to selected causes", () => {
    const v = new Viewport<number>();
    const initial = { ...inputs, initialScrollAtEnd: true, maintainScrollAtEnd: { on: { dataAppend: true } } };
    v.update({ height: 200, inputs: initial });
    v.update({ height: 200, inputs: { ...initial, data: [...data, 100] } });
    expect(v.scroll).toBe(4850);
    v.update({ height: 150, inputs: v.inputs });
    expect(v.scroll).toBe(4850);
});

test("skips prefix comparisons when appends and replacements share the same end policy", () => {
    const v = new Viewport<number>();
    let reads = 0;
    const rows = Array.from({ length: 100_000 }, (_, i) => i);
    const initial = {
        ...inputs,
        data: rows,
        initialScrollAtEnd: true,
        keyExtractor(item: number) {
            reads++;
            return String(item);
        },
        maintainScrollAtEnd: { on: { dataAppend: true, dataChange: true } },
    };
    v.update({ height: 200, inputs: initial });
    reads = 0;
    v.update({ height: 200, inputs: { ...initial, data: [...rows, rows.length] } });
    expect(v.scroll).toBe(50 * (rows.length + 1) - 200);
    expect(reads).toBeLessThan(100);
});

test("a batched explicit destination takes precedence over animated end following", async () => {
    const v = new Viewport<number>();
    const initial = { ...inputs, initialScrollAtEnd: true, maintainScrollAtEnd: { animated: true } };
    const controls = new Controls(v, () => {});
    controls.props = initial;
    v.update({ height: 200, inputs: initial });
    const moved = controls.ref.scrollToOffset({ animated: false, offset: 4790 });
    v.update({ height: 200, inputs: { ...initial, data: [...data, 100] } });
    controls.commit();
    await moved;
    expect(v.scroll).toBe(4790);
    expect(controls.moving).toBe(false);
});

test("keeps delayed end placement through changing geometry until the user leaves it", () => {
    const v = new Viewport<number>();
    const initial = { ...inputs, initialScrollAtEnd: true, maintainVisibleContentPosition: false };
    v.update({ height: 200, inputs: { ...initial, data: [] } });
    v.update({ height: 200, inputs: initial });
    expect(v.scroll).toBe(4800);
    v.update({ height: 150, inputs: { ...initial, footer: 40 } });
    expect(v.scroll).toBe(4890);
    v.update({ observed: 400 });
    v.update({ height: 180, inputs: initial });
    expect(v.scroll).toBe(400);
});

test("a replaced configuration cannot resurrect previously visible rows", () => {
    const seen: number[][] = [];
    const c = mount({
        ...inputs,
        onViewableItemsChanged: ({ viewableItems }) => seen.push(viewableItems.map((t) => t.index)),
        viewabilityConfig: { id: "a", itemVisiblePercentThreshold: 50 },
    });
    for (const id of ["b", "a"]) {
        c.props = { ...c.props, viewabilityConfig: { id, itemVisiblePercentThreshold: 50 } };
        c.commit();
    }
    expect(seen).toEqual([
        [0, 1, 2, 3],
        [0, 1, 2, 3],
        [0, 1, 2, 3],
    ]);
});

test("only follows genuine appends when dataAppend alone is enabled", () => {
    const v = new Viewport<number>();
    const initial = { ...inputs, initialScrollAtEnd: true, maintainScrollAtEnd: { on: { dataAppend: true } } };
    v.update({ height: 200, inputs: initial });
    v.update({ height: 200, inputs: { ...initial, data: [-1, ...data] } });
    expect(v.scroll).toBe(4800);
});

test("queues animated end following and top restoration from the anchored position", () => {
    const v = new Viewport<number>();
    const initial = { ...inputs, initialScrollAtEnd: true, maintainScrollAtEnd: { animated: true } };
    v.update({ height: 200, inputs: initial });
    v.update({ height: 200, inputs: { ...initial, data: [...data, 100] } });
    expect(v.scroll).toBe(4800);
    expect(v.animate).toEqual({ end: true });
    const top = new Viewport<number>();
    const keep = { ...inputs, maintainVisibleContentPosition: { autoscrollToTopThreshold: 30, data: true } };
    top.update({ height: 200, inputs: keep });
    top.update({ observed: 20 });
    top.update({ height: 200, inputs: { ...keep, data: [-2, -1, ...data] } });
    expect(top.scroll).toBe(120);
    expect(top.animate).toEqual({ offset: 0 });
});

test("sizes keeps the visible key and learned estimate while full drops them", () => {
    const c = mount(inputs);
    const { view, ref } = c;
    view.update({ height: 200, inputs: { ...inputs, estimateFromRows: true } });
    ref.setItemSize("0", { height: 80, width: 100 });
    ref.setItemSize("1", { height: 40, width: 100 });
    view.update({ observed: 85 });
    expect(ref.anchorVisibleContent()).toEqual({ key: "1", offset: 5 });
    ref.clearCaches({ mode: "sizes" });
    expect(view.geometry.estimate).toBe(60);
    expect(view.geometry.known(0)).toBeUndefined();
    expect(view.scroll).toBe(65);
    expect(view.held?.key).toBe("1");
    ref.clearCaches({ mode: "full" });
    expect(view.geometry.estimate).toBe(50);
    expect(view.held).toBeUndefined();
    expect(view.scroll).toBe(65);
});

test("waits for authoritative tail sizes, limits just the anchor and shrinks provisional space", () => {
    const changes: number[] = [];
    const ready: number[] = [];
    const props = {
        ...inputs,
        anchoredEndSpace: {
            anchorIndex: 98,
            anchorMaxSize: 20,
            anchorOffset: 5,
            onReady: ({ size }: { size: number }) => ready.push(size),
            onSizeChanged: (size: number) => changes.push(size),
        },
    };
    const c = mount(props);
    expect(changes).toEqual([]);
    expect(ready).toEqual([]);
    c.ref.setItemSize("99", { height: 50, width: 300 });
    expect(ready).toEqual([]);
    c.ref.setItemSize("98", { height: 90, width: 300 });
    expect(changes).toEqual([125]);
    expect(ready).toEqual([125]);
    const next = { ...props, data: [...data, 100] };
    c.props = next;
    c.publish(c.view.update({ height: 200, inputs: next }));
    c.ref.setItemSize("99", { height: 100, width: 300 });
    expect(changes).toEqual([125, 75]);
    expect(ready).toEqual([125]);
    c.ref.setItemSize("100", { height: 0, width: 300 });
    c.commit();
    expect(ready).toEqual([125, 75]);
});

test("learns from a complete visible sample, excluding hidden, fixed and buffered rows", () => {
    const geometry = new Geometry({
        ...inputs,
        estimateFromRows: "visible",
        getFixedItemSize: (_, index) => (index === 0 ? 200 : undefined),
    });
    geometry.resolve(0);
    geometry.measure(1, 0);
    geometry.measure(2, 60);
    geometry.measure(5, 300);
    expect(geometry.learn(0, 4, 200)).toBe(false);
    geometry.measure(3, 75);
    geometry.measure(4, 60);
    expect(geometry.learn(0, 4, 200)).toBe(true);
    expect(geometry.estimate).toBe(65);
    expect(geometry.offset(7)).toBe(760);
    geometry.measure(3, 90);
    expect(geometry.learn(0, 4, 200)).toBe(false);
    expect(geometry.estimate).toBe(65);
});

test("adjusts unknown sizes without moving the current item", () => {
    const view = new Viewport<number>();
    view.update({ height: 200, inputs: { ...inputs, estimateFromRows: "visible" } });
    const frame = view.update({ observed: 1010 });
    view.update({ frame, measurements: frame.rows.map((row) => [row, row.index === 21 ? 75 : 50]) });
    expect(view.geometry.estimate).toBe(55);
    expect(view.scroll - view.positionAtIndex(20)).toBe(10);
    expect(view.start).toBe(20);
});

test("rejects a sample dominated by a row taller than two screens", () => {
    const geometry = new Geometry({ ...inputs, estimateFromRows: "visible" });
    geometry.measure(0, 50);
    geometry.measure(1, 900);
    expect(geometry.learn(0, 1, 200)).toBe(false);
    expect(geometry.estimate).toBe(50);
});

test("preserves a learned estimate across repeated callback changes and late measurements", () => {
    const view = new Viewport<number>();
    const props = { ...inputs, estimateFromRows: "visible" as const };
    const frame = view.update({ height: 200, inputs: props });
    view.update({ frame, measurements: frame.rows.map((row) => [row, row.index === 1 ? 75 : 50]) });
    for (let i = 0; i < 3; i++) {
        const next = view.update({ height: 200, inputs: { ...props, keyExtractor: (item) => String(item) } });
        view.update({ frame: next, measurements: next.rows.map((row) => [row, 100]) });
        expect(view.geometry.estimate).toBe(55);
    }
});

test("measured totals lose all rounding error from earlier estimates", () => {
    const geometry = new Geometry({ ...inputs, estimatedItemSize: 301 / 7 + 0.1, estimateFromRows: "visible" });
    data.forEach((_, i) => geometry.measure(i, 50));
    expect(geometry.total).toBe(5000);
});

test("reuses extracted keys while measuring, then refreshes them when data moves", () => {
    const keys: number[] = [];
    const props = {
        ...inputs,
        keyExtractor: (n: number) => {
            keys.push(n);
            return String(n);
        },
    };
    const view = new Viewport<number>();
    const frame = view.update({ height: 200, inputs: props });
    view.update({ frame, measurements: frame.rows.map((row) => [row, 65]) });
    expect(keys.length).toBeGreaterThan(5);
    expect(new Set(keys).size).toBe(keys.length);
    const moved = view.update({ height: 200, inputs: { ...props, data: data.toReversed() } });
    expect(moved.rows[0].key).toBe("99");
});

test("reporting the first visible row reads the item only when notifying the data source consumer", () => {
    const reads: number[] = [];
    const seen: number[] = [];
    const dataSource = createDataSource({
        getItem: (index) => {
            reads.push(index);
            return data[index];
        },
        getKey: String,
        getLength: () => data.length,
    });
    const c = mount({
        dataSource,
        estimatedItemSize: 50,
        onFirstVisibleItemChanged: ({ item }) => seen.push(item),
        renderItem: () => null,
    });
    expect(seen).toEqual([0]);
    for (const offset of [15, 35, 49, 50, 51]) {
        c.view.update({ observed: offset });
        reads.length = 0;
        c.commit();
        expect(reads).toEqual(offset === 50 ? [1] : []);
    }
    expect(seen).toEqual([0, 1]);
});

test("viewability offsets move the first reported row without changing the scroll or rendered start", () => {
    const seen: string[] = [];
    const props = {
        ...inputs,
        onFirstVisibleItemChanged: ({ index, key }: { index: number; key: string }) => seen.push(`${index}-${key}`),
        viewabilityConfig: { startOffset: 110 },
    };
    const c = mount(props);
    expect(seen).toEqual(["2-2"]);
    expect(c.state().start).toBe(0);
    c.view.update({ observed: 40 });
    c.commit();
    expect(seen).toEqual(["2-2", "3-3"]);
    c.props = { ...props, data: [0, 1, 2, 303, ...data.slice(4)] };
    c.view.update({ height: 200, inputs: c.props });
    c.commit();
    expect(seen.at(-1)).toBe("3-303");
    c.props = { ...props, viewabilityConfig: { startOffset: 200 } };
    c.view.update({ height: 200, inputs: c.props });
    c.commit();
    expect(seen).toHaveLength(3);
    c.props = { ...props, viewabilityConfig: { startOffset: Infinity } };
    c.view.update({ height: 200, inputs: c.props });
    c.commit();
    expect(seen.at(-1)).toBe("0-0");
});

test("handles unlabelled viewability pairs independently and reports exits before entries", () => {
    const calls: string[][] = [];
    const c = mount({
        ...inputs,
        viewabilityConfigCallbackPairs: [50, 90].map((threshold) => ({
            onViewableItemsChanged: ({ changed }) =>
                calls.push(changed.map((t) => String(threshold) + (t.isViewable ? "+" : "-") + t.index)),
            viewabilityConfig: { itemVisiblePercentThreshold: threshold },
        })),
    });
    calls.length = 0;
    c.view.update({ observed: 25 });
    c.commit();
    c.view.update({ observed: 50 });
    c.commit();
    expect(calls).toEqual([["50+4"], ["90-0"], ["50-0"], ["90+4"]]);
    calls.length = 0;
    c.view.update({ observed: 100 });
    c.commit();
    expect(calls).toEqual([
        ["50-1", "50+5"],
        ["90-1", "90+5"],
    ]);
});

test("coverage thresholds use the unobscured area and treat nonfinite offsets as zero", () => {
    const seen: number[][] = [];
    const controls = mount({
        ...inputs,
        onViewableItemsChanged: ({ viewableItems }) => seen.push(viewableItems.map((x) => x.index)),
        viewabilityConfig: { startOffset: 25, viewAreaCoveragePercentThreshold: 14 },
    });
    expect(seen).toEqual([[0, 1, 2, 3]]);
    controls.ref.reportViewabilityInsetEndInternal(50);
    expect(seen.at(-1)).toEqual([0, 1, 2]);
});

test("initial bottom alignment includes chat padding and late footer size unless explicitly offset", () => {
    for (const initialScrollIndex of [99, { index: 99, viewPosition: 1 }]) {
        const view = new Viewport<number>();
        const chat = { ...inputs, initialScrollIndex, insetEnd: 16, maintainScrollAtEnd: { animated: true } };
        view.update({ height: 200, inputs: chat });
        expect(view.scroll).toBe(4816);
        view.update({ height: 200, inputs: { ...chat, footer: 48 } });
        expect(view.scroll).toBe(4864);
        view.update({ target: { index: 99, viewPosition: 1 } });
        expect(view.scroll).toBe(4800);
    }
    for (const initialScrollIndex of [
        { index: 99, viewOffset: 0, viewPosition: 1 },
        { index: 99, viewPosition: 1, viewPositionFallback: "start" as const },
    ]) {
        const view = new Viewport<number>();
        view.update({ height: 200, inputs: { ...inputs, initialScrollIndex, insetEnd: 16 } });
        expect(view.scroll).toBe(4800);
    }
});

test("applies the initial offset to numeric indices and keeps an explicit object aligned to the start", () => {
    for (const [initial, offset, expected] of [
        [12, 20, 580],
        [12, -20, 620],
        [{ index: 12, viewOffset: 15 }, 45, 585],
    ] as const) {
        const c = mount({ ...inputs, initialScrollIndex: initial, initialScrollOffset: offset });
        expect(c.view.scroll).toBe(expected);
    }
});

test("a new row observer receives an already visible item once, including after resubscription", () => {
    const c = mount({ ...inputs, onViewableItemsChanged: () => {} });
    const seen: number[] = [];
    const observer = { id: "", key: "0", notify: () => seen.push(c.view.scroll) };
    const stop = subscribeRow(c.events, observer);
    c.commit();
    stop();
    c.view.update({ observed: 20 });
    c.commit();
    const again = subscribeRow(c.events, observer);
    c.commit();
    again();
    expect(seen).toEqual([0, 20]);
});

test("a late per-row subscriber can request the default visibility group alongside named pairs", () => {
    const c = mount({
        ...inputs,
        viewabilityConfigCallbackPairs: [{ onViewableItemsChanged: () => {}, viewabilityConfig: { id: "named" } }],
    });
    const amounts: number[] = [];
    const stop = subscribeRow(c.events, { key: "0", notify: (value) => amounts.push(value.sizeVisible) });
    expect(amounts).toEqual([50]);
    c.view.update({ observed: 20 });
    c.commit();
    c.commit();
    stop();
    expect(amounts).toEqual([50, 30]);
});

test("the end of a grid with full-width items is its last item", () => {
    const viewport = new Viewport<number>();
    const grid = {
        data,
        estimatedItemSize: 50,
        footer: 100,
        numColumns: 2,
        overrideItemLayout: (layout: { span?: number }) => {
            layout.span = 2;
        },
    };
    viewport.update({ height: 700, inputs: grid });
    viewport.update({ target: { end: true } });
    expect([viewport.start, viewport.end, viewport.endBuffered]).toEqual([88, 99, 99]);
    expect(viewport.geometry.lastAt(viewport.geometry.total - 1)).toBe(99);
});
