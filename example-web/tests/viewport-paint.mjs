// Check what each frame paints. A test renderer has no layout, so these run in a browser.
// Run from the package root. Set PLAYWRIGHT_MODULE if Playwright is not installed here.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { candidate } from "./viewport-bundle.mjs";

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || "playwright");
const require = createRequire(import.meta.url);
const esbuild = createRequire(require.resolve("tsup"))("esbuild");
const entry = process.env.LIST_ENTRY ? resolve(process.env.LIST_ENTRY) : candidate();

const { outputFiles } = await esbuild.build({
    alias: { react: resolve("example-web/node_modules/react"), "react-dom": resolve("example-web/node_modules/react-dom") },
    bundle: true,
    format: "iife",
    define: { __DEV__: "false", "process.env.NODE_ENV": '"production"' },
    stdin: {
        contents: `
        import * as React from "react";
        import { flushSync } from "react-dom";
        import { createRoot } from "react-dom/client";
        import { LegendList } from ${JSON.stringify(entry)};
        const root = createRoot(document.querySelector("main"));
        const rows = (length, size) => Array.from({ length }, (_, id) => ({ id, size: size(id) }));
        const Row = ({ item }) => <div data-row={item.id} style={{ height: item.size }}>{item.id}</div>;
        const shared = { keyExtractor: (item) => String(item.id), renderItem: ({ item }) => <Row item={item} /> };
        const style = { height: 400, width: 300 };
        window.ref = React.createRef();
        window.scroller = React.createRef();
        window.scrolls = 0;
        window.render = (name) => {
            if (name === "content") root.render(<LegendList {...shared} key={name} data={rows(4, () => 40)} estimatedItemSize={40} style={{ maxHeight: 400, width: 300 }} />);
            if (name === "children") root.render(<LegendList key={name} estimatedItemSize={40} style={{ maxHeight: 400, width: 300 }}>{rows(4, () => 40).map((item) => <Row item={item} key={item.id} />)}</LegendList>);
            if (name.startsWith("space")) {
                const horizontal = name !== "space vertical";
                root.render(<div dir={name === "space rtl" ? "rtl" : undefined} key={name}><LegendList {...shared} ref={ref} data={rows(10, () => 200)} estimatedItemSize={200} horizontal={horizontal}
                    anchoredEndSpace={{ anchorIndex: 9 }} rtl={name === "space rtl"} renderItem={({ item }) => <div data-row={item.id} style={{ height: 200, width: 200 }} />}
                    style={{ boxSizing: "border-box", display: "flex", flexDirection: horizontal ? "row" : "column", height: 400, padding: 20, width: 600 }} /></div>);
            }
            if (name.startsWith("padding")) {
                const horizontal = name.endsWith("horizontal");
                window.pad = (props) => flushSync(() => root.render(<LegendList {...shared} {...props} key={name} ref={ref} data={rows(props.empty ? 0 : 20, () => 100)} estimatedItemSize={100} horizontal={horizontal} ListEmptyComponent={<i>empty</i>}
                    renderItem={({ item }) => <div data-row={item.id} style={{ height: 100, width: 100 }} />} style={{ height: 400, width: 400, ...props.style }} />));
            }
            if (name.startsWith("direction")) {
                const [, page, prop, owner] = name.split(" ");
                // The window follows the body. The other direction on the root element must not matter.
                document.body.dir = page;
                document.documentElement.dir = page === "rtl" ? "ltr" : "rtl";
                window.scrollTo(0, 0);
                const App = () => {
                    const [outer, setOuter] = React.useState(null);
                    const list = <LegendList {...shared} ref={ref} refScrollView={scroller} data={rows(20, () => 200)} estimatedItemSize={200} horizontal
                        ItemSeparatorComponent={() => <div data-separator style={{ height: 200, width: 0 }} />} stickyHeaderIndices={[0]}
                        rtl={{ none: undefined, off: false, on: true }[prop]} renderItem={({ item }) => <div data-row={item.id} style={{ height: 200, width: 200 }} />}
                        scrollElement={owner === "element" ? outer : undefined} style={{ height: 200 }} useWindowScroll={owner === "window"} />;
                    return owner === "element" ? <div ref={setOuter} style={{ overflow: "auto" }}>{outer && list}</div> : list;
                };
                root.render(<App key={name} />);
            }
            if (name === "shadows") root.render(<LegendList {...shared} key={name} data={rows(4, () => 40)} estimatedItemSize={40} style={style}
                renderItem={({ item }) => item.id === 1 ? <div data-row={1} style={{ boxShadow: "0 0 0 10px rgb(255, 0, 0)", height: 40, margin: "0 20px" }} /> : <Row item={item} />} />);
            if (name === "wrap") {
                const text = "words that wrap onto fewer lines in a wider list ".repeat(4);
                // Resize without a render, as when the user drags a sidebar.
                window.widen = (width) => { document.querySelector("#wrap").style.width = width + "px"; };
                root.render(<div id="wrap" key={name} style={{ width: 200 }}><LegendList ref={ref} data={rows(60, () => 0)} estimatedItemSize={80} initialScrollAtEnd maintainScrollAtEnd
                    keyExtractor={shared.keyExtractor} renderItem={({ item }) => <div data-row={item.id}>{text}</div>} style={{ height: 400 }} /></div>);
            }
            if (name === "report" || name === "throws") {
                window.calls = 0;
                const Report = () => {
                    const [size, grow] = React.useState(50);
                    window.grow = grow;
                    return <LegendList {...shared} ref={ref} data={rows(60, (id) => (id === 2 ? size : 50))} estimatedItemSize={50} style={style}
                        onContentSizeChange={(_, height) => { window.reported = height; }}
                        onItemSizeChanged={name === "throws" ? ({ size }) => { if (size === 90) { window.calls++; throw Error("callback"); } } : undefined} />;
                };
                root.render(<Report key={name} />);
            }
            if (name === "aligned") {
                const Aligned = () => {
                    const [size, grow] = React.useState(50);
                    window.grow = grow;
                    return <LegendList {...shared} data={rows(4, (id) => (id === 3 ? size : 50))} alignItemsAtEnd estimatedItemSize={50} style={{ maxHeight: 400, width: 300 }} />;
                };
                root.render(<Aligned key={name} />);
            }
            if (name === "tall") root.render(<LegendList {...shared} key={name} ref={ref} data={rows(60, () => 900)} estimatedItemSize={300} drawDistance={300} style={style} />);
            if (name === "mixed") root.render(<LegendList {...shared} key={name} ref={ref} data={rows(120, (id) => (id % 3 ? 30 : 700))} estimatedItemSize={100} drawDistance={200} style={style} />);
            if (name === "header scaled") {
                const Scaled = () => {
                    const [size, grow] = React.useState(40);
                    const [horizontal, turn] = React.useState(false);
                    Object.assign(window, { grow, turn });
                    return <div style={{ transform: "scale(0.99)" }}><LegendList {...shared} data={rows(60, () => 50)} estimatedItemSize={50} horizontal={horizontal}
                        ListHeaderComponent={<div style={{ height: size, width: size }} />} style={style} /></div>;
                };
                root.render(<Scaled key={name} />);
            }
            if (name === "header") {
                const Header = () => {
                    const [size, grow] = React.useState(40);
                    window.grow = grow;
                    return <div style={{ height: size }}>header</div>;
                };
                root.render(<LegendList {...shared} key={name} ref={ref} data={rows(60, () => 50)} estimatedItemSize={50} ListHeaderComponent={Header} style={style} />);
            }
            if (name === "shrink") {
                const Shrink = ({ height, padding }) => {
                    const [size, grow] = React.useState(300);
                    window.grow = grow;
                    const data = React.useMemo(() => rows(height ? 60 : 3, () => 50), []);
                    return <LegendList keyExtractor={shared.keyExtractor} ref={ref} data={data} drawDistance={0} estimatedItemSize={50} extraData={size}
                        renderItem={({ item }) => <Row item={item.id ? item : { ...item, size }} />} style={{ boxSizing: "border-box", height, maxHeight: 1200, padding, width: 300 }} />;
                };
                root.render(<Shrink key={name} height={400} />);
                window.auto = (padding) => root.render(<Shrink key={"auto" + padding} padding={padding} />);
            }
            if (name === "remount") {
                const Hosted = () => {
                    const [host, remount] = React.useState(0);
                    window.remount = () => flushSync(() => remount(1));
                    return <LegendList {...shared} ref={ref} data={rows(200, () => 50)} estimatedItemSize={50} onScroll={() => { window.scrolls++; }}
                        renderScrollComponent={(props) => <div {...props} key={host} style={{ ...props.style, overflowY: "auto" }} />} style={style} />;
                };
                root.render(<Hosted key={name} />);
            }
            if (name === "pinned") root.render(<LegendList {...shared} key={name} ref={ref} data={rows(200, () => 50)} estimatedItemSize={50} alwaysRender={{ indices: [0, 199] }} style={style} />);
            if (name === "chat") {
                window.grow = undefined;
                const Chat = () => {
                    const [size, grow] = React.useState(60);
                    const [end, growFooter] = React.useState(20);
                    window.grow = grow;
                    // The footer's update is still pending when the list commits the resized row.
                    window.growBoth = (row, footer) => { flushSync(() => grow(row)); growFooter(footer); };
                    const data = React.useMemo(() => rows(40, () => 60), []);
                    return <LegendList key={name} ref={ref} data={data} estimatedItemSize={60} initialScrollAtEnd maintainScrollAtEnd extraData={size} keyExtractor={shared.keyExtractor}
                        ListFooterComponent={<div style={{ height: end }}>footer</div>}
                        renderItem={({ item }) => <Row item={item.id === 38 ? { ...item, size } : item} />} style={style} />;
                };
                root.render(<Chat key="chat" />);
            }
            if (name === "thread") {
                const Thread = () => {
                    const [open, setOpen] = React.useState(false);
                    window.open = () => flushSync(() => setOpen(true));
                    return <LegendList {...shared} ref={ref} data={open ? long : first} estimatedItemSize={60} initialScrollAtEnd maintainScrollAtEnd
                        ListFooterComponent={<div style={{ height: open ? 300 : 20 }}>footer</div>} style={style} />;
                };
                const first = rows(2, () => 60);
                const long = rows(40, (id) => 40 + (id % 3) * 30).map((row) => ({ ...row, id: row.id + 100 }));
                root.render(<Thread key={name} />);
            }
            if (name === "callback") {
                const Screen = () => {
                    const [, render] = React.useReducer((n) => n + 1, 0);
                    // Another listener on the scroller commits a new onScroll during the event.
                    React.useLayoutEffect(() => {
                        ref.current.getScrollableNode().addEventListener("scroll", () => flushSync(render));
                    }, []);
                    return <LegendList {...shared} ref={ref} data={rows(200, () => 50)} estimatedItemSize={50} onScroll={() => { window.scrolls++; }} style={style} />;
                };
                root.render(<Screen key="callback" />);
            }
        };
        // Playwright does not report these.
        window.loops = 0;
        window.addEventListener("error", (event) => { if (/ResizeObserver/.test(event.message)) window.loops++; });
        const boxes = () => {
            const host = ref.current.getScrollableNode().getBoundingClientRect();
            return [...document.querySelectorAll("[data-row]")].map((node) => ({ id: +node.dataset.row, box: node.getBoundingClientRect() }))
                .filter(({ box }) => box.bottom > host.top && box.top < host.bottom).sort((a, b) => a.box.top - b.box.top);
        };
        // This observer runs after the list's, just before the paint.
        window.watch = (frames, step) => new Promise((done) => {
            const result = { header: 0, overlap: 0, off: 0 };
            const probe = document.body.appendChild(document.createElement("i"));
            probe.style.cssText = "position:fixed;top:0;left:0;width:1px;height:1px";
            const observer = new ResizeObserver(() => {
                const shown = boxes();
                for (let i = 1; i < shown.length; i++) result.overlap = Math.max(result.overlap, Math.round(shown[i - 1].box.bottom - shown[i].box.top));
                const node = ref.current.getScrollableNode();
                const top = [...node.querySelectorAll("div")].find((el) => !el.children.length && el.textContent === "header");
                if (top && shown[0]) result.header = Math.max(result.header, Math.round(top.getBoundingClientRect().bottom - shown[0].box.top));
                result.off = Math.max(result.off, Math.round(node.scrollHeight - node.clientHeight - node.scrollTop));
            });
            observer.observe(probe);
            let frame = 0;
            const tick = () => {
                if (frame++ === frames) { observer.disconnect(); probe.remove(); done(result); return; }
                probe.style.height = 1 + (frame % 2) + "px";
                step(frame);
                requestAnimationFrame(tick);
            };
            requestAnimationFrame(tick);
        });
        `,
        loader: "tsx",
        resolveDir: process.cwd(),
    },
    write: false,
});

