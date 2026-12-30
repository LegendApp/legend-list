// Run with bun benchmarks/independent/structural-edits.ts. Time source notification
// through the viewport update, excluding document edits, React and host layout.
import assert from "node:assert/strict";
import { createDataSource } from "../../src/data-source";
import { Viewport } from "../../src/experimental/Viewport";

function replay(measured: number, active: number) {
    const ids = Array.from({ length: 20_000 }, (_, i) => String(i));
    let reads = 0;
    const source = createDataSource({
        getItem: (i) => ids[i],
        getKey: (i) => {
            reads++;
            return ids[i];
        },
        getLength: () => ids.length,
    });
    const view = new Viewport<string>();
    view.update({
        height: 820,
        inputs: { dataSource: source, estimatedItemSize: 120, maintainVisibleContentPosition: true },
    });
    source.subscribe((batch) => view.mutate(source, batch));
    for (let i = 0; i < measured; i++) view.geometry.measure(i, 80 + (i % 5) * 20, ids[i]);
    view.update({ target: { index: active } });
    const top = view.scroll;
    const at = active + 1;
    const samples = new Map<string, number[]>();
    let maxKeyReads = 0;
    for (let round = 0; round < 16; round++) {
        function time(op: string, notify: () => void) {
            reads = 0;
            const start = performance.now();
            notify();
            const ms = performance.now() - start;
            maxKeyReads = Math.max(maxKeyReads, reads);
            assert.equal(view.scroll, top);
            assert.equal(view.geometry.total, ids.length * 120);
            // A split shifts even the last cached block. Its height and position must follow its key.
            const last = measured - 1 + (op === "split" ? 1 : 0);
            assert.equal(view.geometry.known(last), 160);
            assert.equal(view.geometry.offset(last), (last + 1) * 120 - 160);
            for (let i = active; i <= at + 1; i++) {
                assert.equal(view.geometry.known(i), ids[i] === "new" ? undefined : 80 + (Number(ids[i]) % 5) * 20);
                assert.equal(view.frame.rows.find((row) => row.index === i)?.key, ids[i]);
            }
            if (round >= 4) {
                if (!samples.has(op)) samples.set(op, []);
                samples.get(op)!.push(ms);
            }
        }
        const preserve = () => source.update(active, 1, "preserve");
        time("text", preserve);
        ids.splice(at, 0, "new");
        time("split", () =>
            source.batch(() => {
                preserve();
                source.insert(at);
            }),
        );
        ids.splice(at, 1);
        time("join", () =>
            source.batch(() => {
                preserve();
                source.remove(at);
            }),
        );
        for (let i = 0; i < 2; i++) {
            [ids[at], ids[at + 1]] = [ids[at + 1], ids[at]];
            time("move", () =>
                source.batch(() => {
                    source.move(at, at + 1);
                    source.update(at, 2, "preserve");
                }),
            );
        }
    }
    assert.ok(maxKeyReads <= 64, `One edit read ${maxKeyReads} keys`);
    const medianMs = Object.fromEntries(
        Array.from(samples, ([op, times]) => {
            times.sort((a, b) => a - b);
            const mid = times.length / 2;
            return [op, Number(((times[mid - 1] + times[mid]) / 2).toFixed(3))];
        }),
    );
    console.log(JSON.stringify({ active, maxKeyReads, measured, medianMs }));
}

for (const measured of [1000, 10000]) {
    for (const active of [10, measured / 2, measured - 15]) replay(measured, active);
}
