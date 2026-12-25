export const count = 10000;
export const end = count * 80 - 600;

function check(frame) {
    const { y, height, rows } = frame;
    if (height !== 600) throw Error("unexpected viewport " + height);
    if (y < 0 || y > end) return; // UIKit overscroll
    const header = Math.floor(y / 2000) * 25;
    const top = Math.min(y, (header + 24) * 80);
    if (!rows.some(([id, start]) => id === header && Math.abs(start - top) < 0.6))
        throw Error("header " + header + " missing or displaced at " + y);
    let edge = y;
    for (const [, start, bottom] of rows.sort((a, b) => a[1] - b[1])) {
        if (start > edge + 0.5) throw Error("uncovered " + edge + " to " + start);
        edge = Math.max(edge, bottom);
    }
    if (edge < y + height - 0.5) throw Error("uncovered " + edge + " to " + (y + height));
}

export function verify({ samples, ticks }, state, target) {
    let index = -1;
    const positions = new Set();
    for (const tick of ticks) {
        while (samples[index + 1]?.t < tick) index++;
        if (index < 0) continue;
        try {
            check(samples[index]);
        } catch (error) {
            const { y, rows } = samples[index];
            throw Error(error.message + " at y=" + y + " rows=" + rows.map(([id]) => id).join(","));
        }
        positions.add(samples[index].y);
    }
    if (positions.size < 3) throw Error("no sampled motion");
    const last = samples.at(-1);
    check(last);
    if (Math.abs(state.scroll - last.y) >= 1 || state.activeStickyIndex !== Math.floor(last.y / 2000) * 25)
        throw Error("native and JS disagree at " + last.y);
    if (target !== undefined && Math.abs(last.y - target) >= 1)
        throw Error("expected " + target + " landed at " + last.y);
    if (target === undefined && state.activeStickyIndex < 4025) throw Error("did not cross header 4025");
}
