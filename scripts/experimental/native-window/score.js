export function check(row) {
    if (row.error) return [row.error];
    const failures = [];
    const quiet = row.mode === "quiet";
    const fallback = row.mode === "fallback";
    if (!(row.frames >= 3 && row.travel >= 600)) failures.push("no sustained motion");
    if (row.misses !== 0) failures.push("blank frames");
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
    return failures;
}
