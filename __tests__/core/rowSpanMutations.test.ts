import { expect, it } from "bun:test";
import { RowLayoutStore } from "../../src/core/RowLayoutStore";

function grid(spans: number[]) {
    return new RowLayoutStore({ estimatedSize: 10, length: spans.length, numColumns: 3, spans });
}

it("preserves existing and default spans across all small splice shapes", () => {
    const initial = [1, 1, 3, 2, 1];
    for (let index = 0; index <= initial.length; index++) {
        for (let deleted = 0; deleted <= initial.length - index; deleted++) {
            for (let inserted = 0; inserted <= 6; inserted++) {
                const store = grid(initial);
                store.splice(index, deleted, inserted);
                expect(Array.from(store.spans!)).toEqual([
                    ...initial.slice(0, index),
                    ...Array(inserted).fill(1),
                    ...initial.slice(index + deleted),
                ]);
            }
        }
    }
});

it("preserves order when moving span ranges in either direction", () => {
    const initial = [1, 1, 3, 2, 1];
    for (let from = 0; from <= initial.length; from++) {
        for (let count = 0; count <= initial.length - from; count++) {
            for (let to = 0; to <= initial.length - count; to++) {
                const store = grid(initial);
                const remaining = initial.filter((_, index) => index < from || index >= from + count);
                store.move(from, to, count);
                expect(Array.from(store.spans!)).toEqual([
                    ...remaining.slice(0, to),
                    ...initial.slice(from, from + count),
                    ...remaining.slice(to),
                ]);
            }
        }
    }
});
