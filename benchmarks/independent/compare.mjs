// Read a completed Chrome result, native progress log or raw accessibility snapshot.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { base, memoryStages } from "./build.mjs";

const median = (values) => {
    const mid = values.length >> 1;
    return (values[mid] + values[(values.length - 1) >> 1]) / 2;
};

function samples(path) {
    const text = readFileSync(path, "utf8").trim();
    const data = text.startsWith("{") ? JSON.parse(text) : undefined;
    if (data?.samples) {
        assert.equal(data.base, base);
        if (data.windows) {
            for (const sample of data.samples) {
                sample.retainedKiB = sample.retained / 1024;
                sample.misses = sample.late;
            }
            return { platform: "memory", pairs: data.rounds, modes: data.phases, samples: data.samples };
        }
        for (const sample of data.samples) {
            sample.event = sample.frames.reduce((a, b) => a + b, 0);
            if (sample.stage === "scroll") assert.equal(sample.frames.length, 60);
        }
        return {
            platform: "chrome",
            pairs: data.rounds,
            modes: data.phases,
            mountOnly: data.mountOnly === true,
            samples: data.samples,
        };
    }
    const nodes = data?.data?.nodes;
    const lines = nodes
        ? [
              ...new Set(
                  nodes.flatMap((node) => [node.label, node.name, node.value, node.contentDescription]).filter(Boolean),
              ),
          ]
        : text.split("\n");
    const completed = lines.join("\n").match(/PASS (ios|android|macos) (\d+) pairs ([\w ]+)(\(mount only\))?/);
    assert.ok(completed, "Missing PASS result");
    const [, platform, count, modes, mountOnly] = completed;
    const samples = [];
    for (const line of lines) {
        if (nodes) {
            const record = line.match(/^sample (\w+) (\w+) (\[.*\])$/);
            if (!record) continue;
            const [, mode, stage, values] = record;
            JSON.parse(values).forEach((tuple, i) => {
                assert.equal(tuple.length, 8);
                for (const [index, arm] of ["base", "rewrite"].entries()) {
                    const [ms, frames, cpu, boundaries] = tuple.slice(index * 4);
                    assert.ok(ms > 0 && frames > 0);
                    samples.push({
                        mode,
                        stage,
                        arm,
                        round: i + 1,
                        elapsed: ms / 10,
                        event: frames / 10,
                        cpu: cpu < 0 ? undefined : cpu / 10,
                        boundaries,
                    });
                }
            });
        } else {
            const raw = line.match(/(\{"arm":.*\})$/);
            if (!raw) continue;
            const { arm, mode, results, round } = JSON.parse(raw[1]);
            if (round > 0)
                for (const r of results)
                    samples.push({
                        arm,
                        mode,
                        round,
                        stage: r.stage,
                        cpu: r.work,
                        commit: r.commit,
                        elapsed: r.ms,
                        event: r.frames.reduce((a, b) => a + b, 0),
                        boundaries: r.boundaries,
                    });
        }
    }
    return { platform, pairs: Number(count), modes: modes.trim().split(" "), mountOnly: !!mountOnly, samples };
}

// Exact two-sided sign interval for the median paired difference.
function interval(values) {
    const n = values.length;
    let probability = 2 ** -n;
    let tail = probability;
    let k = 0;
    while (tail <= 0.025) {
        probability *= (n - k) / (k + 1);
        k++;
        tail += probability;
    }
    return k ? [values[k - 1], values[n - k]] : null;
}
function summarize({ platform, pairs, modes, mountOnly, samples }) {
    assert.ok(Number.isInteger(pairs) && pairs > 0, "Missing measured pairs");
    assert.equal(new Set(modes).size, modes.length, "Repeated mode");
    const stages = mountOnly ? ["mount"] : ["mount", "seek", "scroll", "prepend"];
    if (samples.some((s) => s.stage === "paced")) stages.push("paced");
    if (platform === "chrome" && !mountOnly) stages.push("append", "update");
    const stagesFor = (mode) => platform === "memory" ? memoryStages(mode) : stages;
    const count = modes.reduce((n, mode) => n + stagesFor(mode).length, 0);
    assert.equal(samples.length, count * pairs * 2, "Incomplete run");
    const rows = [];
    for (const mode of modes)
        for (const stage of stagesFor(mode)) {
            const entries = samples.filter((s) => s.mode === mode && s.stage === stage);
            const arm = (name) => {
                const records = entries.filter((s) => s.arm === name).sort((a, b) => a.round - b.round);
                assert.equal(records.length, pairs);
                records.forEach((s, i) => assert.equal(s.round, i + 1));
                return records;
            };
            const ref = arm("base"),
                candidate = arm("rewrite");
            const row = { mode, stage };
            const sorted = (v) => v.sort((a, b) => a - b);
            for (const key of ["cpu", "event", "commit", "frameSpan", "task", "elapsed", "script", "layout", "style", "retainedKiB"]) {
                if (entries.every((s) => s[key] == null)) continue;
                assert.ok(
                    entries.every((s) => Number.isFinite(s[key]) && s[key] >= 0),
                    key,
                );
                const before = median(sorted(ref.map((s) => s[key])));
                const after = median(sorted(candidate.map((s) => s[key])));
                const diff = sorted(candidate.map((s, i) => s[key] - ref[i][key]));
                row[key] = { before, after, delta: median(diff), ci: interval(diff) };
            }
            for (const key of ["boundaries", "misses", "renders", "keys"]) {
                if (entries.some((s) => s[key] != null))
                    row[key] = [ref, candidate].map((items) => items.reduce((sum, s) => sum + s[key], 0));
            }
            if (platform === "chrome" && stage === "scroll") {
                row.frames = [ref, candidate].map((arm) => {
                    const times = sorted(arm.flatMap((s) => s.frames));
                    return {
                        count: times.length,
                        p95: times[Math.ceil(0.95 * times.length) - 1],
                        max: times.at(-1),
                        over25: times.filter((time) => time > 25).length,
                    };
                });
            }
            rows.push(row);
        }
    return { platform, pairs, rows };
}
const reports = process.argv.slice(2).map((path) => summarize(samples(path)));
assert.ok(reports.length, "Pass result file paths");
if (process.env.JSON_OUTPUT) console.log(JSON.stringify(reports));
else
    for (const { platform, pairs, rows } of reports) {
        const key = process.env.METRIC || (platform === "memory" ? "retainedKiB" : platform === "ios" ? "event" : "cpu");
        console.log(
            platform,
            pairs,
            "pairs",
            key,
            key === "retainedKiB" ? "KiB" : "ms",
            "· reference / rewrite · paired change [95% interval] · boundary counts or frame misses",
        );
        if (key === "commit" || key === "frameSpan")
            assert.ok(
                rows.some((r) => r[key]),
                "Missing direct mount measurements",
            );
        for (const r of rows) {
            if ((key === "commit" || key === "frameSpan") && r.stage !== "mount") continue;
            assert.ok(r[key], `${key} is unavailable for ${platform} ${r.mode} ${r.stage}`);
            const { before, after, delta, ci } = r[key];
            const counts = r.boundaries ?? r.misses;
            console.log(
                r.mode,
                r.stage,
                before.toFixed(1),
                after.toFixed(1),
                delta.toFixed(1),
                ci?.map((n) => n.toFixed(1)).join("…") ?? "",
                counts?.join("/") ?? "",
            );
        }
    }
