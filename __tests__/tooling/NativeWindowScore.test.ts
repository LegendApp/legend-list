import { describe, expect, it } from "bun:test";
import { check } from "../../scripts/experimental/native-window/score.js";

const quiet = {
    after: 0,
    callbacks: 0,
    distance: 250,
    frames: 190,
    growth: 32,
    invalid: 0,
    js: 0,
    jump: 0,
    last: 1260,
    misses: 0,
    mode: "quiet",
    restored: true,
    rn: 145,
    suppress: true,
    travel: 1260,
    windows: 15,
};
const observer = { ...quiet, callbacks: 145, js: 145, mode: "observer", restored: false, suppress: false };
const fallback = { ...observer, callbacks: 0, distance: 0, mode: "fallback", windows: 0 };

describe("native render window device checks", () => {
    it("allows React Native to receive a scroll without delivering it to the list", () => {
        expect(check(quiet)).toEqual([]);
        expect(check({ ...quiet, rn: 0 })).toEqual([]);
        expect(check(observer)).toEqual([]);
        expect(check(fallback)).toEqual([]);
    });

    it("rejects the JS-only scroll path in both adapter cases", () => {
        expect(check({ ...fallback, mode: "quiet" })).toEqual([
            "window distance",
            "window delivery",
            "suppression",
            "JS delivery",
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
});
