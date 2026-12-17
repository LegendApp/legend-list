// Run from the repository root. Keep this check independent of the browser harness.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { relative, resolve } from "node:path";
import { gzipSync } from "node:zlib";

const require = createRequire(import.meta.url);
const esbuild = createRequire(require.resolve("tsup"))("esbuild");

export const candidate = (native = false) =>
    resolve("src/experimental", native ? "react-native.ts" : "react.ts");

export function checkGraph(metafile, native, collection, standalone = false) {
    const shared = new Set(["src/core/packRows.ts"]);
    if (collection) {
        shared.add("src/data-source.ts");
        shared.add("src/core/transformIndex.ts");
    }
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
        if (file === "<stdin>" || file.startsWith("src/experimental/")) continue;
        if (standalone || file.startsWith("src/") || file.startsWith("dist/")) {
            assert.ok(shared.has(file), "Independent list imported " + path);
        }
    }
    const inputs = Object.values(metafile.outputs)[0].inputs;
    for (const file of [
        native ? "src/experimental/LegendList.native.tsx" : "src/experimental/LegendList.tsx",
        "src/experimental/Viewport.ts",
        "src/experimental/Geometry.ts",
        "src/experimental/Controls.ts",
        "src/experimental/Events.ts",
        "src/experimental/useViewport.ts",
    ]) {
        assert.ok(
            Object.entries(inputs).some(([name, v]) => resolve(name) === resolve(file) && v.bytesInOutput),
            "Missing independent implementation " + file,
        );
    }
}

export function measure(native, collection) {
    return bundle(native, collection, candidate(native), true);
}

export function measureReference(native, root) {
    return bundle(native, false, resolve(root, "src", native ? "react-native.ts" : "react.ts"), false);
}

async function bundle(native, collection, entry, independent, breakdown = false) {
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
            contents:
                "export {LegendList} from " +
                JSON.stringify(entry) +
                ";" +
                (collection ? 'export {useDataSource} from "./src/data-source";' : ""),
        },
    });
    if (independent) checkGraph(metafile, native, collection, true);
    assert.equal("src/data-source.ts" in metafile.inputs, collection);
    if (breakdown) console.log(await esbuild.analyzeMetafile(metafile));
    const bytes = outputFiles[0].contents;
    return [bytes.length, gzipSync(bytes, { level: 9 }).length];
}
if (import.meta.main || process.argv[1]?.endsWith("/experimental-bundle.mjs")) {
    for (const native of [false, true]) {
        const list = await bundle(native, false, candidate(native), true, process.argv.includes("--breakdown"));
        console.log(native ? "native" : "web", list, await measure(native, true));
    }
}
