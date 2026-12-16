// Run after building the package. The application must keep its own property names.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../../", import.meta.url));
const require = createRequire(import.meta.url);
const esbuild = createRequire(require.resolve("tsup"))("esbuild");
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || "playwright");
const browser = await chromium.launch({ channel: "chrome" });
try {
    for (const entry of ["react.mjs", "react.js"]) {
        const { outputFiles } = await esbuild.build({
            alias: { react: root + "example/node_modules/react", "react-dom": root + "example/node_modules/react-dom" },
            bundle: true, write: false, minify: true,
            define: { "process.env.NODE_ENV": '"production"' },
            stdin: { resolveDir: root, contents: `
                import * as React from "react";
                import { createRoot } from "react-dom/client";
                import { LegendList } from "./dist/${entry}";
                const ref = React.createRef();
                const events = window.events = { start: 0, end: 0, seen: [] };
                const data = Array.from({length:100}, (_, id) => ({ id, scheduledWork: "row-" + id }));
                createRoot(document.querySelector("main")).render(React.createElement(LegendList, {
                    ref, data, keyExtractor: item => String(item.id),
                    getFixedItemSize: () => 50, recycleItems: true, style: {height:300},
                    onStartReached: () => events.start++, onEndReached: () => events.end++,
                    viewabilityConfigCallbackPairs: [{
                        viewabilityConfig: { id:"rows", itemVisiblePercentThreshold: 5 },
                        onViewableItemsChanged: ({viewableItems}) => {
                            for (const token of viewableItems) events.seen.push(token.item.scheduledWork);
                        }
                    }],
                    renderItem: ({item}) => React.createElement("div", {style:{height:50}}, item.scheduledWork)
                }));
                window.list = ref;
            ` },
        });
        const page = await browser.newPage();
        page.setDefaultTimeout(5000);
        const errors = [];
        page.on("pageerror", error => errors.push(error.message));
        await page.setContent('<main style="width:350px;height:300px"></main>');
        await page.addScriptTag({ content: outputFiles[0].text });
        await page.waitForFunction(() => window.events.seen.includes("row-0"));
        assert.equal(await page.evaluate(() => window.list.current.getState().positionAtIndex(6)), 300);
        // Leave each edge before approaching the other so reach callbacks rearm.
        await page.mouse.move(100, 100);
        await page.mouse.wheel(0, 2200);
        await page.waitForFunction(() => window.list.current.getState().scroll > 1500);
        await page.mouse.wheel(0, 3000);
        await page.waitForFunction(() => window.events.seen.includes("row-99") && window.events.end);
        await page.mouse.wheel(0, -2200);
        await page.waitForFunction(() => window.list.current.getState().scroll < 3000);
        await page.mouse.wheel(0, -3000);
        await page.waitForFunction(() => window.events.start === 2);
        const { start, end } = await page.evaluate(() => window.events);
        assert.deepEqual({ start, end }, { start: 2, end: 1 }, entry);
        await page.evaluate(() => {
            window.list.current.scrollToIndex({ index: 40, animated: false });
        });
        await page.waitForFunction(() => window.events.seen.includes("row-40"));
        assert.deepEqual(errors, []);
        await page.close();
    }
} finally {
    await browser.close();
}
