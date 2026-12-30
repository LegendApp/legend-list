export function check(row) {
    if (row.error) return [row.error];
    const failures = [];
    const quiet = row.mode === "quiet";
    const fallback = row.mode === "fallback";
    const replace = row.android && row.arm === "rewrite" && !fallback;
    if (!(row.frames >= 3 && row.travel >= 600)) failures.push("no sustained motion");
    if (row.misses !== 0) failures.push("blank frames");
    if (!(row.landingFrames > 0 && row.landingMisses === 0)) failures.push("blank during measured jump");
    if (row.distance !== (fallback ? 0 : 250)) failures.push("window distance");
    if (fallback ? row.windows !== 0 : !(row.windows > 0)) failures.push("window delivery");
    if (row.invalid !== 0) failures.push("bad window geometry");
    if (row.suppress !== quiet || row.restored !== quiet) failures.push("suppression");
    if (quiet ? row.js !== 0 : !(row.js > 0 && row.rn >= row.js)) failures.push("JS delivery");
    if (row.mode === "observer" ? !(row.callbacks > 0 && row.callbacks <= row.js) : row.callbacks !== 0)
        failures.push("callbacks");
    if (row.mode === "observer" && !(Math.abs(row.last - row.travel) <= 1)) failures.push("final scroll sample");
    if (!(Math.abs(row.growth - 32) <= 1)) failures.push("predecessor did not grow");
    if (!(Math.abs(row.jump) <= 1 && Math.abs(row.after) <= 1)) failures.push("measured landing");
    if (row.jumpError) failures.push("raw jump: " + row.jumpError);
    else if (row.jumps?.length !== (replace ? 4 : 3)) failures.push("raw jumps missing");
    else {
        const failed = (label, test) => row.jumps.some(test) && failures.push(label);
        if (replace && row.jumps[3].superseded !== 0) failures.push("superseded jump delivered");
        failed("raw jump position", (j) => !(Math.abs(j.at - j.y) <= 1));
        failed("raw jump coverage", (j) => j.frames !== undefined && !(j.frames > 0 && j.misses === 0));
        failed("raw jump stale", (j) => !(j.gap <= 1 && j.settle >= 0));
        failed("raw jump mounting", (j) => !(j.mounted > 0));
        // Quiet lists must stay detached: the probe itself may not attach an observer.
        failed("raw jump listener", (j) => quiet ? j.js !== 0 || !j.suppress : !(j.js > 0) || j.suppress);
    }
    return failures;
}
