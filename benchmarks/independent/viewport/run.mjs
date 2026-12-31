import { createRequire } from "node:module";
import { gzipSync } from "node:zlib";

const require = createRequire(import.meta.url);
const esbuild = createRequire(require.resolve("tsup"))("esbuild");
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || "playwright");
const browser = await chromium.launch({ channel: "chrome" });
const pages = new Map();
const median = (values) => values.sort((a, b) => a - b)[values.length >> 1];
const arms = {
    v4: { BASE: true },
    rebuild: {},
    transaction: { BATCH: true },
    incremental: { INCREMENTAL: true },
    combined: { BATCH: true, INCREMENTAL: true },
    uniform: { UNIFORM: true },
    uniformIncremental: { UNIFORM: true, INCREMENTAL: true },
    reserved: { BATCH: true, INCREMENTAL: true, RESERVE: true },
    fixedReserved: { BATCH: true, INCREMENTAL: true, RESERVE: true, UNIFORM: true },
};

async function bundle(file, options) {
    const define = { __DEV__: "false", "process.env.NODE_ENV": '"production"' };
    for (const flag of ["BASE", "BATCH", "INCREMENTAL", "RESERVE", "UNIFORM"]) define[flag] = String(!!options[flag]);
    const output = await esbuild.build({
        alias: { react: "./example/node_modules/react", "react-dom": "./example/node_modules/react-dom" },
        entryPoints: [`benchmarks/independent/viewport/${file}`],
        define, bundle: true, write: false, format: "iife", target: "es2020", globalName: "lab", minify: true,
    });
    return output.outputFiles[0];
}

try {
    console.log(browser.version());
    for (const [name, options] of Object.entries(arms)) {
        const { contents } = await bundle(options.BASE ? "../../../src/experimental/Viewport.ts" : "engine.ts", options);
        console.log(name, contents.length, gzipSync(contents, { level: 9 }).length);
        const page = await browser.newPage();
        page.on("pageerror", (error) => console.error(error.message));
        await page.addScriptTag({ content: (await bundle("fixture.tsx", options)).text });
        await page.evaluate((uniform) => { lab.verify(); if (!uniform) lab.batch(); }, options.UNIFORM);
        if (process.argv.includes("--verify")) {
            const counts = await page.evaluate((uniform) => {
                const { changes, volume, built } = lab.run(true, true);
                return { changes, volume, built, writes: uniform ? undefined : lab.batch().writes };
            }, options.UNIFORM);
            console.log(name, JSON.stringify(counts));
        }
        pages.set(name, page);
    }
    const names = Object.keys(arms);
    if (!process.argv.includes("--verify")) {
        for (const order of [names, [...names].reverse()]) {
            for (const name of order) {
                const page = pages.get(name);
                await page.bringToFront();
                const results = await page.evaluate(({ UNIFORM }) => {
                    const sample = () => {
                        const out = { core: lab.run(false), react: lab.run(true) };
                        if (!UNIFORM) out.batch = lab.batch();
                        return out;
                    };
                    sample();
                    sample();
                    return Array.from({ length: 7 }, sample);
                }, arms[name]);
                const row = results[0];
                for (const key of Object.keys(row)) {
                    row[key].elapsed = +median(results.map((r) => r[key].elapsed)).toFixed(2);
                }
                console.log(name, JSON.stringify(row));
            }
        }
    }
} finally {
    await browser.close();
}
