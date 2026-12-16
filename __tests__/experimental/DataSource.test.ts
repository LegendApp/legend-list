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
    const detach = source.subscribe(({ operations }) => viewport.mutate(source, operations));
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
