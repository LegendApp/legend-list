import { describe, expect, it } from "bun:test";
import { check } from "../../scripts/experimental/native-window/score.js";

const landed = (js: number, suppress: boolean) =>
    [80000, 112000, 20000].map((y) => ({ at: y, gap: 0, js, mounted: 12, settle: 90, suppress, windows: 1, y }));
const quiet = {
    after: 0,
    callbacks: 0,
    distance: 250,
    frames: 190,
    growth: 32,
    invalid: 0,
    js: 0,
    jump: 0,
    jumps: landed(0, true),
    landingFrames: 15,
    landingMisses: 0,
    last: 1260,
    misses: 0,
    mode: "quiet",
    restored: true,
    rn: 145,
    suppress: true,
    travel: 1260,
    windows: 15,
};
const observer = {
    ...quiet,
    callbacks: 145,
    js: 145,
    jumps: landed(1, false),
    mode: "observer",
    restored: false,
    suppress: false,
};
const fallback = { ...observer, callbacks: 0, distance: 0, mode: "fallback", windows: 0 };

describe("native render window device checks", () => {
    it("allows React Native to receive a scroll without delivering it to the list", () => {
        expect(check(quiet)).toEqual([]);
        expect(check({ ...quiet, rn: 0 })).toEqual([]);
        expect(check(observer)).toEqual([]);
        expect(check(fallback)).toEqual([]);
    });

    it("rejects a measured landing that paints the background or misses the draw sample", () => {
        expect(check({ ...quiet, landingMisses: 1 })).toEqual(["blank during measured jump"]);
        expect(check({ ...observer, landingFrames: 0 })).toEqual(["blank during measured jump"]);
    });

    it("rejects a direct jump that exposed the background before settling", () => {
        const scored = (frames: number, misses: number) => ({
            ...quiet,
            jumps: quiet.jumps.map((jump) => ({ ...jump, frames, misses })),
        });
        expect(check(scored(4, 0))).toEqual([]);
        expect(check(scored(4, 1))).toEqual(["raw jump coverage"]);
        expect(check(scored(0, 0))).toEqual(["raw jump coverage"]);
    });

    it("scores the last command in a batch without accepting events for the superseded target", () => {
        const android = { ...observer, android: true, arm: "rewrite" };
        const jump = { ...observer.jumps[0], at: 64000, superseded: 0, y: 64000 };
        expect(check(android)).toEqual(["raw jumps missing"]);
        expect(check({ ...android, jumps: [...observer.jumps, jump] })).toEqual([]);
        expect(check({ ...android, jumps: [...observer.jumps, { ...jump, superseded: 1 }] })).toEqual([
            "superseded jump delivered",
        ]);
        expect(check({ ...android, jumps: [...observer.jumps, { ...jump, at: 100000 }] })).toEqual([
            "raw jump position",
        ]);
    });

    it("rejects the JS-only scroll path in both adapter cases", () => {
        expect(check({ ...fallback, mode: "quiet" })).toEqual([
            "window distance",
            "window delivery",
            "suppression",
            "JS delivery",
            "raw jump listener",
        ]);
        expect(check({ ...observer, distance: 0, windows: 0 })).toEqual(["window distance", "window delivery"]);
    });

    it("rejects missing callback samples, gaps, no travel and an uncorrected measurement", () => {
        expect(check({ ...observer, callbacks: 0 })).toEqual(["callbacks"]);
        expect(check({ ...observer, last: 1200 })).toEqual(["final scroll sample"]);
        expect(check({ ...observer, invalid: 1 })).toEqual(["bad window geometry"]);
        expect(check({ ...quiet, growth: 0 })).toEqual(["predecessor did not grow"]);
        expect(check({ ...quiet, restored: false })).toEqual(["suppression"]);
        expect(check({ ...fallback, misses: 1 })).toEqual(["blank frames"]);
        expect(check({ ...fallback, travel: 0 })).toEqual(["no sustained motion"]);
        expect(check({ ...quiet, after: 32 })).toEqual(["measured landing"]);
        expect(check({ ...observer, jump: Number.NaN })).toEqual(["measured landing"]);
    });

    it("rejects raw host jumps that stay blank, move, or change listener state", () => {
        // Device memory walk at d363434e1: no rows mounted and an empty viewport at rest.
        const blank = quiet.jumps.map((j) => ({ ...j, gap: 600, mounted: 0, settle: undefined, windows: 0 }));
        expect(check({ ...quiet, jumps: blank })).toEqual(["raw jump stale", "raw jump mounting"]);
        const late = quiet.jumps.map((j, i) => (i === 2 ? { ...j, gap: 120 } : j));
        expect(check({ ...quiet, jumps: late })).toEqual(["raw jump stale"]);
        expect(check({ ...quiet, jumps: landed(1, true) })).toEqual(["raw jump listener"]);
        expect(check({ ...quiet, jumps: landed(0, false) })).toEqual(["raw jump listener"]);
        expect(check({ ...fallback, jumps: landed(0, false) })).toEqual(["raw jump listener"]);
        expect(check({ ...observer, jumps: observer.jumps.map((j) => ({ ...j, at: j.y - 300 })) })).toEqual([
            "raw jump position",
        ]);
        expect(check({ ...observer, jumps: undefined })).toEqual(["raw jumps missing"]);
        expect(check({ ...observer, jumps: [] })).toEqual(["raw jumps missing"]);
        expect(check({ ...fallback, jumpError: "Error: No active probe" })).toEqual([
            "raw jump: Error: No active probe",
        ]);
    });
});
