import { Viewport } from "@/experimental/Viewport";
import { describe, expect, test } from "bun:test";
import { verify } from "../../scripts/experimental/ios/coverage";

// The iOS fallback moved 606 pt before Fabric extended the row window.
// Keep the timings in ms, relative to the refresh at which the gap was sampled.
function frame(t: number, y: number, lastRow: number) {
    const rows = [[9975, y, y + 80]];
    for (let i = Math.floor(y / 80); i <= lastRow; i++) {
        rows.push([i, i * 80, (i + 1) * 80]);
    }
    return { height: 600, rows, t, y };
}

function replay(correction: number, omitHeader = false) {
    const prior = frame(-70, 798050, 9987);
    const gap = frame(-2, 798656 + 1 / 3, 9987);
    const recovered = frame(correction, gap.y, 9995);
    if (omitHeader) recovered.rows.shift();
    const landing = frame(400, 799400, 9999);
    verify(
        { samples: [prior, gap, recovered, landing], ticks: [-60, 0, 16, 410] },
        { activeStickyIndex: 9975, scroll: 799400 },
        799400,
    );
}

describe("iOS animated jump coverage", () => {
    test("rejects one missed refresh even when the final landing is exact", () => {
        expect(() => replay(1.7)).toThrow("uncovered 799040");
    });

    test("accepts a commit that catches up before the refresh", () => {
        replay(-1);
    });

    test("requires the active header even when ordinary rows cover the viewport", () => {
        expect(() => replay(-1, true)).toThrow("header 9975");
    });
});

test.each([1, -1])("iOS fallback covers a late commit during motion in direction %i", (direction) => {
    const list = new Viewport<number>();
    const inputs = {
        data: Array.from({ length: 10_000 }, (_, i) => i),
        drawDistance: 250,
        estimatedItemSize: 80,
        getFixedItemSize: () => 80,
        ios: true,
        native: true,
        recycleItems: true,
    };
    list.drawLimit = Infinity;
    list.update({ height: 600, inputs });
    const before = direction > 0 ? 798050 : 1360;
    list.update({ target: { offset: before - direction * 120 } });
    list.fling = true;
    const during = list.update({ observed: before }).rows;
    const edge = before + direction * 607;
    expect(during[0].top).toBeLessThanOrEqual(edge);
    expect(during.at(-1)!.top + 80).toBeGreaterThanOrEqual(edge + 600);
    // Recycled rows may stay mounted outside the requested range.
    expect(list.endBuffered - list.startBuffered + 1).toBeLessThanOrEqual(24);
    list.fling = false;
    list.update({ observed: before - direction * 1200 });
    expect(list.endBuffered - list.startBuffered + 1).toBeLessThanOrEqual(15);
});
