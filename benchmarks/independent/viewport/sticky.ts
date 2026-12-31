// Run with Bun against the web Viewport. This counts work, not renderer time.

import { Viewport } from "@/experimental/Viewport";
import assert from "node:assert/strict";

const data = Array.from({ length: 10000 }, (_, i) => i);
const margin = 400;
const height = 600;
const pitch = 50;

function trace(interval: number) {
    const view = new Viewport<number>();
    view.drawLimit = Infinity;
    const stickyHeaderIndices = data.filter((i) => i % interval === 0);
    view.update({
        height,
        inputs: {
            data,
            drawDistance: margin,
            estimatedItemSize: pitch,
            getFixedItemSize: () => pitch,
            recycleItems: true,
            stickyHeaderIndices,
        },
    });
    let changes = 0,
        volume = 0,
        peak = 0;
    const steps = Array.from({ length: 600 }, (_, i) => 10000 + (i < 300 ? i : 600 - i) * 12);
    for (const observed of [...steps, 0, 499400, 250000, 300, 0]) {
        const before = view.frame;
        const { rows } = view.update({ observed });
        if (view.frame !== before) changes++;
        volume += rows.length;
        peak = Math.max(peak, rows.length);
        const expected = Math.floor(observed / pitch / interval) * interval;
        assert.equal(view.activeStickyIndex, expected);
        assert.deepEqual(
            rows.filter((r) => r.sticky).map((r) => r.index),
            [expected],
        );
        const indices = new Set(rows.map((r) => r.index));
        assert.equal(indices.size, rows.length);
        assert.equal(new Set(rows.map((r) => r.slot)).size, rows.length);
        const start = Math.max(0, Math.floor((observed - margin) / pitch));
        const end = Math.min(data.length, Math.ceil((observed + height + margin) / pitch));
        for (let i = start; i < end; i++) assert.ok(indices.has(i), `missing ${i} at ${observed}`);
    }
    return { changes, mean: +(volume / (steps.length + 5)).toFixed(1), peak };
}

for (const interval of [5, 20, 100]) console.log({ interval, ...trace(interval) });
