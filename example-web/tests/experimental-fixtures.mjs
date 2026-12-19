// Run from the package root with the web example installed.
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { candidate, checkGraph } from "./experimental-bundle.mjs";

const require = createRequire(import.meta.url);
const esbuild = createRequire(require.resolve("tsup"))("esbuild");
const web = createRequire(resolve("example-web/package.json"));
const { compile } = web("@tailwindcss/node");
const { Scanner } = web("@tailwindcss/oxide");
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || "playwright");
const base = resolve("example-web/src");
const names = readdirSync(resolve(base, "fixtures"))
    .filter((file) => file.endsWith("Example.tsx"))
    .map((file) => file.slice(0, -11));
const compiler = await compile(readFileSync(resolve(base, "index.css"), "utf8"), { base, onDependency() {} });
const css = compiler.build(new Scanner({ sources: [{ base, negated: false, pattern: "fixtures/**/*.tsx" }] }).scan());
const { outputFiles, metafile } = await esbuild.build({
    bundle: true,
    write: false,
    metafile: true,
    jsx: "automatic",
    define: { __DEV__: "false", "process.env.NODE_ENV": '"production"' },
    alias: { react: resolve("example-web/node_modules/react"), "react-dom": resolve("example-web/node_modules/react-dom") },
    plugins: [
        {
            name: "fixture-list",
            setup(build) {
                build.onResolve({ filter: /^@legendapp\/list\/react$/ }, () => ({
                    namespace: "fixture",
                    path: "instrument",
                }));
                build.onLoad({ filter: /.*/, namespace: "fixture" }, () => ({
                    resolveDir: process.cwd(),
                    loader: "tsx",
                    contents: `
                import * as React from "react";
                import {LegendList as List} from ${JSON.stringify(candidate())};
                export * from ${JSON.stringify(candidate())};
                export const LegendList=React.forwardRef((props,ref)=>{
                    const local=React.useRef();
                    const attach=React.useCallback(next=>{
                        window.instances.delete(local.current);
                        if(next)window.instances.add(next);
                        local.current=next;
                        if(typeof ref==="function")ref(next);
                        else if(ref)ref.current=next;
                    },[ref]);
                    return <List {...props} ref={attach}/>;
                });
            `,
                }));
                build.onResolve({ filter: /^@\/core\/adaptiveRender$/ }, (args) => {
                    if (args.importer.endsWith("/AdaptiveRenderExample.tsx"))
                        return { namespace: "defaults", path: "web" };
                });
                build.onLoad({ filter: /.*/, namespace: "defaults" }, () => ({
                    contents: `
            export const DEFAULT_WEB_ADAPTIVE_RENDER_ENTER_VELOCITY=6;
            export const DEFAULT_WEB_ADAPTIVE_RENDER_EXIT_VELOCITY=3;
            export const DEFAULT_WEB_ADAPTIVE_RENDER_EXIT_DELAY=250;
        `,
                }));
            },
        },
    ],
    stdin: {
        resolveDir: process.cwd(),
        loader: "tsx",
        contents: `
        import {createRoot} from "react-dom/client";
        ${names.map((name) => "import " + name + ' from "./example-web/src/fixtures/' + name + 'Example";').join("\n")}
        window.instances=new Set();
        const examples={${names.join(",")}};
        const root=createRoot(document.querySelector("main"));
        window.mount=name=>{const Example=examples[name];root.render(<Example key={name}/>);};
    `,
    },
});
checkGraph(metafile, false, false);
const browser = await chromium.launch({ channel: process.env.LIST_BROWSER_CHANNEL ?? "chrome" });
const failures = [];
try {
    const page = await browser.newPage({ viewport: { width: 1200, height: 920 } });
    page.setDefaultTimeout(4000);
    let current;
    page.on("pageerror", (error) => failures.push([current, error.message]));
    await page.route("**/*", (route) => route.abort());
    await page.route("https://fixtures.invalid/", (route) =>
        route.fulfill({
            contentType: "text/html",
            body: '<!doctype html><main style="height:900px;display:flex;flex-direction:column"></main>',
        }),
    );
    await page.goto("https://fixtures.invalid/");
    await page.addStyleTag({ content: css });
    await page.addScriptTag({ content: outputFiles[0].text });
    for (const name of names) {
        current = name;
        try {
            await page.evaluate((name) => {
                window.scrollTo(0, 0);
                window.mount(name);
            }, name);
            await page.evaluate(async () => {
                for (let i = 0; i < 10; i++) await new Promise(requestAnimationFrame);
            });
            const result = await page.evaluate(() =>
                Array.from(window.instances, (instance) => {
                    const state = instance.getState();
                    const { start, end, scroll, scrollLength, contentLength } = state;
                    return [start, end, scroll, scrollLength, contentLength, !!state.elementAtIndex(start)];
                }),
            );
            assert.ok(
                result.length &&
                    result.every(
                        ([start, end, offset, length, total, mounted]) =>
                            start >= 0 && end >= start && Number.isFinite(offset) && length > 0 && total > 0 && mounted,
                    ),
                JSON.stringify(result),
            );
            const frames = () =>
                page.evaluate(async () => {
                    for (let i = 0; i < 4; i++) await new Promise(requestAnimationFrame);
                });
            const click = async (label) => {
                await page.getByRole("button", { name: label, exact: true }).click();
                await frames();
            };
            const metrics = () =>
                page.evaluate(() => {
                    const ref = Array.from(window.instances)[0];
                    const state = ref.getState();
                    return { offset: state.scroll, end: state.distanceFromEnd, extent: state.contentLength };
                });
            if (name === "InitialScrollLifecycle") {
                const settled = async () => {
                    await page.getByText("Settled", { exact: true }).waitFor();
                    await frames();
                };
                await settled();
                assert.equal((await metrics()).end, 0, "follow delayed layout");
                await page.getByTestId("initial-scroll-metrics").filter({ hasText: "onLoad: 1" }).waitFor();
                await page.waitForTimeout(1300);
                await click("Grow footer");
                assert.equal((await metrics()).end, 40, "release initial alignment");
                await click("Remount sequence");
                await page.getByText("Rows arrived", { exact: true }).waitFor();
                await click("Scroll to row 10");
                await settled();
                assert.equal((await metrics()).offset, 840, "imperative command supersedes initial placement");
                await page.getByRole("combobox").selectOption("index");
                await page.getByText("Rows arrived", { exact: true }).waitFor();
                await settled();
                assert.equal((await metrics()).offset, 1560, "keep initial index aligned");
            }
            if (name === "ViewabilityDwell") {
                const log = page.getByRole("log");
                await click("Replace callback");
                await click("Replace data");
                await log.filter({ hasText: "callback 1: +0@0/r1, +1@1/r1" }).waitFor();
                await click("Scroll one row");
                assert.match(await log.innerText(), /-0@0\/r1/);
                assert.doesNotMatch(await log.innerText(), /\+2@1|\+2@2/);
                await log.filter({ hasText: "+2@2/r1" }).waitFor();
                await click("Clear reports");
                await click("Replace config id");
                await page.getByRole("combobox").selectOption("0");
                await log.filter({ hasText: "+1@1/r1, +2@2/r1" }).waitFor({ timeout: 500 });
            }
            if (name === "ChatEndFollow") {
                assert.equal((await metrics()).end, 0);
                for (const action of ["Typing", "Respond", "Resize composer"]) {
                    await click(action);
                    assert.equal((await metrics()).end, 0, action);
                }
                await click("History");
                await click("Respond");
                assert.equal((await metrics()).offset, 200);
                await click("End");
                await page.locator('[data-completed="1"]').waitFor();
                assert.equal((await metrics()).end, 0);
                await click("Switch chat");
                assert.equal((await metrics()).end, 0);
            }
            if (name === "MutableCells") {
                const row = page.getByText("Item 0", { exact: true }).locator("../..");
                const initial = (await row.boundingBox()).height;
                const extent = (await metrics()).extent;
                await row.getByRole("button", { name: "Expand" }).click();
                await frames();
                assert.ok((await row.boundingBox()).height > initial);
                assert.ok((await metrics()).extent > extent);
                await row.getByRole("button", { name: "Collapse" }).click();
                await frames();
                assert.equal((await row.boundingBox()).height, initial);
                assert.equal((await metrics()).extent, extent);
            }
            if (name === "ScaledContainer") {
                for (const y of [0, 1500, 3000, 6000]) {
                    await page.evaluate((value) => {
                        Array.from(window.instances)[0].getScrollableNode().scrollTop = value;
                    }, y);
                    await frames();
                    const tops = await page.evaluate(() =>
                        Array.from(
                            document.querySelectorAll("[data-row]"),
                            (row) => row.getBoundingClientRect().top,
                        ).sort((a, b) => a - b),
                    );
                    assert.ok(tops.length >= 12);
                    for (let i = 1; i < tops.length; i++) assert.ok(Math.abs(tops[i] - tops[i - 1] - 25) < 0.5);
                }
            }
            if (name === "ScrollPromiseLanded") {
                for (const query of ["", "?horizontal=1", "?horizontal=1&rtl=1"]) {
                    if (query) {
                        await page.evaluate((query) => {
                            history.replaceState(null, "", query);
                            window.mount("FixedSizeItems");
                        }, query);
                        await frames();
                        await page.evaluate(() => window.mount("ScrollPromiseLanded"));
                        await frames();
                    }
                    await page.getByTestId("scroll-to-index").click();
                    await page.waitForFunction(() => document.body.innerText.includes("px after resolve"));
                    const report = await page.evaluate(() =>
                        document.body.innerText.split("\n").find((line) => line.includes("px after resolve")),
                    );
                    assert.match(report, /\b0px from row 300.*moved 0px after resolve.*\b0px from row 300/);
                }
            }
            await page.evaluate(() => history.replaceState(null, "", "/"));
        } catch (error) {
            failures.push([name, error.message.slice(0, 300)]);
        }
    }
    console.log("Mounted", names.length, "browser fixtures,", failures.length, "errors");
    assert.deepEqual(failures, []);
} finally {
    await browser.close();
}
