// Run from the package root with Playwright and Chrome installed.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { gzipSync } from "node:zlib";

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || "playwright");
const require = createRequire(import.meta.url);
const esbuild = createRequire(require.resolve("tsup"))("esbuild");
const base = "005fa3f192b7684fc5e377013b9134bccd7ddabc";
const production = {
    bundle: true,
    minify: true,
    write: false,
    target: "es2020",
    define: { __DEV__: "false", "process.env.NODE_ENV": '"production"' },
};

async function run(browser, entry) {
    const { outputFiles } = await esbuild.build({
        ...production,
        alias: { react: resolve("example/node_modules/react"), "react-dom": resolve("example/node_modules/react-dom") },
        stdin: {
            resolveDir: process.cwd(),
            loader: "tsx",
            contents: `
            import * as React from "react";
            import { createRoot } from "react-dom/client";
            import { LegendList } from ${JSON.stringify(entry)};
            const root = createRoot(document.querySelector("main"));
            const ref = React.createRef();
            let data = Array.from({length: 10000}, (_, id) => id);
            const keyExtractor = item => String(item);
            const renderItem = ({item}) => <div data-row={item} style={{height: 50}}>{item}</div>;
            function render() {
                root.render(<LegendList ref={ref} data={data} keyExtractor={keyExtractor}
                    maintainVisibleContentPosition={true} maintainScrollAtEnd={true}
                    estimatedItemSize={50} drawDistance={250} recycleItems={true}
                    style={{height:400,width:360}} renderItem={renderItem} />);
            }
            window.list = {
                ref,
                prepend() {data = [-2,-1,...data]; render();},
                append() {data = [...data,10000]; render();},
            };
            render();
        `,
        },
    });
    const page = await browser.newPage();
    page.setDefaultTimeout(4000);
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.setContent(
        '<style>body{margin:0}</style><main style="display:flex;flex-direction:column;width:360px;height:400px"></main>',
    );
    await page.addScriptTag({ content: outputFiles[0].text });
    const results = [];
    async function check(item, offset, total) {
        const expected = [item, offset, total];
        try {
            await page.waitForFunction(([id, scroll, length]) => {
                const row = document.querySelector('[data-row="' + id + '"]');
                const state = window.list?.ref.current?.getState();
                return (
                    row?.getBoundingClientRect().top === 0 && state?.scroll === scroll && state.contentLength === length
                );
            }, expected);
        } catch (error) {
            console.error(
                entry,
                expected,
                errors,
                await page.evaluate(() => {
                    const state = window.list?.ref.current?.getState();
                    return [
                        state?.scroll,
                        state?.contentLength,
                        document.elementFromPoint(10, 10)?.textContent?.slice(0, 50),
                    ];
                }),
            );
            throw error;
        }
        const result = await page.evaluate(async () => {
            await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
            const state = window.list.ref.current.getState();
            const row = document.elementFromPoint(10, 10).closest("[data-row]");
            return {
                actual: [Number(row.dataset.row), state.scroll, state.contentLength],
                top: row.getBoundingClientRect().top,
                mounted: document.querySelectorAll("[data-row]").length,
            };
        });
        assert.deepEqual(result.actual, expected);
        assert.equal(result.top, 0);
        assert.ok(result.mounted <= 24, JSON.stringify(result));
        results.push(result.actual);
    }
    await check(0, 0, 500000);
    await page.evaluate(() => {
        window.initialRows = new Set(document.querySelectorAll("[data-row]"));
    });
    for (const index of [1000, 7000, 200, 9000, 0]) {
        await page.evaluate((i) => window.list.ref.current.scrollToIndex({ index: i, animated: false }), index);
        await check(index, index * 50, 500000);
        if (index === 1000) {
            assert.ok(
                await page.evaluate(() =>
                    Array.from(document.querySelectorAll("[data-row]")).some((row) => window.initialRows.has(row)),
                ),
                "a distant jump should recycle DOM nodes",
            );
        }
    }
    await page.evaluate(() => window.list.ref.current.scrollToOffset({ offset: 200, animated: false }));
    await check(4, 200, 500000);
    await page.mouse.move(100, 100);
    await page.mouse.wheel(0, 200);
    await check(8, 400, 500000);
    await page.evaluate(() => window.list.prepend());
    await check(8, 500, 500100);
    await page.addStyleTag({ content: '[data-row="7"] { height: 110px !important }' });
    await check(8, 560, 500160);
    await page.evaluate(() => window.list.ref.current.scrollToEnd({ animated: false }));
    await check(9992, 499760, 500160);
    await page.evaluate(() => window.list.append());
    await check(9993, 499810, 500210);
    assert.deepEqual(errors, []);
    await page.close();
    return results;
}

const browser = await chromium.launch({ channel: "chrome" });
const dir = mkdtempSync(join(tmpdir(), "legend-list-reference-"));
try {
    const archive = execFileSync("git", ["archive", base, "src", "tsconfig.json"], { maxBuffer: 5000000 });
    execFileSync("tar", ["-xf", "-", "-C", dir], { input: archive });
    const reference = await run(browser, join(dir, "src/react.ts"));
    const candidate = resolve("src/experimental/LegendList.tsx");
    assert.deepEqual(await run(browser, candidate), reference);
    const { outputFiles } = await esbuild.build({
        ...production,
        format: "esm",
        packages: "external",
        entryPoints: [candidate],
    });
    console.log(
        browser.version(),
        reference.length,
        "matched checkpoints. Experimental web subset",
        outputFiles[0].contents.length,
        "minified bytes,",
        gzipSync(outputFiles[0].contents, { level: 9 }).length,
        "gzip bytes",
    );
} finally {
    await browser.close();
    rmSync(dir, { recursive: true, force: true });
}
