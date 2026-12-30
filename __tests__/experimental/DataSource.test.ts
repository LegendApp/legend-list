import { observeDataSource } from "@/core/DataSourceObserver";
import { DataSourceAdapter } from "@/core/IndexedData";
import { createDataSource } from "@/data-source";
import { type ListInputs, Viewport } from "@/experimental/Viewport";
import type { DataSourceMutationBatch } from "@/types.base";
import { expect, test } from "bun:test";
import { sourceFor } from "../helpers/sourceFor";

test("one batch reaches the existing runtime and the rewrite after the store has changed", () => {
    const rows = [0, 1, 2, 3];
    const source = sourceFor(rows);
    const batches: DataSourceMutationBatch[] = [];
    const stop = observeDataSource(
        new DataSourceAdapter(source),
        (batch, reason) => {
            expect(reason).toBeUndefined();
            batches.push(batch);
        },
        rows.length,
        0,
    );
    const viewport = new Viewport<number>();
    viewport.update({ height: 200, inputs: { dataSource: source, estimatedItemSize: 10 } });
    const detach = source.subscribe((edit) => viewport.mutate(source, edit));
    rows.splice(0, rows.length, 2, 5, 6, 0, 1, 4);
    source.batch(() => {
        source.move(0, 2, 2);
        source.batch(() => {
            source.remove(1);
            source.insert(1, 2);
        });
        source.insert(5);
        source.update(0, 1, "preserve");
        expect(batches).toHaveLength(0);
    });
    expect(viewport.frame.rows.map((row) => row.item)).toEqual(rows);
    expect(batches).toEqual([
        {
            length: 6,
            operations: [
                { count: 2, from: 0, to: 2, type: "move" },
                { deleteCount: 1, index: 1, insertCount: 2, type: "splice" },
                { deleteCount: 0, index: 5, insertCount: 1, type: "splice" },
                { count: 1, index: 0, layout: "preserve", type: "update" },
            ],
            previousLength: 4,
            previousRevision: 0,
            revision: 1,
        },
    ]);
    detach();
    source.batch(() => {
        rows.pop();
        source.remove(5);
        rows.length = 0;
        source.reset();
        rows.push(2);
        source.insert(0);
    });
    expect(batches[1].operations).toEqual([{ type: "reset" }]);
    expect(source.getIndex("2")).toBe(0);
    expect(viewport.frame.total).toBe(60);
    stop();
    source.update(0);
    expect(batches).toHaveLength(2);
});

test("invalid ranges reset the list and a thrown batch closes after reporting completed edits", () => {
    const rows = [1, 2, 3];
    const source = sourceFor(rows);
    const batches: DataSourceMutationBatch[] = [];
    source.subscribe((batch) => batches.push(batch));
    for (const edit of [
        () => source.move(1, 2, 2),
        () => source.move(-1, 0),
        () => source.remove(2, 2),
        () => source.insert(1.5),
        () => source.insert(0, -1),
        () => source.update(3),
    ]) {
        expect(edit).toThrow(RangeError);
        expect(batches.at(-1)?.operations).toEqual([{ type: "reset" }]);
    }
    const revision = source.getRevision();
    source.batch(() => {
        source.move(0, 0);
        source.insert(0, 0);
        source.remove(2, 0);
        source.update(3, 0);
    });
    expect(source.getRevision()).toBe(revision);
    expect(() =>
        source.batch(() => {
            rows.push(4);
            source.insert(3);
            throw new Error("interrupted");
        }),
    ).toThrow("interrupted");
    expect(source.getRevision()).toBe(revision + 1);
    rows.push(5);
    source.insert(4);
    expect(source.getRevision()).toBe(revision + 2);
    expect(source.getItem(4)).toBe(5);
});

