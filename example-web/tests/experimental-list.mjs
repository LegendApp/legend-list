// Run from the package root with Playwright and Chrome installed.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { candidate, checkGraph, measure, measureReference } from "./experimental-bundle.mjs";

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || "playwright");
const require = createRequire(import.meta.url);
const esbuild = createRequire(require.resolve("tsup"))("esbuild");
const base = "41babde852d3f0b4042819ae021791aeaf0f3210";
const built = process.argv.includes("--package") ? resolve("dist/react.mjs") : undefined;
const production = {
    plugins: built
        ? [
              {
                  name: "packaged-collection",
                  setup(build) {
                      build.onResolve({ filter: /\/src\/data-source$/ }, () => ({
                          path: built,
                      }));
                  },
              },
          ]
        : [],
    bundle: true,
    minify: true,
    write: false,
    target: "es2020",
    define: { __DEV__: "false", "process.env.NODE_ENV": '"production"' },
};

async function run(browser, reference) {
    const entry = reference ?? candidate();
    const { outputFiles, metafile } = await esbuild.build({
        metafile: true,
        ...production,
        alias: {
            "@legendapp/list/react": entry,
            react: resolve("example-web/node_modules/react"),
            "react-dom": resolve("example-web/node_modules/react-dom"),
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
            const initial = window.sourceRows = data.slice();
            initial[9000] = undefined;
            function Source() {
                const source = useDataSource({
                    getLength: () => initial.length,
                    getItem: i => initial[i],
                    getKey(i) {
                        if (++reads > 2000) throw new Error("scanned source");
                        return String(initial[i] ?? 9000);
                    },
                });
                window.source = source;
                return <LegendList ref={ref} dataSource={source}
                    maintainVisibleContentPosition estimatedItemSize={50} drawDistance={100}
                    style={{height:400,width:360}} recycleItems
                    getItemType={item => item === undefined ? undefined : "loaded"}
                    renderItem={({item,index,type})=><div data-source={item??"unloaded"} data-kind={type} style={{height:50}}>{index}</div>} />;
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
    if (!reference) checkGraph(metafile, false);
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
    const jumps = await page.evaluate(async () => {
        const node = window.list.ref.current.getScrollableNode();
        const seen = [];
        for (const index of [4000, 8000, 2500]) {
            await new Promise(requestAnimationFrame);
            node.scrollTop = index * 50;
            await new Promise(requestAnimationFrame);
            const row = (y) => document.elementFromPoint(10, y)?.closest("[data-row]")?.dataset.row;
            seen.push([row(1), row(399)]);
        }
        return seen;
    });
    assert.deepEqual(jumps, [["4000", "4007"], ["8000", "8007"], ["2500", "2507"]]);
    await page.waitForFunction(() => document.querySelectorAll("[data-row]").length >= 16);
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
        ["unloaded", 9003, () => { window.sourceRows.unshift(-3, -2, -1); window.source.insert(0, 3); }],
        ["9000", 9003, () => { window.sourceRows[9003] = 9000; window.source.update(9003, 1, "preserve"); }],
        [
            "9000",
            9013,
            () => {
                window.sourceRows.splice(9013, 0, ...window.sourceRows.splice(9003, 1));
                window.source.move(9003, 9013);
                window.list.ref.current.getScrollableNode().dispatchEvent(new Event("scroll"));
            },
        ],
        [
            "9000",
            9011,
            () =>
                window.source.batch(() => {
                    const rows = window.sourceRows;
                    rows.splice(0, 3);
                    rows.splice(1, 0, -4);
                    rows.push(10000);
                    window.source.remove(0, 3);
                    window.source.insert(1);
                    window.source.insert(rows.length - 1);
                }),
        ],
    ]) {
        if (edit) await page.evaluate(edit);
        await page
            .waitForFunction(
                ([id, index]) => {
                    const row = document.querySelector('[data-source="' + id + '"]');
                    return row?.textContent === String(index) && row.getBoundingClientRect().top === 0;
                },
                [id, index],
            )
            .catch(async (error) => {
                const observed = await page.evaluate((id) => {
                    const node = document.querySelector('[data-source="' + id + '"]');
                    const state = window.list.ref.current.getState();
                    return {
                        label: node?.textContent,
                        top: node?.getBoundingClientRect().top,
                        scroll: state.scroll,
                        start: state.start,
                        length: state.contentLength,
                    };
                }, id);
                console.error(entry, { id, index, observed, errors });
                throw error;
            });
        if (id === "9000") assert.equal(await page.locator('[data-source="9000"]').getAttribute("data-kind"), "loaded");
        results.push([id, index, await page.evaluate(() => window.list.ref.current.getState().scroll)]);
    }
    await page.evaluate(() => window.list.showcase(true));
    await page.getByText("Row 1", { exact: true }).waitFor();
    assert.equal(
        await page.evaluate(() => {
            const before = window.list.reads();
            window.sourceRows.unshift(-5);
            window.source.insert(0);
            return window.list.reads() - before;
        }),
        0,
    );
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

// Use the same independent entry for both sets of fixtures.
async function runFull(browser, reference) {
    const entry = reference ?? candidate();
    const { outputFiles, metafile } = await esbuild.build({
        metafile: true,
        ...production,
        alias: {
            react: resolve("example-web/node_modules/react"),
            "react-dom": resolve("example-web/node_modules/react-dom"),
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
    if (!reference) checkGraph(metafile, false);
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

async function runPolicies(browser, reference) {
    const { outputFiles, metafile } = await esbuild.build({
        metafile: true,
        ...production,
        jsx: "automatic",
        alias: {
            "@legendapp/list/react": reference ?? candidate(),
            react: resolve("example-web/node_modules/react"),
            "react-dom": resolve("example-web/node_modules/react-dom"),
        },
        stdin: {
            resolveDir: process.cwd(),
            loader: "tsx",
            contents: `
            import * as React from "react";
            import {createRoot} from "react-dom/client";
            import {LegendList,useViewability,useViewabilityAmount,useRecyclingEffect,useRecyclingState,useIsLastItem,useListScrollSize,useSyncLayout} from "@legendapp/list/react";
            import External from "./example-web/src/fixtures/ExternalScrollExample";
            const root=createRoot(document.querySelector("main"));
            const ref=React.createRef();
            const keyExtractor=String;
            const fixed=()=>50;
            const renderItem=({item})=><div data-id={item} style={{height:50}}>{item}</div>;
            const data=Array.from({length:100},(_,i)=>i);
            function Editable({item}){
                const original = React.useRef();
                const [value,edit] = useRecyclingState(({item,prevItem,prevIndex})=>{
                    if(prevIndex !== undefined || prevItem !== undefined) window.reuse.prev=true;
                    return item;
                });
                original.current ??= edit;
                useRecyclingEffect(({prevIndex,prevItem,item,index})=>{
                    const r=window.reuse;
                    if(prevIndex===undefined) r.mounted++;
                    else if(prevItem===prevIndex && item===index && index!==prevIndex) r.recycled++;
                    else r.invalid++;
                    return ()=>r.cleaned++;
                }, []);
                return <div data-slot={item} data-reused={original.current!==edit} data-value={value} style={{height:50}}>
                    <button onClick={()=>edit(v=>v+1000)}>edit</button>
                    <button onClick={()=>original.current(-1)}>stale</button>
                </div>;
            }
            window.recycleTest=()=>{
                window.reuse={mounted:0,prev:false,recycled:0,cleaned:0,invalid:0};
                root.render(<LegendList key="reuse" ref={ref} data={data} keyExtractor={keyExtractor} getFixedItemSize={fixed} estimatedItemSize={50}
                    style={{width:320,height:200}} drawDistance={100} recycleItems renderItem={({item})=><Editable item={item}/>}/>);
            };
            window.measureCase=(kind)=>{
                const rows=[0,1,2,3,4,5];
                root.render(<LegendList key={"sizes"+kind} data={rows} keyExtractor={String} ref={ref}
                    estimatedItemSize={50} style={{width:250,height:400}}
                    getFixedItemSize={kind==="fixed"?()=>50:kind==="mixed"?i=>i%2?undefined:50:undefined}
                    getItemType={kind==="types"?i=>i%2?"odd":"even":undefined}
                    renderItem={({item})=><div data-metric={item===1?1:undefined} style={{height:kind==="fixed"?50:item===1?75:item===3?0:50}}>{item}</div>}/>);
            };
            window.resizeMeasured=()=>{document.querySelector("[data-metric]").style.height="90px";};
            window.measureRead=()=>{
                const state=ref.current.getState();
                return [state.getAverageItemSizes(),Array.from(state.sizes).sort(), Array.from({length:6},(_,i)=>[state.sizeAtIndex(i),state.positionAtIndex(i),state.indexByKey(String(i))])];
            };
            function Probe({name}) {
                const {width,height}=useListScrollSize()??{};
                const last=useIsLastItem();
                const [owner]=useRecyclingState(row=>row?.index??-1);
                return <div data-probe={[name,width,height,owner,Number(last)].join(":")} style={{height:10}}/>;
            }
            const Header=()=><Probe name="header"/>;
            const Footer=()=><Probe name="footer"/>;
            const Empty=()=><Probe name="empty"/>;
            const Separator=({leadingItem})=><Probe name={"after"+leadingItem}/>;
            const few=[0,1,2];
            window.accessories=([width,height,empty])=>root.render(
                <LegendList key="accessories" ref={ref} data={empty?[]:few} keyExtractor={String} estimatedItemSize={20}
                    style={{width,height}} renderItem={({item})=><Probe name={"item"+item}/>} ItemSeparatorComponent={Separator}
                    ListHeaderComponent={Header} ListFooterComponent={Footer} ListEmptyComponent={Empty}/>
            );
            const tall=Array.from({length:200},(_,i)=>i);
            const headerHeight=(i)=>i===50?500:i===80?40:100;
            const HeaderRow=({item})=><div style={{height:headerHeight(item)}} data-sticky={item}>{item}</div>;
            const Backdrop=()=><div data-backdrop="" style={{height:"100%"}}/>;
            window.longHeaders=(key,indices,offset)=>{
                window.stickyEvents=[];
                root.render(<LegendList key={key} ref={ref} data={tall} keyExtractor={keyExtractor}
                    getFixedItemSize={headerHeight} estimatedItemSize={100} renderItem={HeaderRow}
                    style={{width:320,height:300}} drawDistance={250}
                    onStickyHeaderChange={({index})=>window.stickyEvents.push(index)}
                    stickyHeaderConfig={{offset,backdropComponent:Backdrop}} stickyHeaderIndices={indices}/>);
            };
            window.jumpHeaders=top=>{ref.current.getScrollableNode().scrollTop=top};
            window.readHeaders=()=>{
                const s=ref.current.getState();
                const visible=selector=>[...document.querySelectorAll(selector)]
                    .map(node=>[node,node.getBoundingClientRect()])
                    .filter(([,rect])=>rect.bottom>0&&rect.top<300);
                return {
                    layout:[s.scroll,s.start,s.end,s.activeStickyIndex,s.positionAtIndex(90),s.contentLength],
                    rows:visible("[data-sticky]").map(([el,rect])=>[+el.dataset.sticky,rect.top,rect.bottom]).sort(([a],[b])=>a-b),
                    headers:window.stickyEvents.slice(),
                    backdrops:visible("[data-backdrop]").map(([,rect])=>[rect.top,rect.height]).sort(([a,h],[b,k])=>a-b||h-k),
                    hits:[10,25,75,155,275].map(y=>document.elementFromPoint(80,y)?.dataset.sticky)
                };
            };
            window.edgeFlags=(kind)=>{window.edgeLog=[];
                const rows=Array.from({length:kind==="short"?2:80},(_,i)=>i);
                root.render(<LegendList key={kind} onStartReached={kind==="none"?undefined:({distanceFromStart})=>window.edgeLog.push("s"+distanceFromStart)} onEndReached={kind==="none"?undefined:({distanceFromEnd})=>window.edgeLog.push("e"+distanceFromEnd)} ref={ref} data={rows} keyExtractor={String}
                    style={{width:250,height:200}} estimatedItemSize={50} onEndReachedThreshold={kind==="zero"?0:0.5} onStartReachedThreshold={kind==="zero"?0:0.5}
                    getFixedItemSize={()=>50} renderItem={({item})=><div style={{height:50}}>{item}</div>}/>);
            };
            window.readFlags=()=>{
                const s=ref.current.getState();
                return [s.scroll,s.start,s.end,s.isAtStart,s.isNearStart,s.isStartReached,s.isAtEnd,s.isNearEnd,s.isEndReached,s.isFollowingEnd,s.isWithinMaintainScrollAtEndThreshold,s.distanceFromEnd,window.edgeLog.join(",")];
            };
            window.loadCase=(kind)=>{
                let rows=[0,1], done;
                window.loadLog=[];
                const reached=({distanceFromEnd})=>{
                    window.loadLog.push(distanceFromEnd);
                    return new Promise(resolve=>{done=resolve});
                };
                window.loadRead=()=>[window.loadLog.slice(),ref.current.getState().isEndReached,ref.current.getState().isNearEnd];
                window.loadAction=action=>{
                    if(action==="settle")return done();
                    if(action==="append")rows=rows.concat(rows.length);
                    if(action==="replace")rows=rows.slice();
                    root.render(<LegendList key={"load"+kind} ref={ref} data={rows} keyExtractor={String}
                        style={{width:250,height:200}} estimatedItemSize={50} onEndReached={reached} onEndReachedThreshold={kind==="zero"?0:0.5}
                        getFixedItemSize={()=>50} renderItem={({item})=><div style={{height:50}}>{item}</div>}/>);
                };
                window.loadAction("initial");
            };
            const dwellData=Array.from({length:12},(_,i)=>i),dwellSize=()=>100;
            window.dwellCase=(mode,latest=false)=>{
                const horizontal=mode==="horizontal";
                if(!latest)window.dwellLog=[];
                const child=({index})=><div style={{width:100,height:100}}>{index}</div>;
                root.render(<div style={horizontal?{display:"flex",width:3400}:{height:3400}}>
                    <div style={{height:300,width:300}}/>
                    <LegendList key={mode} ref={ref} useWindowScroll data={dwellData} estimatedItemSize={100}
                        getFixedItemSize={dwellSize} keyExtractor={String} horizontal={horizontal}
                        numColumns={mode==="grid"?2:1} style={horizontal?{height:200,width:1200}:{width:200}}
                        viewabilityConfig={{itemVisiblePercentThreshold:50,minimumViewTime:800}}
                        onViewableItemsChanged={({viewableItems})=>window.dwellLog.push([latest,viewableItems.map(t=>+t.key)])}
                        renderItem={child}/>
                </div>);
            };
            window.dwellEnd=()=>root.unmount();
            function ManualRow({index}) {
                const sync=useSyncLayout();
                React.useLayoutEffect(()=>{if(index===1)window.syncRow=sync;},[sync,index]);
                return <div data-manual={index} style={{height:50,width:50}}>{index}</div>
            }
            window.syncCase=horizontal=>{
                root.render(<LegendList key={"manual"+horizontal} horizontal={horizontal} ref={ref} data={[0,1,2,3]} keyExtractor={String} estimatedItemSize={50}
                    style={{width:250,height:250}} renderItem={({index})=><ManualRow index={index}/>}/>);
            };
            window.forceSize=horizontal=>{
                const axis=horizontal?"width":"height";
                document.querySelector("[data-manual='1']").style[axis]="80px";
                document.querySelector("[data-manual='2']").style[axis]="110px";
                window.syncRow();
            };
            window.manualRead=()=>[ref.current.getState().sizeAtIndex(1),ref.current.getState().positionAtIndex(2),ref.current.getState().sizeAtIndex(2)];
            window.styleCase=(horizontal,hide,padded)=>{
                root.render(<LegendList ref={ref} key={[horizontal,hide,padded].join()} horizontal={horizontal}
                    data={data} keyExtractor={keyExtractor} estimatedItemSize={50}
                    className="parent" contentContainerClassName="inside" contentContainerStyle={padded?{paddingBottom:32}:undefined}
                    showsHorizontalScrollIndicator={!hide} showsVerticalScrollIndicator={!hide}
                    style={{width:250,height:padded?undefined:200}} renderItem={({item})=><div style={{width:50,height:item===1?75:50}}>{item}</div>}/>);
            };
            window.styleResult=()=>{
                const node=document.querySelector(".parent"),child=node.querySelector(".inside"),css=getComputedStyle(node);
                const rules=Array.from(document.styleSheets).flatMap(s=>Array.from(s.cssRules));
                const hidden=axis=>rules.some(r=>r.selectorText?.endsWith("::-webkit-scrollbar:"+axis) &&
                    r.style.display==="none" && node.matches(r.selectorText.split("::")[0]));
                return [node.clientWidth,node.clientHeight,child.clientHeight,css.overflowX,css.overflowY,hidden("vertical"),hidden("horizontal"),
                    child.classList.contains("legend-list-content-container"),ref.current.getState().contentLength,ref.current.getState().endBuffered];
            };
            window.refCase=(mode)=>{
                const rtl=mode==="rtl", horizontal=mode==='horizontal'||rtl;
                // The pinned list lays rtl rows out left to right in an ltr page. The paint checks cover v4 there.
                document.documentElement.dir=rtl?"rtl":"ltr";
                const child=React.createRef();
                let latest;
                const capture=({nativeEvent:e})=>{latest=[e.contentOffset.x,e.contentOffset.y,e.layoutMeasurement.width,e.layoutMeasurement.height,e.contentSize.width,e.contentSize.height]};
                const scrollElement=mode==='external'?document.getElementById('external'):undefined;
                const outside=mode==='window'||!!scrollElement;
                const height=horizontal?100:outside?undefined:200;
                const list=<LegendList key={mode} data={data} keyExtractor={keyExtractor} ref={ref} refScrollView={child} onScroll={capture}
                    estimatedItemSize={50} getFixedItemSize={fixed} horizontal={horizontal} rtl={rtl}
                    scrollElement={scrollElement} useWindowScroll={mode==='window'}
                    style={{width:250,height}} renderItem={({item})=><div style={{height:50,width:50}}>{item}</div>}/>;
                root.render(outside?<><div style={{height:120}}/>{list}<div style={{height:300}}/></>:list);
                window.refRead=()=>{
                    const api=child.current;
                    const node=ref.current.getScrollableNode();
                    const get=name=>api?.[name]?.();
                    return [api===ref.current.getNativeScrollRef(),api===ref.current.getAnimatableRef(),get("getScrollableNode")===node,
                        get("getScrollResponder")===node, get("getScrollEventTarget")===(mode==='window'?window:node),
                        get("isWindowScroll"),get("isScrollInRange"),!!get("getContentNode"),get("getMaxScrollOffset"),get("getRawScrollOffset"),get("getCurrentScrollOffset"),
                        ref.current.getState().scroll,latest];
                };
                window.refAction=(action)=>{
                    const api=child.current;
                    if(!api?.scrollToOffset)return;
                    const value=rtl?-350:350;
                    if(action===0)api.scrollToOffset({animated:false,offset:value});
                    if(action===1)api.scrollBy(horizontal?100:0,horizontal?0:100);
                    if(action===2)api.scrollTo({animated:false,x:value,y:value});
                    if(action===3)api.scrollToEnd({animated:false});
                };
            };
            window.crossTest=(height,grown)=>root.render(<LegendList horizontal key={"cross-"+height} ref={ref}
                data={data} keyExtractor={keyExtractor} estimatedItemSize={50} style={{width:250,height}}
                extraData={grown} renderItem={({item})=><div style={{width:50,height:item===1?(grown?115:75):50}}>{item}</div>}/>);
            window.crossState=()=>{
                const s=ref.current.getState(), node=document.querySelector("main").firstElementChild;
                return [node.clientWidth,node.clientHeight,s.start,s.end,s.scrollLength,s.contentLength];
            };
            function Tail({item}){
                return <div data-item={item} data-last={useIsLastItem()} style={{height:50}}>{item}</div>;
            }
            window.gridSignals = (items=data) => {
                root.render(<LegendList key="grid-signals" numColumns={3} data={items} keyExtractor={keyExtractor}
                    ref={ref} getFixedItemSize={fixed} estimatedItemSize={50} style={{width:320,height:200}}
                    renderItem={({item})=><Tail item={item}/>}/>);
                window.seekTail=async()=>{
                    window.gridSignals([...data,100]);
                    await ref.current.scrollToKey({key:"100",animated:false});
                    return ref.current.getScrollableNode().scrollTop;
                };
            };
            window.listenTest = () => {
                const values=window.signals={ready:0,loads:0,positions:[],size:[],edges:[]};
                window.renderSignals=(items=data)=> root.render(<LegendList key="listeners" data={items} keyExtractor={keyExtractor}
                    ref={ref} getFixedItemSize={fixed} estimatedItemSize={50} style={{width:320,height:200}}
                    onReady={()=>values.ready++} onLoad={()=>values.loads++} renderItem={renderItem}/>);
                window.renderSignals();
                window.attachSignals=()=>{
                    const s=ref.current.getState();
                    const release=[
                        s.listen("totalSize",value=>values.size.push(value)),
                        s.listen("isAtStart",value=>values.edges.push(value)),
                        s.listenToPosition("1",value=>values.positions.push(value)),
                    ];
                    window.stopSignals=()=>release.forEach(fn=>fn());
                    window.renderSignals([-1,...data]);
                };
                window.readSignals=()=>({
                    loads:values.loads, ready:values.ready, position:values.positions.at(-1),
                    size:values.size.at(-1), edge:values.edges.at(-1),
                });
            };
            function Late({id}) {
                useViewability(t=>window.notes[id].visible.push(t.isViewable));
                useViewabilityAmount(t=>window.notes[id].amount.push(t.percentVisible));
                return null;
            }
            function Row(){
                const [attached,set]=React.useState(false);
                React.useLayoutEffect(()=>{window.toggle=set},[]);
                return attached?<><Late id={0}/><Late id={1}/></>:null;
            }
            window.subscribeTest=(waitForInteraction)=>{
                window.steps=[];
                window.notes=[{visible:[],amount:[]},{visible:[],amount:[]}];
                root.render(<LegendList key={"watch"+waitForInteraction} ref={ref} data={data} keyExtractor={keyExtractor} getFixedItemSize={fixed} estimatedItemSize={50}
                    style={{width:320,height:200}} drawDistance={150}
                    onViewableItemsChanged={({viewableItems})=>window.steps.push(viewableItems.map(v=>v.index))}
                    viewabilityConfig={{itemVisiblePercentThreshold:50,waitForInteraction}}
                    renderItem={({item})=><div style={{height:50}}>{item}{item===0&&<Row/>}</div>}/>);
            };
            window.slide=offset=>ref.current.getScrollableNode().scrollTop=offset;
            window.homeTest=()=>{
                const rows=Array.from({length:450},(_,i)=>i);
                root.render(<LegendList key="home" ref={ref} data={rows} keyExtractor={String}
                    alignItemsAtEnd contentContainerStyle={{paddingTop:16}} drawDistance={1000}
                    estimatedItemSize={61} initialScrollAtEnd maintainScrollAtEnd={{animated:false}}
                    maintainVisibleContentPosition style={{width:600,height:799}} tabIndex={0}
                    renderItem={({index})=><div data-id={index} style={{height:[101,185,118,65][index%4]}}>{index}</div>}/>);
            };
            window.prepareHome=()=>{
                const node=ref.current.getScrollableNode();
                node.focus();
                const resize=(index,height)=>{
                    const row=node.querySelector('[data-id="'+index+'"]');
                    if(row)row.style.height=height+"px";
                };
                let arrived=false;
                node.addEventListener("scroll",()=>{
                    if(node.scrollTop || arrived)return;
                    arrived=true;
                    requestAnimationFrame(()=>{resize(0,121);resize(1,209)});
                });
                node.addEventListener("keydown",()=>{
                    setTimeout(()=>resize(125,211),90);
                    setTimeout(()=>resize(0,131),162);
                },{once:true});
            };
            function FirstCommit(){
                React.useLayoutEffect(()=>{window.firstRows=[...document.querySelectorAll("[data-id]")].map(row=>Number(row.dataset.id))},[]);
                return null;
            }
            window.mount=(mode,options={},items=data)=>{
                document.body.style.height=mode==="window"?"auto":"100vh";
                root.render(mode==="external"?<External/>:
                    <><LegendList key={mode} ref={ref} data={items} estimatedItemSize={50} getFixedItemSize={fixed}
                    renderItem={renderItem} keyExtractor={keyExtractor} drawDistance={100} onUserScroll={()=>window.gestures++}
                    style={mode==="window"?{}:{width:320,height:200}} useWindowScroll={mode==="window"} {...options}/><FirstCommit key={mode+"-first"}/></>);
            };
            window.followState=()=>{
                const s=ref.current.getState();
                return [s.scroll,s.isFollowingEnd,s.isWithinMaintainScrollAtEndThreshold];
            };
            window.gestures=0;
            window.jump=(method,options)=>ref.current[method]({animated:false,...options});
            window.read=()=>{
                const s=ref.current.getState();
                return {offset:s.scroll,length:s.contentLength,start:s.start,end:s.end,
                    rows:[...document.querySelectorAll("[data-id]")].map(node=>{
                        const {top,left,width}=node.getBoundingClientRect();
                        return [+node.dataset.id,top,left,width];
                    }).filter(([,top])=>top<200&&top>-50).sort((a,b)=>a[1]-b[1]||a[0]-b[0])};
            };
        `,
        },
    });
    if (!reference) checkGraph(metafile, false);
    const page = await browser.newPage({ viewport: { width: 640, height: 640 } });
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    page.setDefaultTimeout(4000);
    try {
        await page.setContent("<style>body{margin:0}</style><main></main>");
        await page.addScriptTag({ content: outputFiles[0].text });
        const checks = [];
        const settle = () =>
            page.evaluate(async () => {
                for (let i = 0; i < 6; i++) await new Promise(requestAnimationFrame);
            });
        const capture = async (label) => {
            await settle();
            const result = await page.evaluate(() => window.read());
            assert.ok(result.rows.length, label + " has no rows");
            checks.push([label, result]);
        };
        const mount = async (...args) => {
            await page.evaluate((args) => window.mount(...args), args);
            await settle();
        };
        for (const dims of [[320, 200, false], [288, 230, false], [288, 230, true]]) {
            await page.evaluate((next) => window.accessories(next), dims);
            await settle();
            const labels = await page.evaluate(() => [...document.querySelectorAll("[data-probe]")].map((el) => el.dataset.probe).sort());
            assert.equal(labels.length, dims[2] ? 3 : 7);
            checks.push(["accessory hooks", dims, labels]);
        }
        for (const [name, indices, offset, positions] of [
            ["long", [0, 50, 80, 150], 0, [16340, 9340, 8900]],
            ["tall", [0, 50, 80, 150], 0, [0, 9340, 8390, 8420, 5000, 15290]],
            ["reverse", [0, 80, 50, 150], 0, [0, 9340, 6300, 3000]],
            ["offset", [0, 50, 80, 90, 150], 20, [0, 8310, 8400, 9270, 9320, 9340]],
        ]) {
            await page.evaluate((args) => window.longHeaders(...args), [name, indices, offset]);
            await settle();
            for (const pos of positions) {
                await page.evaluate((top) => window.jumpHeaders(top), pos);
                await settle();
                const result = await page.evaluate(() => window.readHeaders());
                assert.ok(result.rows.length && result.backdrops.length);
                checks.push([name, pos, result]);
            }
        }
        for (const columns of [0, 1.5, -2, 2]) {
            await mount("invalid-layout", { estimatedItemSize: -10, numColumns: columns });
            if (columns !== 2) await capture("invalid columns " + columns);
        }
        // After changing columns the reference keeps estimates for unseen rows.
        // The independent list already knows all 50 fixed rows are 50px high.
        for (const [label, estimate] of [["repacked", 4450], ["middle", 2800]]) {
            if (label === "middle") {
                await page.evaluate(() => window.jump("scrollToIndex", { index: 80, viewPosition: 0.5 }));
                await settle();
            }
            const { length, ...visible } = await page.evaluate(() => window.read());
            assert.equal(length, reference === built ? 2500 : estimate);
            checks.push([label, visible]);
        }
        await page.evaluate(() => window.jump("scrollToEnd", {}));
        await capture("repacked end");
        for (const kind of ["basic", "fixed", "types", "mixed"]) {
            await page.evaluate((kind) => window.measureCase(kind), kind);
            await settle();
            checks.push(["measured sizes", kind, await page.evaluate(() => window.measureRead())]);
            if (kind !== "fixed") {
                await page.evaluate(() => window.resizeMeasured());
                await settle();
                checks.push(["resized", kind, await page.evaluate(() => window.measureRead())]);
            }
            if (kind === "basic") {
                const size = () => page.evaluate(() => window.measureRead()[2][1][0]);
                await page.evaluate(() => {
                    document.querySelector("main").style.display = "none";
                    document.querySelector("[data-metric]").style.height = "65px";
                });
                await settle();
                assert.equal(await size(), 90, "a hidden row keeps its last measured height");
                await page.evaluate(() => {
                    document.querySelector("main").style.display = "";
                });
                await settle();
                assert.equal(await size(), 65, "a restored row reports its new height");
                await page.evaluate(() => {
                    document.querySelector("[data-metric]").style.height = "0px";
                });
                await settle();
                assert.equal(await size(), 0, "a visible empty row has a real zero height");
            }
        }
        for (const kind of ["none", "both", "zero", "short"]) {
            await page.evaluate((kind) => window.edgeFlags(kind), kind);
            await settle();
            for (const offset of kind === "short"
                ? [0]
                : [0, 100, 101, 99, 130, 100, 1500, 3700, 3699, 3701, 3670, 3701, 3799, 3800, 0]) {
                await page.evaluate((offset) => window.slide(offset), offset);
                await settle();
                checks.push([kind, offset, await page.evaluate(() => window.readFlags())]);
            }
        }
        for (const kind of ["regular", "zero"]) {
            await page.evaluate((kind) => window.loadCase(kind), kind);
            for (const action of [
                "initial",
                "append",
                "settle",
                "replace",
                "settle",
                "append",
                "settle",
                "append",
                "settle",
                "append",
                "settle",
                "append",
                "settle",
            ]) {
                if (action !== "initial") await page.evaluate((action) => window.loadAction(action), action);
                await settle();
                checks.push([kind, action, await page.evaluate(() => window.loadRead())]);
            }
        }
        await page.evaluate(() => window.recycleTest());
        await settle();
        const initial = await page.evaluate(() => ({
            mounted: window.reuse.mounted,
            recycled: window.reuse.recycled,
            rows: document.querySelectorAll("[data-slot]").length,
        }));
        assert.ok(initial.rows > 0);
        // The pinned implementation only fires on reassignment. V4 also sets up each mounted row.
        assert.equal(initial.mounted, reference === built ? initial.rows : 0);
        checks.push(["recycling mount", initial.recycled]);
        await page.evaluate(() => window.slide(2200));
        await settle();
        const beforeEdit = await page.evaluate(() => window.reuse);
        const recycled = await page.evaluate(() => {
            const cell = [...document.querySelectorAll('[data-reused="true"]')].find(
                (c) => Number(c.dataset.slot) >= 44,
            );
            if (!cell) throw Error("no visible reused row");
            cell.querySelector("button").click();
            return Number(cell.dataset.slot);
        });
        await settle();
        const edited = await page.evaluate((id) => {
            const cell = document.querySelector('[data-slot="' + id + '"]');
            const changed = Number(cell.dataset.value) - id;
            cell.querySelector("button:last-child").click();
            return changed;
        }, recycled);
        await settle();
        const preserved = await page.evaluate(
            (id) => Number(document.querySelector('[data-slot="' + id + '"]').dataset.value) - id,
            recycled,
        );
        assert.deepEqual(await page.evaluate(() => window.reuse), beforeEdit);
        checks.push(["recycled edits", edited, preserved]);
        await page.evaluate(() => window.slide(0));
        await settle();
        const lifecycle = await page.evaluate(() => {
            const { mounted, prev, recycled, cleaned, invalid } = window.reuse;
            return { mounted, prev, recycled, cleaned, invalid, rows: document.querySelectorAll("[data-slot]").length };
        });
        const { mounted, prev, recycled: reuses, cleaned, invalid, rows: liveRows } = lifecycle;
        if (reference === built) assert.equal(mounted + reuses - cleaned, liveRows);
        else assert.equal(mounted, 0);
        const result = [prev, reuses > 0, cleaned > 0, invalid];
        assert.deepEqual(result, [false, true, true, 0]);
        checks.push(["recycling lifecycle", result]);
        for (const standards of [false, true]) {
            if (standards) {
                await page.setContent("<!doctype html><style>body{margin:0}</style><main></main>");
                await page.addScriptTag({ content: outputFiles[0].text });
            }
            for (const height of [undefined, 90]) {
                for (const grown of [false, true]) {
                    await page.evaluate(([h, g]) => window.crossTest(h ?? undefined, g), [height, grown]);
                    await settle();
                    checks.push([
                        "horizontal height",
                        standards,
                        height,
                        grown,
                        await page.evaluate(() => window.crossState()),
                    ]);
                }
            }
        }
        for (const horizontal of [false, true]) {
            for (const hidden of [true, false]) {
                for (const padded of horizontal ? [false, true] : [false]) {
                    await page.evaluate((args) => window.styleCase(...args), [horizontal, hidden, padded]);
                    await settle();
                    await page.waitForTimeout(400);
                    checks.push([
                        "container styles",
                        horizontal,
                        hidden,
                        padded,
                        await page.evaluate(() => window.styleResult()),
                    ]);
                }
            }
        }
        for (const mode of ["vertical", "horizontal", "rtl", "window", "external"]) {
            await page.setContent(
                "<!doctype html><style>body{margin:0}</style>" +
                    (mode === "external"
                        ? '<div id="external" style="height:200px;overflow:auto"><main></main></div>'
                        : "<main></main>"),
            );
            await page.addScriptTag({ content: outputFiles[0].text });
            await page.evaluate((mode) => window.refCase(mode), mode);
            await settle();
            checks.push(["scroll ref", mode, await page.evaluate(() => window.refRead())]);
            // The pinned scrollToEnd goes to the start in rtl. The paint checks cover v4.
            for (let i = 0; i < (mode === "rtl" ? 3 : 4); i++) {
                await page.evaluate((i) => window.refAction(i), i);
                await settle();
                checks.push(["scroll ref", mode, i, await page.evaluate(() => window.refRead())]);
            }
        }
        await page.setContent("<!doctype html><style>body{margin:0}</style><main></main>");
        await page.addScriptTag({ content: outputFiles[0].text });
        await page.evaluate(() => window.gridSignals());
        await settle();
        assert.equal(await page.evaluate(() => window.seekTail()), 1500);
        await settle();
        checks.push([
            "grid tail",
            await page.evaluate(() =>
                Array.from(document.querySelectorAll('[data-last="true"]'), (n) => n.dataset.item),
            ),
        ]);
        await page.evaluate(() => window.listenTest());
        await settle();
        await page.evaluate(() => window.attachSignals());
        await settle();
        checks.push(["listeners after prepend", await page.evaluate(() => window.readSignals())]);
        await page.evaluate(() => window.slide(1100));
        await settle();
        const signals = await page.evaluate(() => {
            const snapshot = window.readSignals();
            window.stopSignals();
            window.slide(0);
            window.renderSignals();
            return snapshot;
        });
        assert.deepEqual(signals, { loads: 1, ready: 1, position: 100, size: 5050, edge: false });
        checks.push(["listeners after scroll", signals]);
        await settle();
        const afterRelease = await page.evaluate(() => window.readSignals());
        assert.deepEqual(afterRelease, signals);
        checks.push(["listeners removed", afterRelease]);
        await page.evaluate(() => window.subscribeTest(false));
        await settle();
        await page.evaluate(() => window.toggle(true));
        await settle();
        const visibility = () =>
            page.evaluate(() => window.notes.map(({ visible, amount }) => [visible.at(-1), amount.at(-1)]));
        const late = await visibility();
        assert.deepEqual(
            late,
            [
                [true, 100],
                [true, 100],
            ],
            "two late row subscriptions",
        );
        checks.push(["late hooks", late]);
        await page.evaluate(() => window.slide(35));
        await settle();
        checks.push(["partial row", await visibility()]);
        await page.evaluate(() => window.subscribeTest(true));
        await settle();
        assert.deepEqual(await page.evaluate(() => window.steps), []);
        await page.evaluate(() => window.slide(100));
        await settle();
        const scrolled = await page.evaluate(() => window.steps.at(-1));
        assert.deepEqual(scrolled, [2, 3, 4, 5], "scroll releases interaction gate");
        checks.push(["first interaction", scrolled]);
        await mount("chat", { maintainVisibleContentPosition: true });
        await page.evaluate(() => window.jump("scrollToOffset", { offset: 12 }));
        await capture("partial");
        const older = Array.from({ length: 120 }, (_, i) => i - 20).filter((i) => i !== 0);
        await mount("chat", { maintainVisibleContentPosition: true }, older);
        await capture("first anchor removed");
        const follow = { initialScrollAtEnd: true, maintainScrollAtEnd: { animated: true } };
        await mount("follow", follow);
        await mount(
            "follow",
            follow,
            Array.from({ length: 104 }, (_, i) => i),
        );
        await page.waitForFunction(() => window.read().offset === 5000);
        await capture("animated append");
        const keep = { maintainVisibleContentPosition: { data: true, autoscrollToTopThreshold: 40 } };
        await mount("prepend", keep);
        await page.evaluate(() => window.jump("scrollToOffset", { offset: 20 }));
        await mount(
            "prepend",
            keep,
            Array.from({ length: 102 }, (_, i) => i - 2),
        );
        await page.waitForFunction(() => window.read().offset === 0);
        await capture("animated prepend");
        for (const showImmediately of [true, false]) {
            await mount("first-" + showImmediately, {
                drawDistance: 0,
                showImmediately,
                estimatedListSize: { width: 320, height: 175 },
                initialScrollIndex: 10,
            });
            const rows = await page.evaluate(() => window.firstRows);
            assert.deepEqual(rows, showImmediately ? [10, 11, 12, 13] : []);
            checks.push(["first commit", rows]);
        }
        await mount("gesture", { "aria-label": "Feed", "data-surface": "test", tabIndex: 0 });
        const surface = page.locator('[data-surface="test"]');
        assert.equal(await surface.getAttribute("aria-label"), "Feed");
        assert.equal(await surface.getAttribute("tabindex"), "0");
        assert.equal(await surface.getAttribute("data"), null);
        await page.mouse.move(120, 120);
        await page.mouse.wheel(0, -100);
        await settle();
        assert.equal(await page.evaluate(() => window.gestures), 0);
        await page.mouse.wheel(0, 100);
        await page.waitForFunction(() => window.read().offset > 0);
        await page.evaluate(() => window.jump("scrollToOffset", { offset: 800, animated: true }));
        await settle();
        assert.equal(await page.evaluate(() => window.gestures), 1);
        checks.push(["gestures after command", await page.evaluate(() => window.gestures)]);
        const ownership = await surface.evaluate((node) => {
            const box = document.createElement("div");
            box.style.cssText = "position:absolute;top:0;height:60px;overflow:auto;width:120px";
            box.innerHTML = '<div style="height:400px"><input/></div>';
            node.appendChild(box);
            const counts = [];
            const wheel = (deltaY) => {
                box.firstChild.dispatchEvent(new WheelEvent("wheel", { deltaY, bubbles: true }));
                counts.push(window.gestures);
            };
            const key = (target, key) => {
                target.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }));
                counts.push(window.gestures);
            };
            box.scrollTop = 60;
            wheel(-40);
            key(box.firstChild, "ArrowUp");
            box.scrollTop = 0;
            box.style.overscrollBehavior = "contain";
            wheel(-30);
            box.style.overscrollBehavior = "auto";
            wheel(-22);
            wheel(-15);
            key(box.querySelector("input"), "Home");
            key(box.firstChild, "ArrowUp");
            box.remove();
            return counts;
        });
        assert.deepEqual(ownership, [1, 1, 1, 2, 2, 2, 3], "nested scrolling");
        checks.push(["nested wheel, keyboard and chaining", ownership]);
        for (const action of ["resume", "cancel", "navigate", "gesture"]) {
            const mode = "pause-" + action;
            const items = Array.from({ length: 110 }, (_, i) => i);
            const enabled = { maintainScrollAtEnd: true };
            const paused = { ...enabled, maintainScrollAtEnd: false };
            await mount(mode, enabled);
            await page.evaluate(() => window.jump("scrollToEnd"));
            const record = async (label) => {
                await settle();
                const state = await page.evaluate(() => window.followState());
                checks.push([mode, label, state]);
            };
            await record("initial");
            await mount(mode, paused);
            await mount(mode, paused, items);
            await record("paused");
            if (action === "navigate") await page.evaluate(() => window.jump("scrollToOffset", { offset: 1300 }));
            if (action === "cancel") await page.evaluate(() => window.jump("cancelScroll"));
            if (action === "gesture") await page.mouse.wheel(0, -50);
            await record("action");
            await mount(mode, enabled, items);
            await record("resumed");
        }
        await page.evaluate(() => window.homeTest());
        await page.waitForFunction(() => window.read().offset > 1000);
        await settle();
        await page.evaluate(() => window.jump("scrollToOffset", { offset: 14994 }));
        await settle();
        await page.evaluate(() => window.prepareHome());
        await page.keyboard.press("Home");
        await page.waitForFunction(() => window.read().offset === 0);
        await page.waitForTimeout(400);
        const home = await page.evaluate(() => {
            const first = document.querySelector('[data-id="0"]');
            const second = document.querySelector('[data-id="1"]');
            return [window.read().offset, first?.getBoundingClientRect().top, second?.getBoundingClientRect().height];
        });
        assert.deepEqual(home, [0, 16, 209]);
        checks.push(["Home through delayed measurements", home]);
        await mount("dataset", { dataKey: "a", initialScrollIndex: 30 });
        await capture("initial");
        await mount("dataset", { dataKey: "b", initialScrollIndex: 12 });
        await capture("dataset reset");
        await page.evaluate(() =>
            window.jump("scrollIndexIntoView", {
                index: 22,
                itemOffset: 10,
                itemLength: 20,
                viewportMargin: { start: 10, end: 15 },
            }),
        );
        await capture("view margins");
        await mount("short", { alignItemsAtEnd: true }, [1, 2, 3]);
        await capture("bottom aligned");
        await mount("space", { anchoredEndSpace: { anchorIndex: 98 } });
        await page.evaluate(() => window.jump("scrollToEnd", {}));
        await capture("anchored space");
        await mount("capped", { anchoredEndSpace: { anchorIndex: 98, anchorMaxSize: 15, anchorOffset: 10 } });
        await page.evaluate(() => window.jump("scrollToEnd", {}));
        await capture("capped anchor");
        await mount("padding", { contentContainerStyle: { paddingTop: 21, paddingBottom: 14 } });
        await page.evaluate(() => window.jump("scrollToIndex", { index: 44, viewOffset: 13 }));
        await capture("padding");
        const inset = { padding: 24, paddingLeft: "2rem", paddingRight: 10 };
        for (const [name, options] of [
            ["side padding", {}],
            ["pinned side padding", { stickyHeaderIndices: [0, 40, 80] }],
            ["grid side padding", { numColumns: 2 }],
            ["end side padding", { alignItemsAtEnd: true }],
        ]) {
            await mount(name, { contentContainerStyle: inset, ...options });
            await capture(name);
            // Leave the fast scroll layout before reading the rows again.
            await page.evaluate(() => window.jump("scrollToIndex", { index: 44 }));
            await page.waitForTimeout(100);
            await capture(name + " after a jump");
        }
        // Rows clip to their cells, so a rect alone doesn't show that a row is visible.
        for (const layout of [{ alignItems: "center" }, { alignItems: "flex-end" }, { flexDirection: "column" }]) {
            const name = "horizontal " + Object.values(layout)[0];
            await mount(name, { contentContainerStyle: { ...layout, paddingBlock: 8 }, horizontal: true });
            const visible = await page.evaluate(() => {
                const row = document.querySelector('[data-id="1"]');
                const { left, top } = row.getBoundingClientRect();
                return document.elementFromPoint(left + 2, top + 2) === row;
            });
            assert.ok(visible, name + " hides its rows");
        }
        await mount("content gap", { contentContainerStyle: { gap: 12 } });
        await page.evaluate(() => window.jump("scrollToIndex", { index: 44 }));
        await capture("content gap");
        for (const minHeight of [380, "160%"]) {
            await mount("minimum-" + minHeight, { contentContainerStyle: { minHeight } }, [0, 1]);
            for (const [method, options] of [
                ["scrollToEnd", {}],
                ["scrollToIndex", { index: 0, viewPosition: 0 }],
                ["scrollToOffset", { offset: 300 }],
            ]) {
                await page.evaluate(([method, options]) => window.jump(method, options), [method, options]);
                await settle();
                checks.push(["minimum", minHeight, method, await page.evaluate(() => window.read())]);
            }
        }
        await mount("window");
        await page.evaluate(() => window.jump("scrollToIndex", { index: 34 }));
        await capture("window");
        await page.evaluate(() => window.scrollTo(0, 0));
        await mount("external");
        for (const name of ["First", "Second", "First"]) {
            await page.getByText(name + ": row 250", { exact: true }).click();
            await settle();
            const top = await page.evaluate((name) => {
                const owner = document.querySelector("[data-scroll-owner]");
                const target = document.querySelector(
                    '[data-testid="' + name.toLowerCase() + '-list"] [data-row="250"]',
                );
                if (!target)
                    throw new Error(
                        JSON.stringify({
                            name,
                            scroll: owner.scrollTop,
                            lists: [...owner.querySelectorAll("[data-testid]")].map((el) => [
                                el.dataset.testid,
                                el.getBoundingClientRect().top,
                                el.clientHeight,
                                el.querySelector("[data-row]")?.dataset.row,
                            ]),
                        }),
                    );
                return target.getBoundingClientRect().top - owner.getBoundingClientRect().top - owner.clientTop;
            }, name);
            // Shared scroll owners store integral scroll offsets even when sibling heights are fractional.
            assert.ok(Math.abs(top) < 0.5, name + " aligned at " + top);
            checks.push([name, Math.abs(Math.round(top))]);
        }
        await page.setViewportSize({ width: 200, height: 200 });
        for (const mode of ["vertical", "horizontal", "grid", "leave", "refresh", "unmount"]) {
            await page.setContent(
                "<!doctype html><style>body{margin:0;overflow-anchor:none}::-webkit-scrollbar{display:none}</style><main></main>",
            );
            await page.addScriptTag({ content: outputFiles[0].text });
            const shift = (offset) =>
                page.evaluate(([h, y]) => window.scrollTo(h ? y : 0, h ? 0 : y), [mode === "horizontal", offset]);
            const record = async (label) =>
                checks.push(["window dwell", mode, label, await page.evaluate(() => window.dwellLog)]);
            await page.evaluate((mode) => window.dwellCase(mode), mode);
            await settle();
            await shift(300);
            await page.waitForTimeout(450);
            if (mode === "unmount") await page.evaluate(() => window.dwellEnd());
            else if (mode === "refresh") await page.evaluate((mode) => window.dwellCase(mode, true), mode);
            else await shift(mode === "leave" ? 1600 : 400);
            await page.waitForTimeout(500);
            await record("first");
            if (mode === "leave") {
                await shift(300);
                await page.waitForTimeout(450);
                await record("return");
            }
            await page.waitForTimeout(500);
            await record("last");
            if (mode !== "unmount") await page.evaluate(() => window.dwellEnd());
        }
        await page.setContent("<!doctype html><style>body{margin:0}</style><main></main>");
        // Hold automatic resize delivery to isolate explicit layout requests.
        await page.evaluate(() => {
            window.ResizeObserver = class extends ResizeObserver {
                constructor(callback) {
                    super((...args) => {
                        if (!window.paused) callback(...args);
                    });
                }
            };
        });
        await page.addScriptTag({ content: outputFiles[0].text });
        for (const horizontal of [false, true]) {
            await page.evaluate((h) => {
                window.paused = false;
                window.syncCase(h);
            }, horizontal);
            await settle();
            checks.push(["before", horizontal, await page.evaluate(() => window.manualRead())]);
            await page.evaluate((h) => {
                window.paused = true;
                window.forceSize(h);
            }, horizontal);
            await settle();
            checks.push(["after", horizontal, await page.evaluate(() => window.manualRead())]);
        }
        assert.deepEqual(errors, []);
        return checks;
    } finally {
        await page.close();
    }
}

async function runRegressionPages(browser, reference) {
    const checks = [];
    for (const name of ["pinned-data-commit", "sparse-layout"]) {
        const { outputFiles, metafile } = await esbuild.build({
            ...production,
            format: "esm",
            target: "es2022",
            metafile: true,
            jsx: "automatic",
            alias: {
                "@legendapp/list/react": reference ?? candidate(),
                react: resolve("example-web/node_modules/react"),
                "react-dom": resolve("example-web/node_modules/react-dom"),
            },
            entryPoints: [`example-web/qa/${name}.tsx`],
        });
        if (!reference) checkGraph(metafile, false);
        const page = await browser.newPage({ viewport: { width: 1200, height: 900 } });
        const errors = [];
        page.on("pageerror", (error) => errors.push(error.message));
        try {
            await page.route("**/*", (route) =>
                route.fulfill({
                    contentType: "text/html",
                    body: '<!DOCTYPE html><div id="root"></div><pre id="results"></pre><div id="test-host"></div>',
                }),
            );
            await page.goto("https://fixture.invalid/");
            await page.addScriptTag({ type: "module", content: outputFiles[0].text });
            await page.waitForSelector("#results[data-status]", { timeout: 65000 });
            const { results } = JSON.parse(await page.locator("#results").textContent());
            assert.deepEqual(errors, []);
            assert.equal(results.length, name === "sparse-layout" ? 44 : 5);
            assert.deepEqual(
                results.filter((row) => !row.passed),
                [],
                name + " failures",
            );
            checks.push(...results.map((row) => row.name));
        } finally {
            await page.close();
        }
    }
    return checks;
}

async function runLifecycle(browser, reference) {
    const { outputFiles, metafile } = await esbuild.build({
        ...production,
        metafile: true,
        jsx: "automatic",
        alias: {
            "@legendapp/list/react": reference ?? candidate(),
            react: resolve("example-web/node_modules/react"),
            "react-dom": resolve("example-web/node_modules/react-dom"),
        },
        stdin: {
            resolveDir: process.cwd(),
            loader: "tsx",
            contents: `
            import * as React from "react";
            import {createRoot} from "react-dom/client";
            import {LegendList,useAdaptiveRender,useAdaptiveRenderChange} from "@legendapp/list/react";
            import {createDataSource} from "./src/data-source";
            window.source=data=>createDataSource({getLength:()=>data.length,getItem:i=>data[i],getKey:i=>String(data[i])});
            const root=createRoot(document.querySelector("main"));
            const ref=React.createRef();
            const data=Array.from({length:100},(_,i)=>i);
            const log=window.events=[];
            const fixed=()=>50;
            function Item({item}){
                const mode = useAdaptiveRender();
                useAdaptiveRenderChange(next=>{if(item===0)log.push("item:"+next)});
                if(item===0 && !window.first)window.first=mode;
                return <div data-mode={mode} style={{height:50}}>{item}</div>;
            }
            const row=({item})=><Item item={item}/>;
            const adaptive={initialMode:"light",enterVelocity:0.001,exitVelocity:0,exitDelay:10000,onChange:(m,r)=>log.push(r+":"+m)};
            window.draw=(key,items="some",props={},enabled=false,version="a")=>root.render(<LegendList
                key={key} ref={ref} style={{height:200,width:300}} estimatedItemSize={50} getFixedItemSize={fixed}
                data={items==="none"?[]:data} dataKey={version} keyExtractor={String} renderItem={row}
                experimental_adaptiveRender={enabled?adaptive:undefined}
                onReady={()=>log.push("ready")} onLoad={()=>log.push("load")} {...props}/>);
            window.mounts=0;
            window.stale=[];
            function Label({item}){
                React.useLayoutEffect(()=>{window.mounts++},[]);
                return <div data-label={item.id} style={{height:50}}>{item.label}</div>;
            }
            const id=item=>String(item.id);
            window.replaceLabel=label=>window.draw("refresh","some",{
                data:[{id:0,label}],keyExtractor:id,recycleItems:false,
                renderItem:({item})=>{
                    if(item.label!==label)window.stale.push([item.label,label]);
                    return <Label item={item}/>;
                }
            });
            window.labels=()=>[...document.querySelectorAll("[data-label]")].map(node=>node.textContent);
            function Inbox({recycleItems}) {
                const [items,set]=React.useState(()=>Array.from({length:8},(_,id)=>({id,label:"old "+id})));
                const seen=React.useCallback(({viewableItems})=>{
                    const ids=new Set(viewableItems.map(token=>token.item.id));
                    set(previous=>{
                        let changed=false;
                        const next=previous.map(item=>{
                            if(item.unread && ids.has(item.id)){
                                changed=true;
                                return {id:item.id,label:"read "+item.id};
                            }
                            return item;
                        });
                        return changed?next:previous;
                    });
                },[]);
                window.prepend=()=>set(old=>[-3,-2,-1].map(id=>({id,label:"unread "+id,unread:true})).concat(old));
                return <LegendList ref={ref} data={items} keyExtractor={id} getFixedItemSize={fixed}
                    style={{height:100,width:320}} drawDistance={0} estimatedItemSize={50}
                    maintainVisibleContentPosition onViewableItemsChanged={seen} recycleItems={recycleItems}
                    renderItem={({item})=><Label item={item}/>}/>;
            }
            window.inbox=recycle=>root.render(<Inbox key={String(recycle)} recycleItems={recycle}/>);
            window.toTop=()=>ref.current.scrollToOffset({animated:false,offset:0});
            window.sample=()=>[log.splice(0),window.first??null,document.querySelector("[data-mode]")?.dataset.mode??null];
            window.node=()=>ref.current.getScrollableNode();
            window.offset=()=>ref.current.getState().scroll;
        `,
        },
    });
    if (!reference) checkGraph(metafile, false);
    const page = await browser.newPage({ viewport: { width: 800, height: 600 } });
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    try {
        await page.setContent("<!DOCTYPE html><main></main>");
        await page.addScriptTag({ content: outputFiles[0].text });
        const values = await page.evaluate(async () => {
            const rows = [];
            async function sample(label) {
                for (let i = 0; i < 10; i++) await new Promise(requestAnimationFrame);
                rows.push([label, ...window.sample()]);
            }
            for (const [key, props] of Object.entries({
                empty: {},
                offset: { initialScrollOffset: 0 },
                index: { initialScrollIndex: 0 },
                end: { initialScrollAtEnd: true },
            })) {
                window.first = undefined;
                window.draw(key, "none", props);
                await sample(key);
                window.draw(key, "some", props);
                await sample(key + " filled");
            }
            window.first = undefined;
            window.draw("mode", "some", {}, true);
            await sample("initial adaptive");
            window.node().scrollTop = 500;
            await sample("fast scroll");
            window.draw("mode", "some", {}, false);
            await sample("disable adaptive");
            window.draw("mode", "some", {}, false, "b");
            await sample("replace dataKey");

            const items = Array.from({ length: 30 }, (_, i) => i);
            const settle = async () => {
                for (let i = 0; i < 6; i++) await new Promise(requestAnimationFrame);
            };
            for (const [id, removed] of Object.entries({
                preceding: [10],
                partial: [11],
                full: [12],
                second: [13],
                middle: [12, 13],
                last: [11, 12, 13],
                visible: [11, 12, 13, 14],
                fullAndLast: [12, 13, 14],
            })) {
                for (const position of [550, 575]) {
                    const key = id + position;
                    const mount = (data) =>
                        window.draw(key, "some", {
                            data,
                            maintainVisibleContentPosition: true,
                            recycleItems: true,
                            style: { width: 250, height: 150 },
                        });
                    mount(items);
                    await settle();
                    window.node().scrollTop = 1100;
                    await settle();
                    window.node().scrollTop = position;
                    await settle();
                    mount([-2, -1, ...items.filter((item) => !removed.includes(item))]);
                    await settle();
                    const top = window.node().getBoundingClientRect().top;
                    const onscreen = Array.from(document.querySelectorAll("[data-mode]"), (element) => [
                        Number(element.textContent),
                        element.getBoundingClientRect().top - top,
                    ])
                        .filter(([, y]) => y > -50 && y < 150)
                        .sort((a, b) => a[1] - b[1]);
                    rows.push([key, window.offset(), window.node().scrollTop, onscreen]);
                }
            }
            for (const kind of ["array", "replace", "batch"]) {
                for (const move of [true, false]) {
                    const key = kind + String(move);
                    const store = items.slice();
                    const source = kind === "array" ? undefined : window.source(store);
                    const mount = (data) =>
                        window.draw(key, "some", {
                            data: source ? undefined : data,
                            dataSource: source,
                            maintainVisibleContentPosition: true,
                            style: { height: 150, width: 250 },
                        });
                    mount(items);
                    await settle();
                    window.node().scrollTop = 575;
                    await settle();
                    const after = items.slice();
                    if (move) after.splice(5, 0, ...after.splice(11, 1));
                    else after.splice(12, 1);
                    if (source) store.splice(0, store.length, ...after);
                    if (kind === "batch")
                        source.batch(() => {
                            if (move) source.move(11, 5);
                            else source.remove(12, 1);
                        });
                    else if (source) source.reset();
                    else mount(after);
                    await settle();
                    rows.push([key, window.offset(), window.node().scrollTop]);
                }
            }
            for (const offset of [500, 505, 510, 511, 525]) {
                const store = items.slice();
                const source = window.source(store);
                const marks = [];
                window.draw("batch" + offset, "some", {
                    data: undefined,
                    dataSource: source,
                    maintainVisibleContentPosition: true,
                    initialScrollOffset: offset,
                });
                await settle();
                marks.push(window.offset());
                store.splice(0, store.length, ...items.map((i) => i - 2));
                source.reset();
                await settle();
                marks.push(window.offset());
                store.unshift(-4, -3);
                source.insert(0, 2);
                await settle();
                marks.push(window.offset());
                source.batch(() => {
                    store.splice(0, 2);
                    store.splice(5, 0, ...store.splice(12, 1));
                    source.remove(0, 2);
                    source.move(12, 5);
                    source.update(5, 1, "preserve");
                });
                await settle();
                rows.push(["subsequent" + offset, marks, window.offset(), window.node().scrollTop]);
            }
            for (const label of ["alpha", "beta", "gamma"]) {
                window.replaceLabel(label);
                await settle();
                rows.push(["same key " + label, window.labels(), window.mounts]);
            }
            for (const recycle of [false, true]) {
                window.inbox(recycle);
                await settle();
                window.prepend();
                await settle();
                const before = window.labels().includes("read -3");
                await window.toTop();
                await settle();
                const labels = window.labels();
                rows.push(["inbox " + recycle, before, labels.includes("read -3"), labels.includes("read -2"), labels.includes("unread -3")]);
            }
            return rows;
        });
        assert.deepEqual(errors, []);
        if (!reference) assert.deepEqual(await page.evaluate(() => window.stale), []);
        for (const check of values.slice(-2)) assert.deepEqual(check.slice(1), [false, true, true, false], check[0]);
        return values;
    } finally {
        await page.close();
    }
}

async function runEndChanges(browser, reference) {
    const { outputFiles, metafile } = await esbuild.build({
        ...production,
        metafile: true,
        jsx: "automatic",
        alias: {
            "@legendapp/list/react": reference ?? candidate(),
            react: resolve("example-web/node_modules/react"),
            "react-dom": resolve("example-web/node_modules/react-dom"),
        },
        entryPoints: ["example-web/src/fixtures/dataChangeEndEntry.tsx"],
    });
    if (!reference) checkGraph(metafile, false);
    const results = [];
    for (const gated of [false, true]) {
        const page = await browser.newPage({ viewport: { width: 1200, height: 900 } });
        const errors = [];
        page.on("pageerror", (error) => errors.push(error.message));
        page.setDefaultTimeout(5000);
        try {
            await page.route("**/*", (route) =>
                route.fulfill({
                    contentType: "text/html",
                    body: '<!DOCTYPE html><body style="margin:0"><div id="root"></div></body>',
                }),
            );
            for (const action of ["append", "replace", "swap", "grow", "ack"]) {
                await page.goto("https://fixture.invalid/" + (gated ? "?gated" : ""));
                await page.addScriptTag({ content: outputFiles[0].text });
                await page.waitForFunction(() => window.dataChangeEnd.list?.getState().isAtEnd);
                const state = await page.evaluate(async (action) => {
                    const fixture = window.dataChangeEnd;
                    const wait = async () => {
                        for (let i = 0; i < 12; i++) await new Promise(requestAnimationFrame);
                    };
                    await wait();
                    fixture.mutate(action);
                    await wait();
                    const list = fixture.list;
                    const node = list.getScrollableNode();
                    return [list.getState().isAtEnd, node.scrollHeight - node.scrollTop - node.clientHeight];
                }, action);
                assert.equal(state[0], true, JSON.stringify({ gated, action, state }));
                assert.ok(Math.abs(state[1]) <= 1, JSON.stringify({ gated, action, state }));
                results.push([gated, action, state[0]]);
            }
            assert.deepEqual(errors, []);
        } finally {
            await page.close();
        }
    }
    return results;
}

// Sparse jumps past 2^24 px must keep every row hit-testable while the fling layer holds the window.
async function runLargeOffsets(browser, reference) {
    const { outputFiles } = await esbuild.build({
        ...production,
        jsx: "automatic",
        alias: {
            "@legendapp/list/react": reference ?? candidate(),
            react: resolve("example-web/node_modules/react"),
            "react-dom": resolve("example-web/node_modules/react-dom"),
        },
        stdin: {
            resolveDir: process.cwd(),
            loader: "tsx",
            contents: `
            import * as React from "react";
            import { createRoot } from "react-dom/client";
            import { LegendList } from "@legendapp/list/react";
            const data = Array.from({ length: 1000000 }, (_, i) => i);
            window.ref = React.createRef();
            const root = createRoot(document.querySelector("main"));
            window.show = (alignItemsAtEnd) => root.render(
                <LegendList key={String(alignItemsAtEnd)} ref={window.ref} data={data} estimatedItemSize={24}
                    alignItemsAtEnd={alignItemsAtEnd} getFixedItemSize={() => 24}
                    keyExtractor={String} style={{ height: 480 }}
                    renderItem={({ item }) => <div data-id={item} style={{ height: 24 }}>{item}</div>} />);
        `,
        },
    });
    const page = await browser.newPage({ viewport: { width: 400, height: 600 } });
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    page.setDefaultTimeout(5000);
    try {
        await page.setContent("<style>body{margin:0}</style><main></main>");
        await page.addScriptTag({ content: outputFiles[0].text });
        const results = [];
        for (const alignItemsAtEnd of [false, true]) {
            await page.evaluate((value) => window.show(value), alignItemsAtEnd);
            await page.waitForFunction(
                () => window.ref.current?.getScrollableNode().scrollTop === 0 && document.querySelector('[data-id="19"]'),
            );
            let pinned = 0;
            // Each jump is followed by a small step that reuses the window before the refill.
            for (const offset of [16320000, 16320008, 16800000, 16800008, 17280000, 17280012]) {
                const sample = await page.evaluate(async (offset) => {
                    const node = window.ref.current.getScrollableNode();
                    await new Promise(requestAnimationFrame);
                    node.scrollTop = offset;
                    await new Promise(requestAnimationFrame);
                    const layer = document.querySelector(".legend-list-content-container")?.firstElementChild;
                    const top = node.scrollTop;
                    let missed = 0;
                    for (let y = 0; y < 480; y++) {
                        const id = document.elementFromPoint(10, y)?.closest("[data-id]")?.dataset.id;
                        if (Number(id) !== Math.floor((top + y) / 24)) missed++;
                    }
                    return [node.scrollTop, missed, layer?.style.position === "sticky"];
                }, offset);
                if (sample[2]) pinned++;
                results.push(sample.slice(0, 2));
                assert.deepEqual(sample.slice(0, 2), [offset, 0], "rows missed by hit testing");
            }
            if (!reference) assert.ok(pinned >= 3, "jumps should sample the pinned fling layer");
        }
        assert.deepEqual(errors, []);
        return results;
    } finally {
        await page.close();
    }
}

// Instant end jumps from the top must reach the measured end when final rows differ from estimates.
async function runMeasuredEnd(browser, reference) {
    const entry = reference ?? candidate();
    const { outputFiles } = await esbuild.build({
        ...production,
        alias: {
            "@legendapp/list/react": entry,
            react: resolve("example-web/node_modules/react"),
            "react-dom": resolve("example-web/node_modules/react-dom"),
        },
        stdin: {
            resolveDir: process.cwd(),
            loader: "tsx",
            contents: `
            import * as React from "react";
            import { createRoot } from "react-dom/client";
            import { LegendList } from ${JSON.stringify(entry)};
            const root = createRoot(document.querySelector("main"));
            window.mount = (base) => new Promise((done) => {
                const ref = React.createRef();
                function App() {
                    const [data, setData] = React.useState(() => Array.from({length: 200}, (_, i) => i));
                    window.list = { ref, append: () => setData((d) => [...d, d.length]) };
                    React.useEffect(() => done(), []);
                    return <LegendList key={base} ref={ref} data={data} keyExtractor={String} estimatedItemSize={50}
                        recycleItems style={{height:300,width:320}}
                        renderItem={({item}) => <div data-row={item} style={{height: base + (item % 3) * base / 2}}>{item}</div>} />;
                }
                root.render(<App key={base} />);
            });
        `,
        },
    });
    const page = await browser.newPage();
    page.setDefaultTimeout(4000);
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.setContent('<style>body{margin:0}</style><main style="display:flex;width:320px;height:300px"></main>');
    await page.addScriptTag({ content: outputFiles[0].text });
    const settle = () =>
        page.evaluate(async () => {
            for (let i = 0; i < 30; i++) await new Promise(requestAnimationFrame);
            const node = window.list.ref.current.getScrollableNode();
            return [node.scrollHeight - node.clientHeight - node.scrollTop, window.list.ref.current.getState().isAtEnd];
        });
    const results = [];
    // Rows measuring taller (40-80) and shorter (20-40) than the estimate.
    for (const base of [40, 20]) {
        await page.evaluate((base) => window.mount(base), base);
        await page.evaluate(() => window.list.ref.current.scrollToEnd({ animated: false }));
        const landed = await settle();
        assert.ok(Math.abs(landed[0]) <= 1 && landed[1], JSON.stringify({ base, landed }));
        results.push([base, landed[1]]);
        // A later append does not pull a list without maintainScrollAtEnd back to the end.
        await page.evaluate(() => window.list.append());
        const appended = await settle();
        assert.ok(appended[0] >= base, JSON.stringify({ base, appended }));
        results.push([base, appended[1]]);
    }
    // A wheel gesture during the landing keeps the user's position.
    await page.evaluate(() => window.mount(40));
    await page.mouse.move(100, 100);
    await page.evaluate(() => {
        void window.list.ref.current.scrollToEnd({ animated: false });
    });
    await page.mouse.wheel(0, -600);
    const cancelled = await settle();
    assert.ok(cancelled[0] >= 300, JSON.stringify({ cancelled }));
    results.push(["wheel", cancelled[1]]);
    // A correct final offset can hide a gap for a single refresh in a recycled window.
    if (!reference || reference === built) {
        await page.evaluate(() => window.mount(20));
        await settle();
        const flight = await page.evaluate(async () => {
            const list = window.list.ref.current;
            const host = list.getScrollableNode();
            let worst = 0, moving = 0, last = host.scrollTop, done = false;
            void list.scrollToIndex({ index: 180, animated: true, viewPosition: 0 }).then(() => { done = true; });
            for (let i = 0; i < 100 && !done; i++) {
                await new Promise(requestAnimationFrame);
                if (host.scrollTop === last) continue;
                last = host.scrollTop;
                moving++;
                const box = host.getBoundingClientRect();
                const rows = Array.from(host.querySelectorAll("[data-row]"), (node) => node.getBoundingClientRect())
                    .filter((row) => row.bottom > box.top && row.top < box.bottom)
                    .sort((a, b) => a.top - b.top);
                worst = Math.max(worst, (rows[0]?.top ?? box.bottom) - box.top, box.bottom - (rows.at(-1)?.bottom ?? box.top));
                for (let j = 1; j < rows.length; j++)
                    worst = Math.max(worst, Math.abs(rows[j].top - rows[j - 1].bottom));
            }
            return { done, moving, worst };
        });
        assert.ok(flight.done && flight.moving > 1 && flight.worst <= 1, JSON.stringify(flight));
        // A scrollbar jump to the end lands on estimated rows. One jump stays at the end while they measure.
        await page.evaluate(() => window.mount(40));
        await settle();
        const jumped = await page.evaluate(async () => {
            const host = window.list.ref.current.getScrollableNode();
            const before = host.scrollHeight;
            host.scrollTop = host.scrollHeight;
            for (let i = 0; i < 30; i++) await new Promise(requestAnimationFrame);
            return { before, grown: host.scrollHeight - before, gap: host.scrollHeight - host.clientHeight - host.scrollTop };
        });
        assert.ok(jumped.grown > 0 && Math.abs(jumped.gap) <= 1, JSON.stringify({ jumped }));
        // A browser smooth scroll survives measurement corrections above the viewport.
        await page.evaluate(() => window.mount(40));
        await settle();
        const smooth = await page.evaluate(async () => {
            const host = window.list.ref.current.getScrollableNode();
            host.scrollTop = 3000;
            for (let i = 0; i < 30; i++) await new Promise(requestAnimationFrame);
            const from = host.scrollTop;
            const ended = new Promise((done) => host.addEventListener("scrollend", done, { once: true }));
            host.scrollTo({ top: 0, behavior: "smooth" });
            await Promise.race([ended, new Promise((done) => setTimeout(done, 3000))]);
            for (let i = 0; i < 10; i++) await new Promise(requestAnimationFrame);
            return { from, top: host.scrollTop };
        });
        assert.ok(smooth.from >= 2000 && smooth.top <= 1, JSON.stringify({ smooth }));
    }
    assert.deepEqual(errors, []);
    await page.close();
    return results;
}

// Moving rows must not repaint their positioned descendants. Rows whose real heights differ from the
// estimate are corrected while scrolling, which moves every following row. Without an isolating row
// wrapper Chromium repaints each moved row's positioned descendants separately: an App A chat scroll
// painted 8,327 times against 529 on the reference. Count Paint trace events on the reference first,
// then require the candidate to stay within a small margin of it.
let referencePaints;
async function runPaintWork(browser, reference) {
    const { outputFiles } = await esbuild.build({
        ...production,
        jsx: "automatic",
        alias: {
            "@legendapp/list/react": reference ?? candidate(),
            react: resolve("example-web/node_modules/react"),
            "react-dom": resolve("example-web/node_modules/react-dom"),
        },
        stdin: {
            resolveDir: process.cwd(),
            loader: "tsx",
            contents: `
            import * as React from "react";
            import { createRoot } from "react-dom/client";
            import { LegendList } from "@legendapp/list/react";
            const ref = React.createRef();
            const data = Array.from({ length: 400 }, (_, i) => i);
            const badge = (side) => ({ position: "absolute", [side]: 4, top: 4, width: 20, height: 20, background: "#888" });
            const Row = ({ item }) => (
                <div data-row={item} style={{ height: 40 + ((item * 37) % 5) * 12, position: "relative" }}>
                    {"row " + item}
                    <div style={badge("left")} />
                    <div style={badge("right")} />
                </div>
            );
            createRoot(document.querySelector("main")).render(<LegendList ref={ref} data={data} keyExtractor={String}
                estimatedItemSize={60} drawDistance={250} recycleItems maintainVisibleContentPosition
                style={{ height: 600, width: 360 }} renderItem={({ item }) => <Row item={item} />} />);
            window.list = ref;
        `,
        },
    });
    const page = await browser.newPage({ viewport: { width: 400, height: 700 } });
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    page.setDefaultTimeout(5000);
    try {
        await page.setContent(`<style>body{margin:0}</style><main style="width:360px;height:600px"></main>`);
        await page.addScriptTag({ content: outputFiles[0].text });
        await page.waitForFunction(() => window.list.current?.getScrollableNode());
        const frames = (count) =>
            page.evaluate(async (count) => {
                for (let i = 0; i < count; i++) await new Promise(requestAnimationFrame);
            }, count);
        await frames(10);
        const session = await page.context().newCDPSession(page);
        const events = [];
        session.on("Tracing.dataCollected", ({ value }) => events.push(...value));
        const done = new Promise((ok) => session.once("Tracing.tracingComplete", ok));
        await session.send("Tracing.start", { traceConfig: { includedCategories: ["devtools.timeline"] } });
        const shape = await page.evaluate(async () => {
            const host = window.list.current.getScrollableNode();
            const step = async (top) => {
                host.scrollTop = top;
                await new Promise(requestAnimationFrame);
            };
            for (let i = 1; i <= 60; i++) await step(i * 120);
            const far = Math.min(...Array.from(document.querySelectorAll("[data-row]"), (node) => +node.dataset.row));
            for (let i = 59; i >= 0; i--) await step(i * 120);
            for (let i = 0; i < 10; i++) await new Promise(requestAnimationFrame);
            const first = host.querySelector('[data-row="0"]')?.getBoundingClientRect().top;
            return { far: Number.isFinite(far) && far > 100, top: host.scrollTop, first: first === host.getBoundingClientRect().top };
        });
        await session.send("Tracing.end");
        await done;
        await session.detach();
        const paints = events.filter((event) => event.name === "Paint").length;
        assert.deepEqual(errors, []);
        assert.ok(shape.far && shape.top === 0 && shape.first, JSON.stringify(shape));
        assert.ok(paints > 0, "The Chrome trace did not capture row paints");
        if (reference && reference !== built) referencePaints = paints;
        else assert.ok(paints <= referencePaints * 1.25, JSON.stringify({ paints, referencePaints }));
        console.log("Paint events", paints);
        return [shape.far, shape.top, shape.first];
    } finally {
        await page.close();
    }
}

const browser = await chromium.launch({ channel: process.env.LIST_BROWSER_CHANNEL ?? "chrome" });
const dir = mkdtempSync(join(tmpdir(), "legend-list-reference-"));
try {
    const archive = execFileSync("git", ["archive", base, "src", "tsconfig.json"], { maxBuffer: 5000000 });
    execFileSync("tar", ["-xf", "-", "-C", dir], { input: archive });
    const pinned = join(dir, "src/react.ts");
    for (const scenario of [
        run,
        runFull,
        runPolicies,
        runEndChanges,
        runLargeOffsets,
        runMeasuredEnd,
        runRegressionPages,
        runLifecycle,
        runPaintWork,
    ]) {
        const reference = await scenario(browser, pinned);
        const actual = await scenario(browser, built);
        assert.deepEqual(actual, reference);
        console.log(browser.version(), scenario.name, reference.length, "independent checkpoints matched");
    }
    for (const native of [false, true]) {
        console.log(
            native ? "native" : "web",
            "minified and gzip bytes",
            "reference",
            await measureReference(native, dir),
            "independent",
            await measure(native, false),
            "with collection",
            await measure(native, true),
        );
    }
} finally {
    await browser.close();
    rmSync(dir, { recursive: true, force: true });
}
