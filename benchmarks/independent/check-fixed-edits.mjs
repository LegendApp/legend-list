// Score the independent browser benchmark offline. Each edit stage performs 12 changes.
import { readFileSync } from "node:fs";

const [file, arm = "rewrite"] = process.argv.slice(2);
const { samples, rounds } = JSON.parse(readFileSync(file, "utf8"));
if (!Number.isInteger(rounds) || !rounds) throw Error("No measured rounds");
for (const mode of ["fixed", "grid"]) {
    for (const stage of ["prepend", "append", "update"]) {
        const rows = samples.filter((s) => s.arm === arm && s.mode === mode && s.stage === stage);
        const ids = new Set(rows.map((s) => s.round));
        if (ids.size !== rounds || rows.length !== rounds) throw Error("Incomplete " + [arm, mode, stage].join(" "));
        for (const { sizes, mounted, misses, round } of rows) {
            if (!(mounted > 0 && Number.isInteger(sizes) && sizes >= 0 && misses === 0)) {
                throw Error("Invalid measurement or coverage miss");
            }
            // Allow four full passes over mounted rows per change. The reference needs at most three.
            const budget = 12 * 4 * mounted;
            const pass = sizes <= budget;
            console.log(pass ? "PASS" : "FAIL", arm, mode, stage, round, sizes, "size calls, limit", budget);
            if (!pass) process.exitCode = 1;
        }
    }
}