test("content edits touch only mounted matches and leave the measured layout and pending destination intact", () => {
    let keys = 0;
    const dataSourceRows = Array.from({ length: 10000 }, (_, id) => ({ id, text: "" }));
    const dataSource = sourceFor(dataSourceRows, (item) => {
        keys++;
        return String(item.id);
    });
    const viewport = new Viewport<{ id: number; text: string }>();
    const inputs = { dataSource, drawDistance: 0, estimatedItemSize: 50 };
    viewport.update({ height: 200, inputs });
    const detach = dataSource.subscribe((edit) => viewport.mutate(dataSource, edit));
    for (let index = 0; index < 500; index += 4) {
        const frame = viewport.update({ target: { index } });
        viewport.update({ frame, measurements: frame.rows.map((row) => [row, 52]) });
    }
    const prepared = viewport.update({ generation: viewport.generation, prepare: 450000 });
    const first = prepared.rows[0];
    const last = prepared.rows.at(-1)!;
    keys = 0;
    dataSourceRows[100] = { id: 100, text: "offscreen" };
    dataSource.update(100, 1, "preserve");
    expect(viewport.frame).toBe(prepared);
    dataSource.batch(() => {
        dataSourceRows[first.index] = { id: first.index, text: "visible" };
        dataSource.update(first.index, 1, "preserve");
        dataSourceRows[last.index] = { id: last.index, text: "destination" };
        dataSource.update(last.index, 1, "preserve");
    });
    expect(viewport.frame.rows[0].item?.text).toBe("visible");
    expect(viewport.frame.rows.at(-1)?.item?.text).toBe("destination");
    expect(viewport.frame.rows[1]).toBe(prepared.rows[1]);
    expect(viewport.frame.total).toBe(prepared.total);
    expect(viewport.generation).toBe(prepared.generation);
    expect(keys).toBe(0);
    expect(viewport.update({ height: 200, inputs }).total).toBe(prepared.total);
    expect(viewport.update({ target: { index: 100 } }).rows[0].item?.text).toBe("offscreen");
    detach();
});

test("a released placeholder gets its loaded type before returning to the window", () => {
    type Entry = { kind: string };
    const items: (Entry | undefined)[] = Array.from({ length: 40 }, () => ({ kind: "text" }));
    items[2] = undefined;
    const dataSource = createDataSource({
        getItem: (index) => items[index],
        getKey: String,
        getLength: () => items.length,
    });
    const view = new Viewport<Entry>();
    view.update({
        height: 200,
        inputs: {
            dataSource,
            drawDistance: 0,
            estimatedItemSize: 50,
            getItemType: (item) => item.kind,
            native: true,
            recycleItems: true,
        },
    });
    const { frame } = view;
    view.update({ frame, measurements: frame.rows.map((row) => [row, 50]) });
    for (let y = 50; y <= 250; y += 50) view.update({ observed: y });
    const slot = view.released.get("2")!.slot;
    const detach = dataSource.subscribe((edit) => view.mutate(dataSource, edit));
    items[2] = { kind: "photo" };
    dataSource.update(2, 1, "preserve");
    detach();
    expect(view.released.get("2")).toMatchObject({ slot, type: "photo" });
    expect(view.geometry.known(2)).toBe(50);
    expect(view.update({ observed: 100 }).rows.find((row) => row.index === 2)).toMatchObject({ slot, type: "photo" });
});

test("a replacement searches once for the first surviving visible key", () => {
    let reads = 0;
    const rows = Array.from({ length: 10000 }, (_, i) => i);
    const sourceRows = rows.slice();
    const source = sourceFor(sourceRows, (item) => {
        reads++;
        return String(item);
    });
    const view = new Viewport<number>();
    view.update({
        height: 200,
        inputs: { dataSource: source, estimatedItemSize: 50, maintainVisibleContentPosition: true },
    });
    view.update({ target: { offset: 5005 } });
    const detach = source.subscribe((edit) => view.mutate(source, edit));
    const next = rows.slice();
    // The first two keys disappear. The third moved, and the fourth stayed put.
    next.splice(100, 3, -1, -2, -3);
    next[9000] = 102;
    reads = 0;
    sourceRows.splice(0, sourceRows.length, ...next);
    source.reset();
    expect(view.positionAtIndex(9000) - view.scroll).toBe(95);
    expect(reads).toBeLessThan(rows.length + 50);
    detach();
});

test("a replacement or missed edit finds the anchor again before applying later batches", () => {
    const sourceRows = Array.from({ length: 100 }, (_, i) => i);
    const source = sourceFor(sourceRows);
    const viewport = new Viewport<number>();
    const inputs = {
        dataSource: source,
        estimatedItemSize: 50,
        initialScrollOffset: 505,
        maintainVisibleContentPosition: true,
    };
    viewport.update({ height: 200, inputs });
    const attach = () => source.subscribe((edit) => viewport.mutate(source, edit));
    const stop = attach();
    sourceRows.splice(0, sourceRows.length, ...Array.from({ length: 100 }, (_, i) => i - 2));
    source.reset();
    expect(viewport.scroll).toBe(605);
    stop();
    sourceRows.unshift(-4, -3);
    source.insert(0, 2);
    const detach = attach();
    sourceRows[0] = -4;
    source.update(0, 1, "preserve");
    expect(viewport.scroll).toBe(705);
    source.batch(() => {
        sourceRows.splice(0, 2);
        source.remove(0, 2);
        sourceRows.splice(5, 0, ...sourceRows.splice(12, 1));
        source.move(12, 5);
        sourceRows[5] = 10;
        source.update(5, 1, "preserve");
    });
    expect(viewport.scroll).toBe(255);
    expect(viewport.frame.rows.find((row) => row.top === 250)?.item).toBe(10);
    detach();
});

