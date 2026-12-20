import { observeDataSource } from "@/core/DataSourceObserver";
import { DataSourceAdapter } from "@/core/IndexedData";
import { createDataSource } from "@/data-source";
import { Viewport } from "@/experimental/Viewport";
import type { DataSourceMutationBatch } from "@/types.base";
import { expect, test } from "bun:test";

const options = { keyExtractor: String };

test("collection edits publish one consistent batch to the existing runtime and the rewrite", () => {
    const initial = [0, 1, 2, 3];
    const source = createDataSource(initial, options);
    const batches: DataSourceMutationBatch[] = [];
    const stop = observeDataSource(
        new DataSourceAdapter(source),
        (batch, reason) => {
            expect(reason).toBeUndefined();
            batches.push(batch);
        },
        initial.length,
        0,
    );
    const viewport = new Viewport<number>();
    viewport.update({ height: 200, inputs: { dataSource: source, estimatedItemSize: 10 } });
    const detach = source.subscribe((edit) => viewport.mutate(source, edit));
    source.batch(() => {
        source.prepend([-1]);
        source.batch(() => {
            source.move(1, 3, 2);
            source.append(4);
        });
        source.remove(0);
        source.splice(1, 1, 5, 6);
        source.update(0, 2, "preserve");
    });
    expect(initial).toEqual([0, 1, 2, 3]);
    expect(viewport.frame.rows.map((row) => row.item)).toEqual([2, 5, 6, 0, 1, 4]);
    expect(batches).toHaveLength(1);
    expect(batches[0]).toMatchObject({ length: 6, previousLength: 4, previousRevision: 0, revision: 1 });
    expect(batches[0].operations.map((op) => op.type)).toEqual([
        "splice",
        "move",
        "splice",
        "splice",
        "splice",
        "update",
    ]);
    source.move(3, 0, 2);
    expect(viewport.frame.rows.map((row) => row.item)).toEqual([0, 1, 2, 5, 6, 4]);
    source.update(3, 7);
    expect(batches[2].operations).toEqual([{ deleteCount: 1, index: 3, insertCount: 1, type: "splice" }]);
    detach();
    source.batch(() => {
        source.remove(0);
        source.replace([1]);
        source.append(2);
    });
    expect(batches[3].operations).toEqual([{ type: "reset" }]);
    expect(source.getIndex("2")).toBe(1);
    expect(source.getIndex("7")).toBeUndefined();
    expect(viewport.frame.total).toBe(60);
    stop();
    source.append(3);
    expect(batches).toHaveLength(4);
});

test("invalid edits do not corrupt the collection or leave a batch open", () => {
    const source = createDataSource([1, 2, 3], options);
    for (const edit of [
        () => source.move(1, 2, 2),
        () => source.move(-1, 0),
        () => source.remove(2, 2),
        () => source.splice(1.5, 0, 4),
        () => source.update(3, 4),
    ])
        expect(edit).toThrow(RangeError);
    source.batch(() => {
        source.move(0, 0);
        source.prepend([]);
        source.remove(2, 0);
    });
    expect(source.getRevision()).toBe(0);
    expect(() =>
        source.batch(() => {
            source.append(4);
            throw new Error("interrupted");
        }),
    ).toThrow("interrupted");
    expect(source.getRevision()).toBe(1);
    source.append(5);
    expect(source.getRevision()).toBe(2);
    expect(Array.from({ length: source.getLength() }, (_, i) => source.getItem(i))).toEqual([1, 2, 3, 4, 5]);
});

test("content edits touch only mounted matches and leave the measured layout and pending destination intact", () => {
    let keys = 0;
    const dataSource = createDataSource(
        Array.from({ length: 10000 }, (_, id) => ({ id, text: "" })),
        {
            keyExtractor(item) {
                keys++;
                return String(item.id);
            },
        },
    );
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
    dataSource.update(100, { id: 100, text: "offscreen" }, "preserve");
    expect(viewport.frame).toBe(prepared);
    dataSource.batch(() => {
        dataSource.update(first.index, { id: first.index, text: "visible" }, "preserve");
        dataSource.update(last.index, { id: last.index, text: "destination" }, "preserve");
    });
    expect(viewport.frame.rows[0].item?.text).toBe("visible");
    expect(viewport.frame.rows.at(-1)?.item?.text).toBe("destination");
    expect(viewport.frame.rows[1]).toBe(prepared.rows[1]);
    expect(viewport.frame.total).toBe(prepared.total);
    expect(viewport.generation).toBe(prepared.generation);
    expect(keys).toBe(6);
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
    dataSource.applyChanges([{ count: 1, index: 2, layout: "preserve", type: "update" }]);
    detach();
    expect(view.released.get("2")).toMatchObject({ slot, type: "photo" });
    expect(view.geometry.known(2)).toBe(50);
    expect(view.update({ observed: 100 }).rows.find((row) => row.index === 2)).toMatchObject({ slot, type: "photo" });
});