const browser = await chromium.launch({ channel: process.env.LIST_BROWSER_CHANNEL || undefined });
const failures = [];
async function check(label, run) {
    const page = await browser.newPage();
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    try {
        await page.setContent("<!doctype html><style>body{margin:0}</style><main></main>");
        await page.addScriptTag({ content: outputFiles[0].text });
        await run(page);
        assert.deepEqual(errors, []);
        assert.equal(await page.evaluate(() => loops), 0, "ResizeObserver loop errors");
        console.log("ok", label);
    } catch (error) {
        failures.push(label);
        console.error("not ok", label, error.message, errors);
    }
    await page.close();
}
const settle = (page) => page.waitForTimeout(300);

await check("a list sized by its content shows its rows", async (page) => {
    await page.evaluate(() => render("content"));
    await settle(page);
    const rows = await page.$$eval("[data-row]", (nodes) => nodes.map((node) => node.getBoundingClientRect().top));
    assert.deepEqual(rows, [0, 40, 80, 120]);
});
await check("a list sized by its content shows rows passed as children", async (page) => {
    await page.evaluate(() => render("children"));
    await settle(page);
    assert.equal(await page.evaluate(() => document.querySelector("main > div").clientHeight), 160);
    assert.equal(await page.$$eval("[data-row]", (nodes) => nodes.length), 4);
});
await check("a tall row that mounts above the screen never covers it", async (page) => {
    await page.evaluate(() => render("tall"));
    await settle(page);
    await page.evaluate(() => ref.current.scrollToEnd({ animated: false }));
    await settle(page);
    const result = await page.evaluate(() =>
        watch(120, () => {
            const node = ref.current.getScrollableNode();
            node.dispatchEvent(new WheelEvent("wheel", { bubbles: true, deltaY: -60 }));
            node.scrollTop -= 60;
        }),
    );
    assert.equal(result.overlap, 0);
});
await check("a row that grows moves its neighbors and keeps the end in the same frame", async (page) => {
    await page.evaluate(() => render("chat"));
    await settle(page);
    const result = await page.evaluate(() =>
        watch(60, (frame) => {
            if (frame % 5 === 0) grow(60 + frame);
        }),
    );
    assert.deepEqual(result, { header: 0, off: 0, overlap: 0 });
});
await check("a footer that grows in the commit of a resized row keeps the end in the same frame", async (page) => {
    await page.evaluate(() => render("chat"));
    await settle(page);
    const result = await page.evaluate(() =>
        watch(30, (frame) => {
            if (frame % 5 === 0) growBoth(60 + frame, 20 + frame * 10);
        }),
    );
    assert.deepEqual(result, { header: 0, off: 0, overlap: 0 });
});
await check("new rows with a taller footer scroll to the end once", async (page) => {
    await page.evaluate(() => render("thread"));
    await settle(page);
    const short = await page.evaluate(async () => {
        const node = ref.current.getScrollableNode();
        const distances = [];
        node.addEventListener("scroll", () => distances.push(Math.round(node.scrollHeight - node.clientHeight - node.scrollTop)));
        open();
        await new Promise((done) => setTimeout(done, 200));
        return distances;
    });
    assert.deepEqual(short, [0]);
});
await check("a new row that starts on the first screen row never covers the next one", async (page) => {
    await page.evaluate(() => render("mixed"));
    await settle(page);
    await page.evaluate(() => ref.current.scrollToEnd({ animated: false }));
    await settle(page);
    const result = await page.evaluate(() =>
        watch(150, () => {
            const node = ref.current.getScrollableNode();
            node.dispatchEvent(new WheelEvent("wheel", { bubbles: true, deltaY: -90 }));
            node.scrollTop -= 90;
        }),
    );
    assert.equal(result.overlap, 0);
});
for (const [name, size] of [["vertical", 400], ["horizontal", 600], ["rtl", 600]])
    await check(`a flex host scrolls the anchored row to its start (${name})`, async (page) => {
        await page.evaluate((value) => render("space " + value), name);
        await settle(page);
        await page.evaluate(() => ref.current.scrollToEnd({ animated: false }));
        await settle(page);
        const [range, offset] = await page.evaluate((value) => {
            const node = ref.current.getScrollableNode();
            const host = node.getBoundingClientRect();
            const row = document.querySelector('[data-row="9"]').getBoundingClientRect();
            if (value === "vertical") return [node.scrollHeight, row.top - host.top];
            return [node.scrollWidth, value === "rtl" ? host.right - row.right : row.left - host.left];
        }, name);
        // Nine rows before the anchor, then a full viewport. The host's own padding can add to it.
        assert.ok(range >= 9 * 200 + size && range <= 9 * 200 + size + 40, `range ${range}`);
        assert.ok(offset >= 0 && offset <= 20, `offset ${offset}`);
    });
