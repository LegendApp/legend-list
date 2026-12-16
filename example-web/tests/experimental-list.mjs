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
            import { useDataSource } from "./src/data-source";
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
            let reads = 0;
            const initial = data.slice();
            initial[9000] = undefined;
            function Source() {
                const source = useDataSource(initial, {
                    keyExtractor(item) {
                        if (++reads > 2000) throw new Error("scanned source");
                        return String(item ?? 9000);
                    },
                });
                window.source = source;
                return <LegendList ref={ref} dataSource={source}
                    maintainVisibleContentPosition estimatedItemSize={50} drawDistance={100}
                    style={{height:400,width:360}} recycleItems
                    renderItem={({item,index})=><div data-source={item??"unloaded"} style={{height:50}}>{index}</div>} />;
            }
            window.list = {
                ref,
                showcase(fixed) { root.render(fixed ? <Fixed /> : <Extra />); },
                source() { root.render(<Source />); },
                reads() { return reads; },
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
    for (const [id, index, edit] of [
        ["unloaded", 9000, null],
        ["unloaded", 9003, () => window.source.prepend([-3, -2, -1])],
        ["9000", 9003, () => window.source.update(9003, 9000, "preserve")],
        ["9000", 9013, () => window.source.move(9003, 9013)],
        ["9000", 9011, () => window.source.batch(() => {
            window.source.remove(0, 3);
            window.source.splice(1, 0, -4);
            window.source.append(10000);
        })],
    ]) {
        if (edit) await page.evaluate(edit);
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
    assert.equal(await page.evaluate(() => {
        const before = window.list.reads();
        window.source.prepend([-5]);
        return window.list.reads() - before;
    }), 0);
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

// Exercise the complete host separately from the small vertical prototype.
async function runFull(browser, entry) {
    const { outputFiles } = await esbuild.build({
        ...production,
        alias: {
            react: resolve("example/node_modules/react"),
            "react-dom": resolve("example/node_modules/react-dom"),
        },
        stdin: {
            resolveDir: process.cwd(),
            loader: "tsx",
            contents: `
            import * as React from "react";
            import {createRoot} from "react-dom/client";
            import {LegendList,useIsLastItem,useRecyclingState} from ${JSON.stringify(entry)};
            const root = createRoot(document.querySelector("main"));
            const ref = React.createRef();
            const data = Array.from({length:256},(_,id)=>({id}));
            const keyExtractor = item => "k"+item.id;
            const events = { visible: [], sticky: -1, first: -1 };
            const onViewableItemsChanged = ({viewableItems}) => events.visible=viewableItems.map(token=>token.index).sort((a,b)=>a-b);
            function Cell({item,horizontal}) {
                const [original] = useRecyclingState(item.id);
                const last = useIsLastItem();
                return <div data-cell={item.id} data-last={last} data-original={original}
                    style={{height:horizontal?100:48,width:horizontal?48:240}}>{item.id}</div>;
            }
            window.mount = mode => {
                const horizontal = mode === "horizontal" || mode === "rtl";
                document.documentElement.dir=mode==="rtl"?"rtl":"ltr";
                const common = {key:mode,ref,style:{height:240,width:336},estimatedItemSize:48,drawDistance:96};
                if (mode==="children") {
                    root.render(<LegendList {...common}>{data.map(({id})=><div key={id} data-cell={id} style={{height:48}}>{id}</div>)}</LegendList>);
                    return;
                }
                root.render(<LegendList {...common} data={mode==="empty" ? [] : data} keyExtractor={keyExtractor}
                    ListEmptyComponent={<span data-empty="">Empty</span>}
                    horizontal={horizontal} rtl={mode==="rtl"} recycleItems getItemType={item=>item.id%2?"a":"b"}
                    alwaysRender={{bottom:1,indices:[88]}}
                    stickyHeaderIndices={mode==="sticky"?[0,20,40,60,100,200]:undefined}
                    ListHeaderComponent={mode==="sticky"?<div data-header="" style={{height:24}}/>:undefined}
                    ListFooterComponent={mode==="sticky"?<div data-footer="" style={{height:36}}/>:undefined}
                    ItemSeparatorComponent={mode==="sticky"?()=> <div data-separator="" style={{height:4}}/>:undefined}
                    onViewableItemsChanged={onViewableItemsChanged}
                    onStickyHeaderChange={({index})=>events.sticky=index}
                    onFirstVisibleItemChanged={({index})=>events.first=index}
                    renderItem={({item})=><Cell item={item} horizontal={horizontal}/>}/>);
            };
            window.navigate = (method,args) => ref.current[method](
                "item" in args ? {...args,item:data[args.item]} : args);
            window.snapshot = () => {
                const state = ref.current.getState();
                const rows = Array.from(document.querySelectorAll("[data-cell]"),cell=>{
                    const rect = cell.getBoundingClientRect();
                    return [+cell.dataset.cell,rect.x,rect.y,cell.dataset.original,cell.dataset.last];
                }).filter(([,x,y])=>x>-48&&x<336&&y>-48&&y<240).sort((a,b)=>a[0]-b[0]);
                return { scroll:state.scroll, length:state.contentLength, start:state.start,end:state.end,
                    sticky:state.activeStickyIndex, position:state.positionAtIndex(50), rows,
                    visible:events.visible, header:events.sticky, first:events.first };
            };
            window.api = ()=>[Object.keys(ref.current).sort(),Object.keys(ref.current.getState()).sort()];
            `,
        },
    });
    const page = await browser.newPage();
    page.setDefaultTimeout(5000);
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    try {
        await page.setContent(
            "<style>body{margin:0}main{position:absolute;left:0;top:0;width:336px;height:240px}</style><main></main>",
        );
        await page.addScriptTag({ content: outputFiles[0].text });
        const checks = [];
        for (const mode of ["sticky", "horizontal", "rtl", "children", "empty"]) {
            await page.evaluate((mode) => window.mount(mode), mode);
            if (mode === "empty") {
                await page.waitForSelector("[data-empty]");
                assert.equal(await page.locator("[data-cell]").count(), 0);
                checks.push(await page.evaluate(() => window.api()));
                continue;
            }
            await page.waitForSelector('[data-cell="0"]', { state: "attached" });
            if (mode !== "children") {
                await page.waitForSelector('[data-cell="255"][data-last="true"]', { state: "attached" });
                await page.waitForSelector('[data-cell="88"]', { state: "attached" });
            }
            if (mode === "sticky") {
                for (const selector of ["[data-header]", "[data-footer]", "[data-separator]"])
                    await page.waitForSelector(selector, { state: "attached" });
            }
            const commands =
                mode === "children"
                    ? [["scrollToIndex", { index: 30 }]]
                    : [
                          ["scrollToKey", { key: "k50", viewPosition: 0.5 }],
                          ["scrollToItem", { item: 80, viewOffset: 12 }],
                          ["scrollIndexIntoView", { index: 84 }],
                          ["scrollItemIntoView", { item: 6 }],
                          ["scrollToEnd", {}],
                          ["scrollToOffset", { offset: 144 }],
                          ["scrollToIndex", { index: 12, animated: true }],
                      ];
            for (const [method, args] of commands) {
                await page.evaluate(
                    ([name, opts]) =>
                        Promise.race([
                            window.navigate(name, { animated: false, ...opts }),
                            new Promise((_, reject) =>
                                setTimeout(() => reject(new Error(name + " did not settle")), 4000),
                            ),
                        ]),
                    [method, args],
                );
                await page.evaluate(
                    () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))),
                );
                const frame = await page.evaluate(() => window.snapshot());
                assert.ok(frame.rows.length, mode + " " + method + " rendered no rows");
                if (mode === "sticky" && method === "scrollToKey") {
                    assert.ok(frame.visible.includes(50));
                    assert.equal(frame.sticky, 40);
                }
                checks.push([mode, method, frame]);
            }
        }
        assert.deepEqual(errors, []);
        return checks;
    } finally {
        await page.close();
    }
}

