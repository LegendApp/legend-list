import { Viewport } from "@/experimental/Viewport";
import { describe, expect, test } from "bun:test";

// Android nested walk with an onScroll observer, so rows follow JS scroll samples.
// The fixture issues one direct scrollTo of 170 dp per JS frame on a 600 dp list of 150 dp rows.
// A native frame can draw the next offset before the commit for the current sample mounts.
// Device recordings showed 60..160 dp bottom bands on 1..3 of ~42 frames.
const H = 600,
    ROW = 150,
    STEP = 170,
    STEPS = 40,
    N = 300;

function walk(lag: number, direction: 1 | -1, synchronous = true) {
    const v = new Viewport<number>();
    // The walk starts after the first paint widened the buffer.
    v.drawLimit = Infinity;
    v.update({
        height: H,
        inputs: {
            data: Array.from({ length: N }, (_, i) => i),
            drawDistance: 250,
            estimatedItemSize: ROW,
            getFixedItemSize: () => ROW,
            keyExtractor: String,
            native: true,
            recycleItems: true,
            synchronous,
        },
    });
    // Settle at the start of the walk already moving in its direction.
    const origin = direction > 0 ? 0 : N * ROW - H - 3 * STEP;
    if (direction < 0) for (let k = 3; k >= 0; k--) v.update({ observed: origin + k * STEP });
    const frames = [v.frame];
    let publishes = 0;
    const gaps: [number, number][] = [];
    for (let i = 1; i <= STEPS; i++) {
        const y = origin + direction * i * STEP;
        const before = v.frame;
        const next = v.update({ observed: y });
        if (next !== before) publishes++;
        frames.push(next);
        // The native frame at y shows the window committed for the sample `lag` steps earlier.
        const shown = frames[Math.max(0, frames.length - 1 - lag)];
        const bottom = Math.max(...shown.rows.map((r) => r.top + ROW));
        const top = Math.min(...shown.rows.map((r) => r.top));
        const gap = Math.max(0, y + H - bottom, top - y);
        if (gap > 0.5) gaps.push([i, Math.round(gap)]);
    }
    const mounted = Math.max(...frames.slice(1).map((f) => f.rows.length));
    return { gaps, mounted, publishes };
}

test("a measured Android fling stays covered between commits without the native adapter", () => {
    // Release recording at 2.625 px/dp. The viewport crossed row 14 with 69 px
    // of background below row 22. Approximate the 60 Hz motion from row
    // tops, interpolating a sample in each of the two longer intervals.
    const offsets = [0, 120, 204, 295, 380, 467, 554, 641, 724, 804, 886, 970, 1052];
    const view = new Viewport<number>();
    view.drawLimit = Infinity;
    view.update({
        height: H,
        inputs: {
            data: Array.from({ length: 2000 }, (_, i) => i),
            drawDistance: 250,
            estimatedItemSize: 64,
            keyExtractor: String,
            maintainVisibleContentPosition: true,
            native: true,
            recycleItems: true,
        },
    });
    const bottoms: number[] = [];
    const gaps: number[] = [];
    for (const y of offsets) {
        // The native compositor can present two more offsets while Fabric
        // measures and commits a replacement for the previous scroll event.
        if (bottoms.length >= 2 && bottoms[bottoms.length - 2] < y + H) gaps.push(y);
        const frame = view.update({ observed: y });
        const measured = view.update({
            frame,
            measurements: frame.rows.map((row) => [row, row.index % 2 ? 76 : 52]),
        });
        const last = measured.rows[measured.rows.length - 1];
        bottoms.push(last.top + view.geometry.size(last.index));
        expect(measured.rows.length).toBeLessThanOrEqual(24);
    }
    expect(gaps).toEqual([]);
});

describe.each([1, -1] as const)("Android observed direct walk in direction %i", (direction) => {
    test("also covers a late commit when no native controller is installed", () => {
        const { gaps, mounted, publishes } = walk(2, direction, false);
        expect(gaps).toEqual([]);
        expect(publishes).toBeLessThanOrEqual(STEPS / 2 + 1);
        expect(mounted).toBeLessThanOrEqual(10);
    });

    test("covers each native offset with the window for the previous sample", () => {
        expect(walk(1, direction).gaps).toEqual([]);
    });

    test("covers each native offset when the commit lands one native step late", () => {
        const { gaps, mounted, publishes } = walk(2, direction);
        expect(gaps).toEqual([]);
        // Retained windows still span two steps, so commits stay at about one per two samples.
        expect(publishes).toBeLessThanOrEqual(STEPS / 2 + 1);
        expect(mounted).toBeLessThanOrEqual(10);
    });
});