for (const owner of ["own", "element", "window"])
    await check(`horizontal rows start at the edge their scroller starts from (${owner})`, async (page) => {
        for (const dir of ["ltr", "rtl"])
            for (const prop of ["none", "off", "on"]) {
                // The list sets the direction of its own scroller. Another scroller keeps its own.
                const reversed = owner === "own" && prop !== "none" ? prop === "on" : dir === "rtl";
                await page.evaluate((name) => render(name), `direction ${dir} ${prop} ${owner}`);
                await settle(page);
                // Distance from the edge the scroller starts at, and the reported scroll position.
                const read = (id) =>
                    page.evaluate(
                        ([id, reversed]) => {
                            const row = document.querySelector(`[data-row="${id}"]`)?.getBoundingClientRect();
                            const edge = document.documentElement.clientWidth;
                            // Adding zero turns -0 into 0.
                            return [row && (reversed ? edge - row.right : row.left), ref.current.getState().scroll + 0];
                        },
                        [id, reversed],
                    );
                assert.deepEqual(await read(0), [0, 0], `${dir} ${prop}`);
                // The separator follows its row.
                const separator = await page.evaluate((reversed) => {
                    const row = document.querySelector('[data-row="0"]');
                    const next = row.parentElement.querySelector("[data-separator]").getBoundingClientRect();
                    const box = row.getBoundingClientRect();
                    return reversed ? box.left - next.right : next.left - box.right;
                }, reversed);
                assert.equal(separator, 0, `${dir} ${prop}`);
                await page.evaluate(() => ref.current.scrollToIndex({ animated: false, index: 8 }));
                await settle(page);
                assert.deepEqual(await read(8), [0, 1600], `${dir} ${prop}`);
                await page.evaluate(() => scroller.current.scrollToEnd({ animated: false }));
                await settle(page);
                assert.deepEqual((await read(19))[1], 4000 - page.viewportSize().width, `${dir} ${prop}`);
            }
    });
