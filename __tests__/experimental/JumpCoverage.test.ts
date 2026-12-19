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