test("pins keys from a source without getIndex and scans its keys once across scrolls", () => {
    const collectionRows = Array.from({ length: 1000 }, (_, i) => i);
    const collection = sourceFor(collectionRows);
    let reads = 0;
    const source = {
        getItem: (index: number) => collection.getItem(index),
        getKey: (index: number) => {
            reads++;
            return collection.getKey(index);
        },
        getLength: () => collection.getLength(),
        getRevision: () => collection.getRevision(),
        subscribe: (listener: Parameters<typeof collection.subscribe>[0]) => collection.subscribe(listener),
    } as unknown as typeof collection;
    const viewport = new Viewport<number>();
    const pinned = (frame: typeof viewport.frame) => frame.rows.some((row) => row.key === "500");
    viewport.update({
        height: 200,
        inputs: { alwaysRender: { keys: ["500"] }, dataSource: source, drawDistance: 0, estimatedItemSize: 50 },
    });
    expect(pinned(viewport.frame)).toBe(true);
    const scanned = reads;
    for (let offset = 100; offset < 5000; offset += 100) {
        expect(pinned(viewport.update({ observed: offset }))).toBe(true);
    }
    expect(reads - scanned).toBeLessThan(200);
    expect(pinned(viewport.update({ observed: 50000 - 200 }))).toBe(true);
});

// A source implementing only the public interface, without the collection's internal edit details.
function plainSource(length: number) {
    const items = Array.from({ length }, (_, i) => ({ id: String(i), text: "" }));
    const listeners = new Set<(batch: DataSourceMutationBatch) => void>();
    let revision = 0;
    const emit = (previousLength: number, operations: DataSourceMutationBatch["operations"]) => {
        const batch = {
            length: items.length,
            operations,
            previousLength,
            previousRevision: revision,
            revision: ++revision,
        };
        for (const listener of listeners) listener(batch);
    };
    return {
        edit(index: number, text: string) {
            items[index] = { ...items[index], text };
            emit(items.length, [{ count: 1, index, layout: "preserve", type: "update" }]);
        },
        emit,
        getItem: (index: number) => items[index],
        getKey: (index: number) => items[index].id,
        getLength: () => items.length,
        getRevision: () => revision,
        insert(index: number, id: string) {
            items.splice(index, 0, { id, text: "" });
            emit(items.length - 1, [{ deleteCount: 0, index, insertCount: 1, type: "splice" }]);
        },
        subscribe(listener: (batch: DataSourceMutationBatch) => void) {
            listeners.add(listener);
            return () => listeners.delete(listener);
        },
    };
}

test("plain source edits invalidate only the reported rows, including neighbors with stable items", () => {
    const source = plainSource(100);
    const v = new Viewport<{ id: string; text: string }>();
    const dataSource = source as unknown as Parameters<typeof v.mutate>[0];
    const frame = v.update({ height: 500, inputs: { dataSource, drawDistance: 0, estimatedItemSize: 50 } });
    const detach = source.subscribe((edit) => v.mutate(dataSource, edit));
    v.update({ frame, measurements: frame.rows.map((row) => [row, 50]) });
    source.emit(100, [{ count: 3, index: 3, layout: "invalidate", type: "update" }]);
    const changed = () => v.frame.rows.filter((row) => row.version === source.getRevision()).map((row) => row.index);
    expect(changed()).toEqual([3, 4, 5]);
    expect(v.geometry.known(4)).toBeUndefined();
    expect(v.geometry.known(6)).toBe(50);
    source.emit(100, [{ count: 1, index: 60, layout: "invalidate", type: "update" }]);
    expect(changed()).toEqual([]);
    source.insert(4, "new");
    expect(changed()).toEqual([]);
    expect(v.geometry.known(7)).toBe(50);
    expect(v.frame.rows[7].key).toBe("6");
    source.emit(101, [{ type: "reset" }]);
    expect(changed()).toEqual(v.frame.rows.map((row) => row.index));
    detach();
});