await check("a row's shadow shows past the edges of its box", async (page) => {
    await page.evaluate(() => render("shadows"));
    await settle(page);
    // One pixel into the shadow, over the row above. A clipped shadow leaves it white.
    const pixel = await page.screenshot({ clip: { height: 1, width: 1, x: 150, y: 35 } });
    const color = await page.evaluate(async (data) => {
        const image = new Image();
        image.src = data;
        await image.decode();
        const context = document.createElement("canvas").getContext("2d");
        context.drawImage(image, 0, 0);
        return [...context.getImageData(0, 0, 1, 1).data];
    }, `data:image/png;base64,${pixel.toString("base64")}`);
    assert.deepEqual(color, [255, 0, 0, 255]);
});
await check("text rows that get shorter as the list gets wider keep the end in the same frame", async (page) => {
    await page.evaluate(() => render("wrap"));
    await settle(page);
    const gap = await page.evaluate(async () => {
        let worst = 0;
        for (let frame = 1; frame <= 40; frame++) {
            widen(200 + frame * 8);
            // A message from an animation frame arrives after that frame has painted.
            await new Promise((done) => requestAnimationFrame(() => {
                const channel = new MessageChannel();
                channel.port1.onmessage = done;
                channel.port2.postMessage(0);
            }));
            const last = document.querySelector('[data-row="59"]').getBoundingClientRect().bottom;
            worst = Math.max(worst, Math.abs(last - ref.current.getScrollableNode().getBoundingClientRect().bottom));
        }
        return worst;
    });
    assert.ok(gap <= 1, `${gap} px`);
});
await check("a header that grows moves the rows in the same frame", async (page) => {
    await page.evaluate(() => render("header"));
    await settle(page);
    const result = await page.evaluate(() =>
        watch(30, (frame) => {
            if (frame % 3 === 0) grow(40 + frame * 4);
        }),
    );
    assert.equal(result.header, 0);
});
for (const horizontal of [false, true])
    await check(`a header in a slightly scaled parent settles (${horizontal ? "turned horizontal" : "vertical"})`, async (page) => {
        await page.evaluate(() => render("header scaled"));
        await settle(page);
        await page.evaluate((value) => turn(value), horizontal);
        await settle(page);
        const observed = await page.evaluate(async () => {
            grow(80);
            await new Promise((done) => setTimeout(done, 200));
            const { observe } = ResizeObserver.prototype;
            let count = 0;
            ResizeObserver.prototype.observe = function (...args) {
                count++;
                return observe.apply(this, args);
            };
            await new Promise((done) => setTimeout(done, 200));
            return count;
        });
        assert.equal(observed, 0);
    });