test("a replacement searches once for the first surviving visible key", () => {
    let reads = 0;
    const rows = Array.from({ length: 10000 }, (_, i) => i);
    const source = createDataSource(rows, {
        keyExtractor(item) {
            reads++;
            return String(item);
        },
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
    source.replace(next);
    expect(view.positionAtIndex(9000) - view.scroll).toBe(95);
    expect(reads).toBeLessThan(rows.length + 50);
    detach();
});

test("a replacement or missed edit finds the anchor again before applying later batches", () => {
    const source = createDataSource(
        Array.from({ length: 100 }, (_, i) => i),
        options,
    );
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
    source.replace(Array.from({ length: 100 }, (_, i) => i - 2));
    expect(viewport.scroll).toBe(605);
    stop();
    source.prepend([-4, -3]);
    const detach = attach();
    source.update(0, -4, "preserve");
    expect(viewport.scroll).toBe(705);
    source.batch(() => {
        source.remove(0, 2);
        source.move(12, 5);
        source.update(5, 10, "preserve");
    });
    expect(viewport.scroll).toBe(255);
    expect(viewport.frame.rows.find((row) => row.top === 250)?.item).toBe(10);
    detach();
});

test("pins keys from a source without getIndex and scans its keys once across scrolls", () => {
    const collection = createDataSource(
        Array.from({ length: 1000 }, (_, i) => i),
        options,
    );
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

test("an options-only collection starts empty and supports every edit", () => {
    type Line = { id: string; text: string };
    const lines = createDataSource<Line>({ keyExtractor: (line) => line.id });
    const batches: DataSourceMutationBatch[] = [];
    lines.subscribe((batch) => batches.push(batch));
    expect(lines.getLength()).toBe(0);
    lines.batch(() => {
        lines.append({ id: "b", text: "" });
        lines.prepend([{ id: "a", text: "" }]);
        lines.splice(2, 0, { id: "c", text: "" });
    });
    lines.move(0, 2);
    lines.update(0, { id: "b", text: "edited" }, "preserve");
    lines.remove(1);
    expect(batches.map((batch) => batch.length)).toEqual([3, 3, 3, 2]);
    expect(lines.getItem(0)).toEqual({ id: "b", text: "edited" });
    expect(lines.getIndex("a")).toBe(1);
    lines.replace([]);
    expect(lines.getLength()).toBe(0);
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
    source.applyChanges([{ deleteCount: 0, index: 1_000_000, insertCount: 1, type: "splice" }]);
    expect(source.getIndex("1000000")).toBe(1_000_000);
    expect(source.getKey(1_000_000)).toBe("1000000");
});

test("indexed changes publish one checked batch, and a mismatch resets before throwing", () => {
    const { ids, source } = blockStore(5);
    const batches: DataSourceMutationBatch[] = [];
    source.subscribe((batch) => batches.push(batch));
    ids.splice(1, 1, "x", "y");
    [ids[0], ids[3]] = [ids[3], ids[0]];
    source.batch(() => {
        source.applyChanges([{ deleteCount: 1, index: 1, insertCount: 2, type: "splice" }]);
        source.applyChanges([
            { count: 1, from: 0, to: 2, type: "move" },
            { count: 2, index: 0, layout: "preserve", type: "update" },
        ]);
    });
    expect(batches).toHaveLength(1);
    expect(batches[0]).toMatchObject({ length: 6, previousLength: 5, previousRevision: 0, revision: 1 });
    expect(batches[0].operations.map((op) => op.type)).toEqual(["splice", "move", "update"]);
    source.applyChanges([]);
    expect(batches).toHaveLength(1);

    ids.pop();
    expect(() => source.applyChanges([])).toThrow(RangeError);
    expect(() => source.applyChanges([{ count: 1, index: 5, layout: "preserve", type: "update" }])).toThrow(RangeError);
    expect(batches.slice(1).map((batch) => [batch.previousLength, batch.length, batch.operations])).toEqual([
        [6, 5, [{ type: "reset" }]],
        [5, 5, [{ type: "reset" }]],
    ]);
    ids.push("z");
    source.applyChanges([{ type: "reset" }]);
    expect(source.getLength()).toBe(6);

    const keyed = createDataSource({
        getItem: (i: number) => ids[i],
        getLength: () => ids.length,
        keyExtractor: String,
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
    source.applyChanges([{ count: 1, index: 101, layout: "preserve", type: "update" }]);
    expect(viewport.frame.rows.find((row) => row.key === "b101")?.item?.text).toBe("typed");
    expect(viewport.frame.total).toBe(total);
    expect(counts.items).toBe(1);

    ids.splice(10, 0, "n1", "n2");
    source.applyChanges([{ deleteCount: 0, index: 10, insertCount: 2, type: "splice" }]);
    const moved = viewport.frame.rows.find((row) => row.key === "b101")!;
    expect(moved.index).toBe(103);
    expect(moved.top - viewport.scroll).toBe(offset);
    expect(viewport.frame.rows.some((row) => row.key === "b900" && row.index === 902)).toBe(true);
    detach();
});
