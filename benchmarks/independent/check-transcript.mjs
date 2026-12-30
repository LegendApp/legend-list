// Score the transcript only. A sidebar can keep its first row when the window shrinks.
import { readFileSync } from "node:fs";

export function checkTranscript({ steps }) {
    const failures = [];
    let previous;
    let shrank = false;
    const pinned = (s) =>
        s.end === s.length - 1 && Math.abs(s.contentLength - s.scroll - s.scrollLength) <= 2;
    for (const row of steps) {
        if (!row.owners?.includes("Chat")) continue;
        if (row.step.startsWith("end resize ")) {
            if (!previous || !pinned(previous)) throw Error("Expected a pinned transcript before " + row.step);
            if (row.scrollLength < previous.scrollLength) shrank = true;
            if (!pinned(row)) {
                const gap = row.contentLength - row.scroll - row.scrollLength;
                failures.push(`${row.step} last visible ${row.end}, expected ${row.length - 1}, gap ${gap.toFixed(1)} pt`);
            }
        }
        previous = row;
    }
    if (!shrank) throw Error("Missing transcript shrink at end");
    return failures;
}

if (import.meta.main) {
    const failures = checkTranscript(JSON.parse(readFileSync(process.argv[2], "utf8")));
    for (const failure of failures) console.error("FAIL", failure);
    if (failures.length) process.exitCode = 1;
    else console.log("PASS transcript resize at end");
}