const browser = await chromium.launch({ channel: "chrome" });
const dir = mkdtempSync(join(tmpdir(), "legend-list-reference-"));
try {
    const archive = execFileSync("git", ["archive", base, "src", "tsconfig.json"], { maxBuffer: 5000000 });
    execFileSync("tar", ["-xf", "-", "-C", dir], { input: archive });
    const reference = await run(browser, join(dir, "src/react.ts"));
    const candidate = resolve("src/experimental/LegendList.tsx");
    assert.deepEqual(await run(browser, candidate), reference);
    const full = resolve("src/react.ts");
    assert.deepEqual(await run(browser, full), reference);
    const complete = await runFull(browser, join(dir, "src/react.ts"));
    assert.deepEqual(await runFull(browser, full), complete);
    console.log(browser.version(), reference.length, "shared and", complete.length, "full API checkpoints matched");
    for (const native of [false, true]) {
        const platform = native ? "native" : "web";
        const source = native ? "react-native.ts" : "react.ts";
        const experiment = native ? resolve("src/experimental/LegendList.native.tsx") : candidate;
        for (const [label, entry] of [
            ["reference", join(dir, "src", source)],
            ["full", resolve("src", source)],
            ["full-with-source", resolve("src", source)],
            ["experimental", experiment],
            ["with-source", experiment],
        ]) {
            const { outputFiles, metafile } = await esbuild.build({
                metafile: true,
                ...production,
                format: "esm",
                packages: "external",
                resolveExtensions: native ? [".native.tsx", ".native.ts", ".tsx", ".ts", ".js", ".json"] : undefined,
                stdin: {
                    contents:
                        `export { LegendList } from ${JSON.stringify(entry)};` +
                        (label.endsWith("with-source") ? 'export { useDataSource } from "./src/data-source";' : ""),
                    resolveDir: process.cwd(),
                },
            });
            if (label !== "reference") {
                assert.equal("src/data-source.ts" in metafile.inputs, label.endsWith("with-source"));
            }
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