test("edits from a source without relocation details keep measurements and the visible rows", () => {
    const source = plainSource(200);
    const viewport = new Viewport<{ id: string; text: string }>();
    const dataSource = source as unknown as Parameters<typeof viewport.mutate>[0];
    viewport.update({ height: 200, inputs: { dataSource, drawDistance: 0, estimatedItemSize: 50 } });
    const detach = source.subscribe((edit) => viewport.mutate(dataSource, edit));
    const measureAll = () => {
        const frame = viewport.frame;
        viewport.update({ frame, measurements: frame.rows.map((row) => [row, 80]) });
    };
    measureAll();
    viewport.update({ target: { index: 150, viewPosition: 0 } });
    measureAll();
    const placed = () => viewport.frame.rows.map((row) => [row.key, row.top - viewport.scroll]);
    const before = placed();
    const scroll = viewport.scroll;

    source.edit(151, "typed");
    expect(viewport.scroll).toBe(scroll);
    expect(placed()).toEqual(before);
    expect(viewport.frame.rows.find((row) => row.index === 151)?.item?.text).toBe("typed");
    expect(viewport.geometry.known(0)).toBe(80);

    source.insert(199, "new");
    measureAll();
    expect(placed()).toEqual(before);
    expect(viewport.geometry.known(0)).toBe(80);
    detach();
});

// External rows created on first read, like parsed Markdown blocks.
function blockStore(length: number) {
    const ids = Array.from({ length }, (_, i) => `b${i}`);
    const loaded = new Map<string, { id: string; text: string }>();
    const counts = { items: 0 };
    const source = createDataSource({
        getIndex: (key: string) => {
            const index = ids.indexOf(key);
            return index < 0 ? undefined : index;
        },
        getItem(index: number) {
            counts.items++;
            const id = ids[index];
            if (!loaded.has(id)) loaded.set(id, { id, text: "" });
            return loaded.get(id);
        },
        getKey: (index: number) => ids[index],
        getLength: () => ids.length,
    });
    return { counts, ids, loaded, source };
}

test("a million logical rows need no backing array, even for a pinned unloaded key", () => {
    let length = 1_000_000;
    let reads = 0;
    let lookups = 0;
    const last = length - 1;
    const source = createDataSource({
        getIndex(key) {
            lookups++;
            return Number(key);
        },
        getItem(index) {
            reads++;
            return index === last ? undefined : { id: String(index) };
        },
        getKey(index) {
            reads++;
            return String(index);
        },
        getLength: () => length,
    });
    expect(reads).toBe(0);
    const viewport = new Viewport<{ id: string }>();
    viewport.update({
        height: 200,
        inputs: { alwaysRender: { keys: [String(last)] }, dataSource: source, drawDistance: 0, estimatedItemSize: 50 },
    });
    viewport.update({ target: { index: 600_000 } });
    expect(viewport.frame.rows[0].item?.id).toBe("600000");
    const pinned = viewport.frame.rows.find((row) => row.key === String(last));
    expect(pinned?.index).toBe(last);
    expect(pinned?.item).toBeUndefined();
    expect(lookups).toBeGreaterThan(0);
    expect(reads).toBeLessThan(100);
    const before = reads;
    expect(source.getItem(-1)).toBeUndefined();
    expect(source.getItem(0.5)).toBeUndefined();
    expect(source.getIndex("0.5")).toBeUndefined();
    expect(() => source.getKey(length)).toThrow(RangeError);
    length++;
    expect(source.getLength()).toBe(1_000_000);
    expect(source.getItem(1_000_000)).toBeUndefined();
    expect(source.getIndex("1000000")).toBeUndefined();
    expect(reads).toBe(before);
    source.insert(1_000_000, 1);
    expect(source.getIndex("1000000")).toBe(1_000_000);
    expect(source.getKey(1_000_000)).toBe("1000000");
});

