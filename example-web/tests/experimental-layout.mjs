// Replay the native harness's seeded operations against a real browser layout.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { candidate, checkGraph } from "./experimental-bundle.mjs";

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || "playwright");
const require = createRequire(import.meta.url);
const esbuild = createRequire(require.resolve("tsup"))("esbuild");
const reference = process.argv.includes("--reference");
const built = process.argv.includes("--package");
const seed = Number(process.env.LL_FUZZ_SEED ?? process.env.LL_FUZZ_FIRST_SEED ?? 1);
const count = Number(process.env.LL_FUZZ_SEED ? 1 : (process.env.LL_FUZZ_SEEDS ?? 24));
const steps = Number(process.env.LL_FUZZ_STEPS ?? 24);
const replay = process.env.LL_FUZZ_REPLAY && JSON.parse(process.env.LL_FUZZ_REPLAY);

const temporary = mkdtempSync(join(tmpdir(), "list-layout-"));
const browser = await chromium.launch({ channel: "chrome" });
try {
    let entry = built ? resolve("scripts/experimental/dist/react.mjs") : candidate();
    if (reference) {
        const archive = execFileSync(
            "git",
            ["archive", "005fa3f192b7684fc5e377013b9134bccd7ddabc", "src", "tsconfig.json"],
            { maxBuffer: 5000000 },
        );
        execFileSync("tar", ["-xf", "-", "-C", temporary], { input: archive });
        entry = join(temporary, "src/react.ts");
    }
    const { outputFiles, metafile } = await esbuild.build({
        bundle: true,
        minify: true,
        write: false,
        metafile: true,
        define: { __DEV__: "false", "process.env.NODE_ENV": '"production"' },
        alias: { react: resolve("example/node_modules/react"), "react-dom": resolve("example/node_modules/react-dom") },
        stdin: {
            resolveDir: process.cwd(),
            loader: "tsx",
            contents: `
            import * as React from "react";
            import {createRoot} from "react-dom/client";
            import {runLayout} from "./benchmarks/independent/layout";
            import {LegendList} from ${JSON.stringify(entry)};
            window.layout = options => runLayout(options, config => {
                const {fixedSizes,initialCount,keyboard,platform,...props} = config;
                const root = createRoot(document.getElementById("root"));
                const ref = React.createRef();
                const node = () => ref.current.getScrollableNode();
                const keyExtractor = item => String(item.id);
                const renderItem = ({item}) => <div data-row={item.id} style={{height:item.size}}>{item.id}</div>;
                return {
                    list: () => ref.current,
                    close: () => root.unmount(),
                    limit: () => Math.max(0,node().scrollHeight - node().clientHeight),
                    offset: () => node().scrollTop,
                    scroll(to) { node().scrollTop = to; },
                    measure() {
                        const start = node().getBoundingClientRect().top;
                        return Array.from(node().querySelectorAll("[data-row]"), item => {
                            const {top,bottom} = item.getBoundingClientRect();
                            return { id:Number(item.dataset.row),top:top-start,bottom:bottom-start };
                        });
                    },
                    resize(item) {
                        const row = node().querySelector('[data-row="' + item.id + '"]');
                        if (row) row.style.height = item.size + "px";
                    },
                    render(data,height) {
                        root.render(<LegendList {...props} data={data} ref={ref} style={{height,width:320}}
                          keyExtractor={keyExtractor} getFixedItemSize={fixedSizes ? item => item.size : undefined} renderItem={renderItem} />);
                    }
                };
            });
        `,
        },
    });
    if (!reference && !built) checkGraph(metafile, false, false);
    const page = await browser.newPage();
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.setContent('<div id="root"></div>');
    await page.addScriptTag({ content: outputFiles[0].text });
    for (let n = seed; n < seed + count; n++) {
        const failed = await page.evaluate((options) => window.layout(options), { seed: n, steps, replay });
        if (failed) {
            console.error(JSON.stringify(failed));
            errors.push("seed " + n + " at step " + failed.step);
        }
    }
    assert.deepEqual(errors, []);
    console.log(
        browser.version(),
        reference ? "005fa3f1" : "rewrite",
        count,
        "layouts,",
        replay?.length ?? steps,
        "steps each",
    );
} finally {
    await browser.close();
    rmSync(temporary, { recursive: true, force: true });
}
