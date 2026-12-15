import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { gzipSync } from "node:zlib";

// Use the same esbuild installation as the package builder.
const require = createRequire(import.meta.url);
const esbuild = createRequire(require.resolve("tsup"))("esbuild");
const options = { format: "esm", minify: true, target: "es2020" };

function size(bytes) {
    return { bytes: Buffer.byteLength(bytes), gzip: gzipSync(bytes, { level: 9 }).length };
}

function bundle(contents, native = false) {
    const { outputFiles } = esbuild.buildSync({
        ...options,
        bundle: true,
        define: { __DEV__: "false", "process.env.NODE_ENV": '"production"' },
        packages: "external",
        resolveExtensions: native ? [".native.tsx", ".native.ts", ".tsx", ".ts", ".json"] : undefined,
        stdin: { contents, resolveDir: process.cwd() },
        treeShaking: true,
        write: false,
    });
    return size(outputFiles[0].contents);
}

function measurePackage(path) {
    const rows = [];
    for (const name of ["react-native", "react"]) {
        const entry = resolve(path, `${name}.mjs`);
        const full = esbuild.transformSync(readFileSync(entry), options).code;
        rows.push({ entry: name, imports: "full entry", ...size(full) });
        for (const names of ["LegendList", "useRecyclingState", "useViewability", "LegendList, useRecyclingState"]) {
            const result = bundle(`export { ${names} } from ${JSON.stringify(entry)}`);
            rows.push({ entry: name, imports: names, ...result });
        }
    }
    console.log(path);
    console.table(rows);
}

// Isolated imports overlap. They show which responsibilities pull in the rest of the list.
function measureSource() {
    const roots = {
        "components/ContainerSlot": "ContainerSlot",
        "components/LegendList": "LegendList",
        "core/calculateItemsInView": "calculateItemsInView",
        "core/doScrollTo": "doScrollTo",
        "core/layoutStoreLifecycle": "reconcileLayoutStoreDataChange",
        "core/PrefixLayoutStore": "PrefixLayoutStore",
        "core/RowLayoutStore": "RowLayoutStore",
        "core/scrollRequestTracker": "getScrollRequestTracker",
        "core/scrollTo": "scrollTo",
        "core/updateItemSizes": "updateItemSizes",
        "core/viewability": "updateViewableItems",
    };
    const rows = Object.entries(roots).map(([file, name]) => {
        const contents = `export { ${name} } from "./src/${file}"`;
        return { name, nativeGzip: bundle(contents, true).gzip, webGzip: bundle(contents).gzip };
    });
    console.log("Source including dependencies, measured independently");
    console.table(rows);
}

const paths = process.argv.slice(2);
console.log(`esbuild ${esbuild.version}, ES2020 ESM, gzip level 9, external dependencies excluded`);
if (paths.length === 1 && paths[0] === "--source") {
    measureSource();
} else {
    for (const path of paths.length ? paths : ["dist"]) measurePackage(path);
}