test("indexed changes publish one checked batch, and a mismatch resets before throwing", () => {
    const { ids, source } = blockStore(5);
    const batches: DataSourceMutationBatch[] = [];
    source.subscribe((batch) => batches.push(batch));
    ids.splice(1, 1, "x", "y");
    ids.splice(2, 0, ...ids.splice(0, 1));
    source.batch(() => {
        source.remove(1);
        source.insert(1, 2);
        source.move(0, 2);
        source.update(0, 2, "preserve");
    });
    expect(batches).toHaveLength(1);
    expect(batches[0]).toMatchObject({ length: 6, previousLength: 5, previousRevision: 0, revision: 1 });
    expect(batches[0].operations.map((op) => op.type)).toEqual(["splice", "move", "update"]);
    source.batch(() => {});
    expect(batches).toHaveLength(1);

    ids.pop();
    expect(() => source.batch(() => {})).toThrow(RangeError);
    expect(() => source.update(5, 1, "preserve")).toThrow(RangeError);
    expect(batches.slice(1).map((batch) => [batch.previousLength, batch.length, batch.operations])).toEqual([
        [6, 5, [{ type: "reset" }]],
        [5, 5, [{ type: "reset" }]],
    ]);
    ids.push("z");
    source.reset();
    expect(source.getLength()).toBe(6);

    const keyed = createDataSource({
        getItem: (i: number) => ids[i],
        getKey: (i) => String(ids[i]),
        getLength: () => ids.length,
    });
    expect(keyed.getIndex("z")).toBe(5);
    expect(keyed.getIndex("missing")).toBeUndefined();
});

test("Markdown-style edits keep measurements, the anchor and pinned blocks", () => {
    const { counts, ids, loaded, source } = blockStore(1000);
    const viewport = new Viewport<{ id: string; text: string }>();
    const inputs = {
        alwaysRender: { keys: ["b900"] },
        dataSource: source,
        drawDistance: 0,
        estimatedItemSize: 50,
        initialScrollOffset: 5005,
        maintainVisibleContentPosition: true,
    };
    viewport.update({ height: 200, inputs });
    const detach = source.subscribe((edit) => viewport.mutate(source, edit));
    const frame = viewport.frame;
    viewport.update({ frame, measurements: frame.rows.map((row) => [row, 60]) });
    const visible = viewport.frame.rows.find((row) => row.key === "b101")!;
    const offset = visible.top - viewport.scroll;
    const total = viewport.frame.total;

    loaded.set("b101", { id: "b101", text: "typed" });
    counts.items = 0;
    source.update(101, 1, "preserve");
    expect(viewport.frame.rows.find((row) => row.key === "b101")?.item?.text).toBe("typed");
    expect(viewport.frame.total).toBe(total);
    expect(counts.items).toBe(1);

    ids.splice(10, 0, "n1", "n2");
    source.insert(10, 2);
    const moved = viewport.frame.rows.find((row) => row.key === "b101")!;
    expect(moved.index).toBe(103);
    expect(moved.top - viewport.scroll).toBe(offset);
    expect(viewport.frame.rows.some((row) => row.key === "b900" && row.index === 902)).toBe(true);
    detach();
});

test("the last fixed row stays in place when its size changes before the viewport", () => {
    const viewport = new Viewport<number>();
    const data = Array.from({ length: 40 }, (_, i) => i);
    const render = (size: number, height: number, footer = 0) =>
        viewport.update({
            height,
            inputs: {
                data,
                estimatedItemSize: size,
                footer,
                getFixedItemSize: () => size,
                keyExtractor: String,
                maintainVisibleContentPosition: true,
            },
        });
    render(300, 300);
    viewport.update({ observed: 39 * 300 });
    render(180, 300);
    // The old viewport cannot reach the row yet.
    expect(viewport.scroll).toBe(6900);
    // Android reports the clamp rounded to a pixel.
    viewport.update({ observed: 6900.19 });
    render(180, 180);
    expect(viewport.scroll).toBe(39 * 180);
    // Only the host's new size continues the resize, not a footer that makes more room.
    render(300, 300);
    viewport.update({ observed: 39 * 300 });
    render(180, 300);
    render(180, 300, 200);
    expect(viewport.scroll).toBe(6900);
    // Neither does it after the reader has moved, even back to the same offset.
    viewport.update({ observed: 6500 });
    viewport.update({ observed: 6900 });
    render(180, 170, 200);
    expect(viewport.scroll).toBe(6900);
    // Once placed, the end follows the viewport as usual.
    viewport.update({ observed: 6000 });
    render(180, 170);
    expect(viewport.scroll).toBe(6000);
});

test("rows deleted at the end do not move the list when the viewport shrinks later", () => {
    const viewport = new Viewport<number>();
    const all = Array.from({ length: 100 }, (_, i) => i);
    const fewer = all.slice(0, 98);
    const getFixedItemSize = () => 50;
    const render = (data: number[], height: number) =>
        viewport.update({
            height,
            inputs: {
                data,
                estimatedItemSize: 50,
                getFixedItemSize,
                keyExtractor: String,
                maintainVisibleContentPosition: { data: true },
            },
        });
    render(all, 300);
    viewport.update({ observed: 4700 });
    render(fewer, 300);
    expect(viewport.scroll).toBe(4600);
    render(fewer, 200);
    expect(viewport.scroll).toBe(4600);
});

