import { expect, test } from "bun:test";
import { checkTranscript } from "../../benchmarks/independent/check-transcript.mjs";
import { score } from "../../benchmarks/independent/check-work.mjs";

function fixture(memory) {
    const samples = [];
    for (const mode of ["fixed", "dynamic", "collection", "grid"]) {
        for (const round of [1, 2]) {
            for (const arm of ["rewrite", "base"]) {
                const add = (stage, row) => samples.push({ stage, mode, round, arm, ...row });
                add("mount", { commit: 7, mounted: 22, renders: 22, misses: 0 });
                add("scroll", { cpu: 250, frames: Array(60).fill(16), misses: 0, mounted: 22, renders: 236 });
                add("warm", { retained: 3100000 });
                add("long", { cpu: 950, moves: 240, mounted: 62, renders: 4800, late: 0, retained: 7800000 });
                add("repeat", { cpu: 950, moves: 256, mounted: 62, renders: 5128, late: 0, retained: 7990000 });
                add("sparse", { moves: 48, late: 0 });
                add("dispose", { alive: false, mounted: 0, retained: 3200000 });
            }
        }
    }
    return {
        samples,
        rounds: 2,
        windows: memory ? 256 : undefined,
        first: (stage) => samples.find((row) => row.stage === stage),
    };
}

test("browser scoring rejects missing or duplicated stages and detects incomplete coverage", () => {
    const input = fixture(false);
    expect(score(input)).toEqual([]);
    input.first("scroll").misses = 1;
    expect(score(input)).toEqual(["fixed round 1 scroll coverage"]);
    input.samples.push(input.first("mount"));
    expect(() => score(input)).toThrow("expected one");
    input.samples.pop();
    input.samples.shift();
    expect(() => score(input)).toThrow("expected one");
});

test("a slow launch must repeat across both orders, excess row work fails immediately", () => {
    const input = fixture(false);
    input.first("mount").commit = 25;
    expect(score(input)).toEqual([]);
    for (const row of input.samples)
        if (row.stage === "mount" && row.arm === "rewrite" && row.mode === "fixed") row.commit = 25;
    input.first("scroll").renders = 301;
    expect(score(input)).toEqual(["fixed round 1 scroll work", "fixed mount slower in every pair"]);
});

test("a quiet repeat still fails for growth or a retained list after disposal", () => {
    const input = fixture(true);
    expect(score(input)).toEqual([]);
    input.first("repeat").retained += 524288;
    input.first("dispose").alive = true;
    expect(score(input)).toEqual(["fixed round 1 repeat growth", "fixed round 1 disposal"]);
});

test("distant browser jumps must hit both viewport edges on the first frame", () => {
    const input = fixture(true);
    const jumps = input.first("sparse");
    jumps.late = 14;
    expect(score(input)).toEqual(["fixed round 1 sparse coverage"]);
    jumps.late = 0;
    jumps.moves = 34;
    expect(score(input)).toEqual(["fixed round 1 sparse coverage"]);
});

test("the transcript stays pinned when the window shrinks, even when the sidebar does not", () => {
    const end = { contentLength: 32669, end: 314, length: 315, owners: ["Chat"], scroll: 32165, scrollLength: 504, step: "end" };
    const resized = { ...end, contentLength: 32698, end: 313, scroll: 32194, scrollLength: 364, step: "end resize 1000x560" };
    const steps = [end, { ...resized, owners: ["SidebarList"] }, resized];
    expect(checkTranscript({ steps })).toEqual(["end resize 1000x560 last visible 313, expected 314, gap 140.0 pt"]);
    resized.end = 314;
    resized.scroll = 32332.5;
    expect(checkTranscript({ steps })).toEqual([]);
    expect(() => checkTranscript({ steps: [end] })).toThrow("Missing transcript shrink");
});
