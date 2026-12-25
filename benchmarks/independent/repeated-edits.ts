// Run with bun benchmarks/independent/repeated-edits.ts. Long edit sessions over 10,000 measured rows.
import assert from "node:assert/strict";
import { createDataSource } from "../../src/data-source";
import { Viewport } from "../../src/experimental/Viewport";

function session(name: string, pick: (n: number) => number, count = 4000) {
    const ids = Array.from({ length: 20_000 }, (_, i) => String(i));
    const source = createDataSource({ getItem: (i) => ids[i], getKey: (i) => ids[i], getLength: () => ids.length });
    const view = new Viewport<string>();
    view.update({
        height: 820,
        inputs: { dataSource: source, estimatedItemSize: 120, maintainVisibleContentPosition: true },
    });
    source.subscribe((batch) => view.mutate(source, batch));
    const sizes = new Map<string, number>();
    const measure = (i: number) => {
        const size = 80 + (Number(ids[i].replace("n", "")) % 5) * 20;
        sizes.set(ids[i], size);
        view.geometry.measure(i, size, ids[i]);
    };
    for (let i = 0; i < 10_000; i++) measure(i);
    view.update({ target: { index: 5000 } });
    const times: number[] = [];
    for (let n = 0; n < count; n++) {
        const at = pick(n);
        const op = n % 4;
        if (op === 0) ids.splice(at, 0, `n${n}`);
        else if (op === 1) sizes.delete(ids.splice(at, 1)[0]);
        else if (op === 2) [ids[at], ids[at + 1]] = [ids[at + 1], ids[at]];
        else sizes.delete(ids[at]);
        const start = performance.now();
        if (op === 0) source.insert(at);
        else if (op === 1) source.remove(at);
        else if (op === 2) source.move(at, at + 1);
        else source.update(at);
        // Include the first layout read and one fresh measurement after the edit.
        view.geometry.offset(9000);
        times.push(performance.now() - start);
        measure(at);
    }
    let top = 0;
    for (let i = 0; i < ids.length; i++) {
        assert.equal(view.geometry.offset(i), top);
        assert.equal(view.geometry.known(i), sizes.get(ids[i]));
        top += sizes.get(ids[i]) ?? 120;
    }
    times.splice(0, 100);
    times.sort((a, b) => a - b);
    const at = (q: number) => Number(times[Math.floor((times.length - 1) * q)].toFixed(3));
    const mean = Number((times.reduce((a, b) => a + b, 0) / times.length).toFixed(3));
    console.log(JSON.stringify({ max: at(1), mean, median: at(0.5), name, p99: at(0.99) }));
}

session("one cursor", () => 5000);
session("moving cursor", (n) => 4000 + (n >> 2));
session("scattered", (n) => (n * 7919) % 9990);
