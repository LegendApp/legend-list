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
        alias: {
            "@legendapp/list/react": entry,
            react: resolve("example/node_modules/react"),
            "react-dom": resolve("example/node_modules/react-dom"),
        },
        stdin: {
            resolveDir: process.cwd(),
            loader: "tsx",
            contents: `
            import * as React from "react";
            import { createRoot } from "react-dom/client";
            import { LegendList } from ${JSON.stringify(entry)};
            import Fixed from "./example-web/src/fixtures/FixedSizeItemsExample";
            import Extra from "./example-web/src/fixtures/ExtraDataExample";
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
                showcase(fixed) { root.render(fixed ? <Fixed /> : <Extra />); },
                source() {
                    let revision = 0;
                    let count = 10000;
                    let reads = 0;
                    let loaded = false;
                    const listeners = new Set();
                    const source = {
                        getKey: i => String(i - (count - 10000)),
                        getItem(i) {
                            if(++reads > 2000) throw new Error("scanned source");
                            const id = Number(source.getKey(i));
                            return id === 9000 && !loaded ? undefined : id;
                        },
                        getLength: () => count,
                        getRevision: () => revision,
                        subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener); },
                    };
                    window.change = () => {
                        const previousLength = count;
                        if (!revision) count+=3;
                        else loaded = true;
                        revision++;
                        const op = loaded ? {type:"update",layout:"preserve",index:9003,count:1}
                            : {type:"splice",index:0,deleteCount:0,insertCount:3};
                        for (const listener of listeners) listener({previousLength,length:count,operations:[op],previousRevision:revision-1,revision});
                    };
                    window.subscriptions = () => listeners.size;
                    root.render(<LegendList key="source" ref={ref} dataSource={source}
                        maintainVisibleContentPosition estimatedItemSize={50} drawDistance={100}
                        style={{height:400,width:360}} recycleItems
                        renderItem={({item,index})=><div data-source={item??"unloaded"} style={{height:50}}>{index}</div>} />);
                },
                fixed() {
                    const size = (item) => item === 31 ? 600 : item % 2 ? 60 : 40;
                    root.render(<LegendList key="fixed" ref={ref} data={Array.from({length:1000}, (_, i) => i)}
                        initialScrollIndex={{index:20,viewPosition:0.5,viewOffset:10}}
                        keyExtractor={keyExtractor} estimatedItemSize={50} drawDistance={100}
                        style={{height:400,width:360}} getFixedItemSize={size}
                        renderItem={({item})=><div data-fixed={item} style={{height:size(item)}}>{item}</div>} />);
                },
                grid() {
                    root.render(<LegendList key="grid" ref={ref} data={Array.from({length:100}, (_, i) => i)}
                        keyExtractor={keyExtractor} estimatedItemSize={50} drawDistance={100}
                        style={{height:400,width:360}} numColumns={3} recycleItems
                        overrideItemLayout={(layout, item) => {if (item === 0) layout.span = 2;}}
                        renderItem={({item})=><div data-grid={item} style={{height:item===1?90:50}}>{item}</div>} />);
                },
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
        '<style>body{margin:0}.min-h-0{min-height:0}.flex-1{flex:1}.box-border{box-sizing:border-box}.w-full{width:100%}.p-3{height:60px}</style><main style="display:flex;flex-direction:column;width:360px;height:400px"></main>',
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
    await page.evaluate(() => window.list.grid());
    await page.waitForFunction(() => document.querySelector('[data-grid="2"]')?.getBoundingClientRect().top === 90);
    const grid = await page.evaluate(() =>
        [0, 1, 2, 3, 4].map((i) => {
            const { left, top, width } = document.querySelector('[data-grid="' + i + '"]').getBoundingClientRect();
            return [left, top, width];
        }),
    );
    assert.deepEqual(grid, [
        [0, 0, 240],
        [240, 0, 120],
        [0, 90, 120],
        [120, 90, 120],
        [240, 90, 120],
    ]);
    results.push(grid);
    await page.evaluate(() => window.list.fixed());
    for (const [index, top, options] of [
        [20, 190],
        [700, 180, { viewPosition: 0.5 }],
        [31, -200, { viewPosition: 0.5, viewPositionFallback: "end" }],
        [31, 0, { viewPosition: 0.5, viewPositionFallback: "start" }],
        [81, 15, { viewOffset: 15 }],
    ]) {
        if (options)
            await page.evaluate((target) => window.list.ref.current.scrollToIndex(target), {
                animated: false,
                index,
                ...options,
            });
        const selector = '[data-fixed="' + index + '"]';
        await page
            .waitForFunction(
                ([selector, top]) => document.querySelector(selector)?.getBoundingClientRect().top === top,
                [selector, top],
            )
            .catch(async (error) => {
                console.error(
                    entry,
                    selector,
                    top,
                    await page.evaluate(
                        (s) => [
                            window.list.ref.current?.getState().scroll,
                            document.querySelector(s)?.getBoundingClientRect().top,
                        ],
                        selector,
                    ),
                    errors,
                );
                throw error;
            });
        const offset = await page.evaluate(() => window.list.ref.current.getState().scroll);
        results.push([index, top, offset]);
    }
    await page.evaluate(() => window.list.source());
    await page.waitForSelector('[data-source="0"]');
    await page.evaluate(() => window.list.ref.current.scrollToIndex({ index: 9000, animated: false }));
    for (const [id, index] of [
        ["unloaded", 9000],
        ["unloaded", 9003],
        ["9000", 9003],
    ]) {
        if (index !== 9000) await page.evaluate(() => window.change());
        await page.waitForFunction(
            ([id, index]) => {
                const row = document.querySelector('[data-source="' + id + '"]');
                return row?.textContent === String(index) && row.getBoundingClientRect().top === 0;
            },
            [id, index],
        );
        results.push([id, index, await page.evaluate(() => window.list.ref.current.getState().scroll)]);
    }
    await page.evaluate(() => window.list.showcase(true));
    await page.getByText("Row 1", { exact: true }).waitFor();
    assert.equal(await page.evaluate(() => window.subscriptions()), 0);
    await page.mouse.wheel(0, 740);
    const eleventh = page.getByText("Row 11", { exact: true });
    await eleventh.waitFor();
    await page.waitForFunction(() => document.elementFromPoint(5, 5)?.textContent?.includes("Row 11"));
    results.push((await eleventh.boundingBox()).y);
    await page.evaluate(() => window.list.showcase(false));
    const selected = page.getByRole("button", { name: "Item 3", exact: true });
    await selected.click();
    await page.waitForFunction(() => document.querySelector('button[style*="background"]')?.textContent === "Item 3");
    results.push(await selected.evaluate((node) => node.style.background));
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
    console.log(browser.version(), reference.length, "matched checkpoints");
    for (const native of [false, true]) {
        const platform = native ? "native" : "web";
        const source = native ? "react-native.ts" : "react.ts";
        const experiment = native ? resolve("src/experimental/LegendList.native.tsx") : candidate;
        for (const [label, entry] of [
            ["reference", join(dir, "src", source)],
            ["experimental", experiment],
        ]) {
            const { outputFiles } = await esbuild.build({
                ...production,
                format: "esm",
                packages: "external",
                resolveExtensions: native ? [".native.tsx", ".native.ts", ".tsx", ".ts", ".js", ".json"] : undefined,
                stdin: { contents: `export { LegendList } from ${JSON.stringify(entry)}`, resolveDir: process.cwd() },
            });
            const bytes = outputFiles[0].contents;
            console.log(
                platform,
                label,
                bytes.length,
                "minified bytes,",
                gzipSync(bytes, { level: 9 }).length,
                "gzip bytes",
            );
        }
    }
} finally {
    await browser.close();
    rmSync(dir, { recursive: true, force: true });
}