await check("a row that shrinks mounts new rows without a loop error", async (page) => {
    await page.evaluate(() => render("shrink"));
    await settle(page);
    await page.evaluate(() => watch(40, (frame) => { if (frame % 8 === 0) grow(frame % 16 ? 20 : 900); }));
});
// These run without the observer of `watch`, which hides some loop errors.
const steps = (page, frames, step) =>
    page.evaluate(
        async ([count, source]) => {
            const run = new Function("frame", source);
            for (let frame = 1; frame <= count; frame++) {
                run(frame);
                await new Promise((done) => requestAnimationFrame(done));
            }
        },
        [frames, step],
    );
for (const padding of [0, 10])
    await check(`a row that resizes in a list sized by its content raises no loop error (padding ${padding})`, async (page) => {
        await page.evaluate(() => render("shrink"));
        await settle(page);
        await page.evaluate((value) => auto(value), padding);
        await settle(page);
        await steps(page, 40, "if (frame % 4 === 0) grow(frame % 8 ? 300 + frame * 10 : 100)");
        await settle(page);
    });
await check("a row that grows on every frame, as in a streaming chat, raises no loop error", async (page) => {
    await page.evaluate(() => render("chat"));
    await settle(page);
    await steps(page, 60, "grow(60 + frame * 4)");
    await settle(page);
    assert.equal(await page.evaluate(() => ref.current.getState().isAtEnd), true);
    const result = await page.evaluate(() => watch(60, (frame) => grow(300 + frame * 4)));
    assert.deepEqual(result, { header: 0, off: 0, overlap: 0 });
});
await check("a row that grows reports the content size without a loop error", async (page) => {
    await page.evaluate(() => render("report"));
    await settle(page);
    await steps(page, 20, "grow(50 + frame * 4)");
    await settle(page);
    assert.equal(await page.evaluate(() => window.reported), 60 * 50 + 80);
});
await check("a row that grows in a content-sized list aligned to its end resizes the parent without a loop error", async (page) => {
    await page.evaluate(() => render("aligned"));
    await settle(page);
    await page.evaluate(() => new ResizeObserver(() => {}).observe(document.querySelector("main")));
    // A row that shrinks leaves space above the rows. The next size needs more than that.
    await steps(page, 20, "grow(frame % 2 ? 30 : 50 + frame * 4)");
    await settle(page);
    assert.equal(await page.evaluate(() => document.querySelector("main").clientHeight), 280);
});
await check("an error in onItemSizeChanged does not repeat", async (page) => {
    await page.evaluate(() => {
        // The callback's own error is expected.
        window.addEventListener("error", (event) => { if (event.message.includes("callback")) event.preventDefault(); });
        render("throws");
    });
    await settle(page);
    await page.evaluate(() => grow(90));
    await settle(page);
    assert.equal(await page.evaluate(() => window.calls), 1);
});
await check("a list hears scrolls after its custom host remounts", async (page) => {
    await page.evaluate(() => render("remount"));
    await settle(page);
    await page.evaluate(() => remount());
    await settle(page);
    const scroll = await page.evaluate(async () => {
        document.querySelector("main > div").scrollTop = 3000;
        await new Promise((done) => setTimeout(done, 100));
        return [ref.current.getState().scroll, window.scrolls > 0];
    });
    assert.deepEqual(scroll, [3000, true]);
});
for (const axis of ["vertical", "horizontal"]) {
    await check(`content padding from a class or a CSS length moves the rows and the end (${axis})`, async (page) => {
        await page.addStyleTag({ content: ".pad { padding: 16px 16px 30px 30px } .pad.right { padding: 30px 30px 16px 16px }" });
        const horizontal = axis === "horizontal";
        // Reads the committed DOM, so rows that move a frame later fail.
        const measure = (props) =>
            page.evaluate(
                ([props, horizontal]) => {
                    pad(props);
                    const node = ref.current.getScrollableNode();
                    const near = horizontal ? "left" : "top";
                    const row = document.querySelector("[data-row='0']").getBoundingClientRect()[near];
                    return [
                        row - node.getBoundingClientRect()[near],
                        horizontal ? node.scrollWidth : node.scrollHeight,
                        ref.current.getState().contentLength,
                    ];
                },
                [props, horizontal],
            );
        await page.evaluate((name) => render(name), `padding ${axis}`);
        const end = horizontal ? "paddingRight" : "paddingBottom";
        const start = horizontal ? "paddingLeft" : "paddingTop";
        const logical = horizontal ? "paddingInlineEnd" : "paddingBlockEnd";
        const expected = (before, after) => [before, before + 2000 + after, before + 2000 + after];
        assert.deepEqual(await measure({ contentContainerStyle: { padding: 16 } }), expected(16, 16));
        // React writes only the styles that change, and a new padding must not bring back the side the list applies.
        for (const size of [16, 24])
            assert.deepEqual(await measure({ contentContainerStyle: { padding: `${size}px` } }), expected(size, size));
        assert.deepEqual(await measure({ contentContainerStyle: { [end]: "1rem", [start]: "calc(1rem + 4px)" } }), expected(20, 16));
        for (const size of [16, 24])
            assert.deepEqual(await measure({ contentContainerStyle: { [logical]: size } }), expected(0, size));
        const className = horizontal ? "pad right" : "pad";
        assert.deepEqual(await measure({ contentContainerClassName: className }), expected(16, 30));
        assert.deepEqual(
            await measure({ contentContainerClassName: className, contentContainerStyle: { [start]: 5 } }),
            expected(5, 30),
        );
        assert.deepEqual(await measure({}), expected(0, 0));
        assert.deepEqual(await measure({ contentContainerStyle: { [start]: "10%" } }), expected(40, 0));
        // CSS applies the padding of an empty list.
        const sides = (empty) =>
            page.evaluate(
                ([empty, start]) => {
                    pad({ contentContainerStyle: { padding: "16px" }, empty });
                    return getComputedStyle(document.querySelector(".legend-list-content-container"))[start];
                },
                [empty, start],
            );
        assert.deepEqual([await sides(false), await sides(true), await sides(false)], ["0px", "16px", "0px"]);
        await measure({ contentContainerStyle: { [start]: "10%" }, style: { width: 600 } });
        await settle(page);
        assert.equal(await page.evaluate(() => ref.current.getState().contentLength), 2060);
    });
}
await check("pinned rows keep item order in the document", async (page) => {
    await page.evaluate(() => render("pinned"));
    await settle(page);
    await page.evaluate(() => ref.current.scrollToOffset({ animated: false, offset: 5000 }));
    await settle(page);
    const order = await page.$$eval("[data-row]", (nodes) => nodes.map((node) => Number(node.dataset.row)));
    assert.deepEqual(order, order.toSorted((a, b) => a - b));
    assert.ok(order.includes(0) && order.includes(199) && order.includes(100));
});
await check("a new onScroll during a scroll event does not lose the event", async (page) => {
    await page.evaluate(() => render("callback"));
    await settle(page);
    const scrolls = await page.evaluate(async () => {
        window.scrolls = 0;
        for (const offset of [250, 500]) {
            ref.current.getScrollableNode().scrollTop = offset;
            await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
        }
        return [window.scrolls, ref.current.getState().scroll];
    });
    assert.deepEqual(scrolls, [2, 500]);
});
await browser.close();
if (failures.length) process.exit(1);
