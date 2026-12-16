// Run after the package build with the example dependencies installed.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../../", import.meta.url));
const require = createRequire(import.meta.url);
const esbuild = createRequire(require.resolve("tsup"))("esbuild");
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || "playwright");
const browser = await chromium.launch({channel:"chrome"});
try {
    for (const mode of ["development","production"]) {
        const {outputFiles} = await esbuild.build({
            alias:{react:root+"example/node_modules/react","react-dom":root+"example/node_modules/react-dom"},
            bundle:true,write:false,minify:true,
            define:{"process.env.NODE_ENV": JSON.stringify(mode)},
            stdin:{resolveDir:root,contents:`
                import * as React from "react";
                import {createRoot} from "react-dom/client";
                import {flushSync} from "react-dom";
                import {LegendList} from "./dist/react.mjs";
                const root = createRoot(document.querySelector("main"));
                flushSync(() => root.render(React.createElement(LegendList,{ data: [1], renderItem: () => null })));
                window.mounted = true;
            `},
        });
        const page = await browser.newPage();
        const warnings = [];
        page.on("console", message => { if (message.type() === "warning") warnings.push(message.text()); });
        page.on("pageerror", error => console.error(error));
        await page.setContent('<main style="width:350px;height:450px"></main>');
        await page.addScriptTag({content:outputFiles[0].text});
        assert.equal(await page.evaluate(() => typeof process), "undefined");
        assert.equal(await page.evaluate(() => window.mounted),true);
        assert.equal(warnings.some(w => w.includes("recycleItems was not provided")),mode === "development");
        await page.close();
    }
} finally {
    await browser.close();
}
