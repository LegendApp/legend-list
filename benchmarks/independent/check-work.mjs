// Offline limits for the standard browser fixtures. See docs/experimental-regressions.md.
import { readFileSync } from "node:fs";

export function score({ samples, rounds, windows }) {
    if (!Number.isInteger(rounds) || rounds < 1) throw Error("Missing measured rounds");
    const memory = windows !== undefined;
    if (memory && windows !== 256) throw Error("Use the standard 256-window memory fixture");
    const modes = memory ? ["fixed", "dynamic", "collection"] : ["fixed", "dynamic", "grid", "collection"];
    const failures = [];
    for (const mode of modes) {
        const slower = new Map();
        for (let round = 1; round <= rounds; round++) {
            const label = mode + " round " + round;
            const check = (ok, reason) => {
                if (!ok) failures.push(label + " " + reason);
            };
            const read = (stage, arm = "rewrite") => {
                const rows = samples.filter(
                    (s) => s.arm === arm && s.mode === mode && s.stage === stage && s.round === round,
                );
                if (rows.length !== 1) throw Error(label + " expected one " + arm + " " + stage);
                return rows[0];
            };
            const compare = (stage, key, floor) => {
                const a = read(stage, "base")[key];
                const b = read(stage)[key];
                if (![a, b].every((n) => Number.isFinite(n) && n > 0)) throw Error(label + " invalid " + key);
                if (b > a * 1.25 + floor) slower.set(stage, (slower.get(stage) ?? 0) + 1);
            };
            const mount = read("mount");
            const limit = mode === "grid" ? 48 : 32;
            check(
                mount.mounted > 0 && mount.mounted <= limit && mount.renders >= mount.mounted && mount.renders <= limit,
                "mount work",
            );
            if (!memory) {
                compare("mount", "commit", 4);
                const scroll = read("scroll");
                check(mount.misses === 0 && scroll.misses === 0 && scroll.frames.length === 60, "scroll coverage");
                check(
                    scroll.mounted > 0 &&
                        scroll.mounted <= limit &&
                        scroll.renders > 0 &&
                        scroll.renders <= (mode === "grid" ? 420 : 300),
                    "scroll work",
                );
                compare("scroll", "cpu", 20);
                continue;
            }
            for (const stage of ["long", "repeat"]) {
                const row = read(stage);
                check(row.moves === (stage === "long" ? 240 : 256) && row.late === 0, stage + " coverage");
                check(
                    row.mounted > 0 && row.mounted <= 80 && row.renders > 0 && row.renders <= row.moves * 24,
                    stage + " work",
                );
                compare(stage, "cpu", 20);
            }
            // The last 14 jumps cross 2^24 CSS pixels, where transformed rows can lose hit tests.
            const sparse = read("sparse");
            check(sparse.moves === 48 && sparse.late === 0, "sparse coverage");
            const heap = (stage) => {
                const bytes = read(stage).retained;
                if (!Number.isInteger(bytes) || bytes <= 0) throw Error(label + " invalid retained heap at " + stage);
                return bytes;
            };
            check(heap("repeat") - heap("long") <= 512 * 1024, "repeat growth");
            check(
                heap("dispose") - heap("warm") <= 1024 * 1024 &&
                    read("dispose").alive === false &&
                    read("dispose").mounted === 0,
                "disposal",
            );
        }
        for (const [stage, count] of slower) {
            if (count === rounds && rounds >= 2) failures.push(mode + " " + stage + " slower in every pair");
        }
    }
    return failures;
}

if (import.meta.main) {
    const failures = score(JSON.parse(readFileSync(process.argv[2], "utf8")));
    for (const failure of failures) console.error("FAIL", failure);
    if (failures.length) process.exitCode = 1;
    else console.log("PASS browser work limits");
}
