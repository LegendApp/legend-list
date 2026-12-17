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
