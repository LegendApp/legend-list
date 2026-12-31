// Run with Bun against the web Viewport. This counts work, not renderer time.

import { Viewport } from "@/experimental/Viewport";
import assert from "node:assert/strict";

const data = Array.from({ length: 10000 }, (_, i) => i);
const margin = 400;
const height = 600;
const pitch = 50;

class SectionWindow extends Viewport<number> {
    override scrollWithin(offset: number, observed = false) {
        const { headers, geometry, frame, leading } = this;
        const first = frame.rows[0];
        const last = headers?.last;
        const local = offset - leading;
        if (
            observed &&
            this.drawLimit === Infinity &&
            !this.split &&
            !this.landing &&
            !this.fling &&
            headers &&
            first &&
            last &&
            Math.abs(offset - this.scroll) < margin &&
            offset >= 0 &&
            offset <= this.endOffset &&
            (first.index === 0 || first.top <= local - margin) &&
            (last.index === geometry.length - 1 || last.top + geometry.size(last.index) >= local + height + margin) &&
            headers.indices[headers.at(geometry, local)] === this.activeStickyIndex
        ) {
            this.scroll = offset;
            this.overlap = -1;
            return true;
        }
        return super.scrollWithin(offset, observed);
    }
}

function trace(Engine: typeof Viewport<number>, extra: number, interval: number) {
    const view = new Engine();
    view.drawLimit = Infinity;
    const stickyHeaderIndices = data.filter((i) => i % interval === 0);
    view.update({
        height,
        inputs: {
            data,
            drawDistance: margin + extra,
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

for (const interval of [5, 20, 100]) {
    for (const extra of [0, pitch, 2 * pitch, margin / 3]) {
        console.log({
            base: trace(Viewport, extra, interval),
            extra,
            interval,
            reuse: trace(SectionWindow, extra, interval),
        });
    }
}
