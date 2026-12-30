// Run each case in a fresh process so the post-GC delta excludes earlier trees.
import { heapStats } from "bun:jsc";
import assert from "node:assert/strict";
import { createDataSource } from "../../src/data-source";
import { Geometry } from "../../src/experimental/Geometry";

const pattern = process.argv[2] ?? "10";
const stride = Number(pattern);
const length = 1_000_000;
let reads = 0;
const dataSource = createDataSource({
    getItem: (index) => {
        reads++;
        return index;
    },
    getKey: String,
    getLength: () => length,
});
const geometry = new Geometry({ dataSource, estimatedItemSize: 120 });
const clusters = pattern === "clusters";
assert(clusters || (Number.isInteger(stride) && stride > 0));
const count = clusters ? 10_000 : Math.min(100_000, Math.ceil(length / stride));
Bun.gc(true);
const before = heapStats();
const start = performance.now();
let expected = length * 120;
for (let i = 0; i < count; i++) {
    const index = clusters ? ((Math.floor(i / 20) * 7919) % 500) * 2000 + (i % 20) : i * stride;
    const size = 80 + (i % 5) * 20;
    expected += size - 120;
    geometry.measure(index, size, String(index));
}
const elapsed = performance.now() - start;
Bun.gc(true);
const after = heapStats();
assert.equal(geometry.total, expected);
assert.equal(reads, 0);
for (let i = 0; i < length; i += 997) assert.equal(geometry.at(geometry.offset(i)), i);
console.log(
    JSON.stringify({
        count,
        elapsed,
        heap: after.heapSize - before.heapSize,
        objects: after.objectCount - before.objectCount,
        pattern,
        reads,
    }),
);
