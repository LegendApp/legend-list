// Run from the package root under the host's exclusive benchmark gate.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { cpus, loadavg } from "node:os";
import { join, resolve } from "node:path";
import { candidate } from "../../example-web/tests/experimental-bundle.mjs";

import { base, esbuild, production, reference, sha, verify } from "./build.mjs";

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || "playwright");
const rounds = Number(process.env.PAIRS ?? 6);
const modes = (process.env.MODES ?? "fixed,dynamic,grid,collection").split(",");
const outfile = process.argv[2];
assert.ok(outfile && Number.isInteger(rounds) && rounds > 0, "Pass a path for the raw measurements");
async function build(arm) {
    const entry = arm === "base" ? join(directory, "src/react.ts") : candidate();
    const { outputFiles, metafile } = await esbuild.build({
        ...production,
        entryPoints: ["benchmarks/independent/browser.tsx"],
        format: "iife",
        globalName: "fixture",
        alias: {
            "@legendapp/list/react": entry,
            react: resolve("example/node_modules/react"),
            "react-dom": resolve("example/node_modules/react-dom"),
        },
    });
    verify(metafile, directory, false, arm);
    return outputFiles[0].text;
}

const git = (...args) => execFileSync("git", args, { encoding: "utf8" }).trim();
const { directory, dispose } = reference();
let browser;
const results = {
    base,
    head: git("rev-parse", "HEAD"),
    dirty: git("status", "--short", "src/experimental", "src/data-source.ts"),
    phases: modes,
    rounds,
    mountOnly: process.env.MOUNT_ONLY === "1",
    cpu: cpus()[0].model,

    started: new Date(),
    sha256: {},
    samples: [],
};
try {
    browser = await chromium.launch({ channel: "chrome" });
    results.browser = browser.version();
    const page = await browser.newPage({ viewport: { width: 800, height: 800 } });
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("Performance.enable");
    const browserSession = await browser.newBrowserCDPSession();
    async function stats() {
        const { metrics } = await cdp.send("Performance.getMetrics");
        const { processInfo } = await browserSession.send("SystemInfo.getProcessInfo");
        const renderers = processInfo.filter((p) => p.type === "renderer");
        assert.ok(renderers.length, "Cannot read renderer CPU");
        return {
            ...Object.fromEntries(metrics.map(({ name, value }) => [name, value])),
            cpu: renderers.reduce((total, r) => total + r.cpuTime, 0),
            pids: renderers.map((r) => r.id).sort(),
        };
    }
    const code = {};
    for (const arm of ["base", "rewrite"]) {
        code[arm] = await build(arm);
        results.sha256[arm] = sha(code[arm]);
    }
    for (let round = 0; round <= rounds; round++) {
        for (const arm of round % 2 ? ["base", "rewrite"] : ["rewrite", "base"]) {
            for (const mode of modes) {
                await page.goto("about:blank");
                await page.setContent(
                    "<!doctype html><style>body{margin:0}*{box-sizing:border-box}</style><main></main>",
                );
                await page.addScriptTag({ content: code[arm] });
                await page.evaluate((m) => fixture.bench.prepare(m), mode);
                await cdp.send("HeapProfiler.collectGarbage");
                const stages = results.mountOnly
                    ? ["mount"]
                    : ["mount", "scroll", "seek", "prepend", "append", "update"];
                for (const stage of stages) {
                    const before = await stats();
                    const sample = await page.evaluate((s) => fixture.bench.measure(s), stage);
                    const after = await stats();
                    assert.deepEqual(errors, []);
                    assert.deepEqual(after.pids, before.pids, "Renderer changed during sample");
                    const delta = (key) => 1000 * (after[key] - before[key]);
                    const record = {
                        round,
                        arm,
                        mode,
                        stage,
                        load: loadavg()[0],
                        cpu: delta("cpu"),
                        task: delta("TaskDuration"),
                        script: delta("ScriptDuration"),
                        layout: delta("LayoutDuration"),
                        style: delta("RecalcStyleDuration"),
                        ...sample,
                    };
                    if (round) results.samples.push(record);
                    console.log(
                        round,
                        arm,
                        mode,
                        stage,
                        record.cpu.toFixed(2),
                        record.task.toFixed(2),
                        "ms",
                        sample.renders,
                        "renders",
                        sample.keys,
                        "keys",
                        sample.misses,
                        "misses",
                    );
                }
                await page.evaluate(() => fixture.bench.clear());
            }
            if (round) writeFileSync(outfile, JSON.stringify(results));
        }
    }
} finally {
    dispose();
    await browser?.close();
}
