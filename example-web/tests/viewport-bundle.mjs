// Run from the repository root. Keep this check independent of the browser harness.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { relative, resolve } from "node:path";
import { gzipSync } from "node:zlib";

const require = createRequire(import.meta.url);
const esbuild = createRequire(require.resolve("tsup"))("esbuild");

export const candidate = (native = false) =>
    resolve("src", native ? "react-native.ts" : "react.ts");

export function checkGraph(metafile, native, standalone = false) {
    const shared = new Set([
        "src/core/packRows.ts",
        native ? "src/react-native.ts" : "src/react.ts",
        "src/utils/getScrollVelocity.ts",
        "src/data-source.ts",
    ]);
    for (const [path, input] of Object.entries(metafile.inputs)) {
        for (const dependency of input.imports) {
            if (!dependency.external) continue;
            assert.doesNotMatch(dependency.path, /^@legendapp\/list(?:\/|$)/);
            if (standalone) {
                const renderer = native ? "react-native" : "react-dom";
                if (dependency.path !== renderer) assert.match(dependency.path, /^react(?:\/jsx-runtime)?$/);
            }
        }
        const file = relative(process.cwd(), resolve(path)).replaceAll("\\", "/");
        assert.notEqual(file, "src/viewport/MasonryLayout.ts", "Default list imported masonry");
        if (file === "<stdin>" || file.startsWith("src/viewport/")) continue;
        if (standalone || file.startsWith("__tests__/") || file.startsWith("src/") || file.startsWith("dist/")) {
            assert.ok(shared.has(file), "Independent list imported " + path);
        }
    }
    const inputs = Object.values(metafile.outputs)[0].inputs;
    const oppositeWindow = native ? "src/viewport/window.ts" : "src/viewport/window.native.ts";
    assert.ok(
        !Object.keys(inputs).some((path) => resolve(path) === resolve(oppositeWindow)),
        "Unexpected window implementation " + oppositeWindow,
    );
    for (const file of [
        native ? "src/viewport/LegendList.native.tsx" : "src/viewport/LegendList.tsx",
        native ? "src/viewport/window.native.ts" : "src/viewport/window.ts",
        "src/viewport/Viewport.ts",
        "src/viewport/Geometry.ts",
        "src/viewport/Controls.ts",
        "src/viewport/Events.ts",
        "src/viewport/useViewport.ts",
    ]) {
        assert.ok(
            Object.entries(inputs).some(([name, v]) => resolve(name) === resolve(file) && v.bytesInOutput),
            "Missing independent implementation " + file,
        );
    }
}

export function measure(native, collection, breakdown = false) {
    return bundle(native, collection, candidate(native), { independent: true, breakdown });
}

export function measureReference(native, root) {
    return bundle(native, false, resolve(root, "src", native ? "react-native.ts" : "react.ts"));
}

// Compare the same export before and after the package build. Keep the source graph checks independent.
function measurePackage(native, collection, breakdown = false) {
    const root = "dist";
    return bundle(native, collection, resolve(root, native ? "react-native.mjs" : "react.mjs"), { breakdown });
}

async function bundle(native, collection, entry, { independent, breakdown } = {}) {
    const { outputFiles, metafile } = await esbuild.build({
        bundle: true,
        minify: true,
        write: false,
        target: "es2020",
        format: "esm",
        packages: "external",
        define: { __DEV__: "false", "process.env.NODE_ENV": '"production"' },
        resolveExtensions: native ? [".native.tsx", ".native.ts", ".tsx", ".ts", ".js", ".json"] : undefined,
        metafile: true,
        stdin: {
            resolveDir: process.cwd(),
            contents: `export {LegendList${collection ? ",useDataSource" : ""}} from ${JSON.stringify(entry)};`,
        },
    });
    if (independent) {
        checkGraph(metafile, native, true);
        const source = Object.values(metafile.outputs)[0].inputs["src/data-source.ts"];
        assert.equal(!!source?.bytesInOutput, collection);
    }
    if (breakdown) console.log(await esbuild.analyzeMetafile(metafile));
    const bytes = outputFiles[0].contents;
    return [bytes.length, gzipSync(bytes, { level: 9 }).length];
}
if (import.meta.main || process.argv[1]?.endsWith("/viewport-bundle.mjs")) {
    const size = process.argv.includes("--package") ? measurePackage : measure;
    for (const native of [false, true]) {
        const list = await size(native, false, process.argv.includes("--breakdown"));
        console.log(native ? "native" : "web", list, await size(native, true));
    }
}