test.each(["array", "source"])("refreshing fixed sizes keeps the rows on screen in place (%s)", (kind) => {
    const length = 2_000;
    // Tall section headers that the shared estimate does not describe.
    const sizeAt = (row: number, line: number) => (row % 50 ? line : 120);
    const data = Array.from({ length }, (_, i) => i);
    const source = createDataSource({ getItem: (index) => index, getKey: String, getLength: () => length });
    const viewport = new Viewport<number>();
    const render = (line: number, extra: Partial<ListInputs<number>> = {}) =>
        viewport.update({
            height: 400,
            inputs: {
                ...(kind === "array" ? { data, keyExtractor: String } : { dataSource: source }),
                estimatedItemSize: 20,
                estimateFromRows: "visible",
                extraData: line,
                getFixedItemSize: (row) => sizeAt(row, line),
                ...extra,
            },
        });
    const visible = () => {
        const top = viewport.scroll - viewport.leading;
        const row = viewport.frame.rows.find(({ index }) => index === viewport.start)!;
        return [row.index, Math.round((row.top - top) * 1000) / 1000];
    };
    render(20);
    viewport.update({ target: { index: 1_010, viewOffset: 0 } });
    expect(visible()).toEqual([1_010, 0]);
    viewport.update({ observed: viewport.scroll + 5 });
    expect(visible()).toEqual([1_010, -5]);
    // A parent that renders again with an inline callback changes no size.
    render(20);
    render(20);
    expect(visible()).toEqual([1_010, -5]);
    // Every row grows, including the ones above the viewport.
    render(27);
    expect(visible()).toEqual([1_010, -5]);
    // Turning size stabilization off keeps the raw offset.
    const { scroll } = viewport;
    render(20, { maintainVisibleContentPosition: { size: false } });
    expect(viewport.scroll).toBe(scroll);
});

test("refreshing fixed sizes does not count as new data near the start", () => {
    const viewport = new Viewport<number>();
    const data = Array.from({ length: 100 }, (_, i) => i);
    const render = (size: number) =>
        viewport.update({
            height: 200,
            inputs: {
                data,
                getFixedItemSize: () => size,
                keyExtractor: String,
                maintainVisibleContentPosition: { autoscrollToTopThreshold: 100, data: true },
            },
        });
    render(20);
    viewport.update({ observed: 50 });
    render(30);
    expect(viewport.animate).toBeUndefined();
});

test.each([
    ["the start", {}, 0],
    ["the middle", { initialScrollIndex: 5_000 }, 5_000],
    ["the end", { initialScrollAtEnd: true }, 9_995],
])("fixed rows opened at %s correct a poor size hint without another read", (_, initial, first) => {
    const read = (sizeAt: (index: number) => number, estimatedItemSize: number) => {
        const reads = new Set<number>();
        const source = createDataSource({
            getItem: (index) => {
                reads.add(index);
                return index;
            },
            getKey: String,
            getLength: () => 10_000,
        });
        const viewport = new Viewport<number>();
        viewport.update({
            height: 200,
            inputs: {
                ...initial,
                dataSource: source,
                drawDistance: 0,
                estimatedItemSize,
                estimateFromRows: "visible",
                getFixedItemSize: (_item, index) => sizeAt(index),
            },
        });
        return { reads: [...reads].sort((a, b) => a - b), viewport };
    };
    const exact = read(() => 40, 40);
    const learned = read(() => 40, 21);
    expect(learned.viewport.geometry.total).toBe(400_000);
    expect(learned.viewport.scroll).toBe(first * 40);
    expect(learned.viewport.frame.rows.map((row) => row.index)).toEqual(
        exact.viewport.frame.rows.map((row) => row.index),
    );
    // Opening at the end with a short hint reads the ten rows it expects to fill the window. Learning adds none.
    expect(learned.reads.length).toBeLessThanOrEqual(Math.ceil(200 / 21));
    // One tall row beside short rows says little about the rest, so the hint stays.
    const mixed = read((index) => (index % 5 === 2 ? 150 : 10), 60);
    expect(mixed.viewport.geometry.estimate).toBe(60);
});
