// Emit platform-neutral ES modules next to an existing Fabric host's entry file.
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { candidate } from "../../example-web/tests/experimental-bundle.mjs";
import { base, esbuild, production, reference, sha, verify } from "./build.mjs";

const destination = process.argv[2];
assert.ok(destination, "Pass the output directory in a test app");
const modes = { "--android": "finalFixture", "--memory": "nativeMemory", "--layout": "nativeLayout", "--uneven": "nativeUneven" };
const [mode, ...extra] = process.argv.slice(3);
assert.ok(!extra.length && (!mode || Object.hasOwn(modes, mode)), "Choose one of --android, --layout, --memory or --uneven");
const fixture = modes[mode] ?? "native";
const defaultReference = {
    "--android": "HEAD",
    "--uneven": process.env.LIST_UNEVEN_REFERENCE ?? base,
};
const commit = process.env.LIST_NATIVE_REFERENCE ?? defaultReference[mode] ?? base;
const fixturePath = mode === "--android" ? "android/fixture.tsx" : `${fixture}.tsx`;
const { directory, dispose } = reference(commit);
try {
    console.log("Reference", commit);
    for (const [name, entry, symbol] of [
        ["base", join(directory, "src/react-native.ts"), "LegendList"],
        ["rewrite", candidate(true), process.env.LIST_APP_MATRIX === "1" ? "LegendList, createDataSource" : "LegendList"],
        ["fixture", resolve("benchmarks/independent", fixturePath), mode ? fixture : "nativeBenchmark"],
    ]) {
        const { outputFiles, metafile } = await esbuild.build({
            ...production,
            packages: "external",
            format: "esm",
            stdin: { resolveDir: process.cwd(), contents: `export {${symbol}} from ${JSON.stringify(entry)}` },
            resolveExtensions: [".native.tsx", ".native.ts", ".tsx", ".ts", ".js", ".json"],
        });
        const [file] = outputFiles;
        if (name !== "fixture") verify(metafile, directory, true, name);
        for (const dep of Object.values(metafile.outputs)[0].imports)
            if (dep.external && dep.path !== "use-sync-external-store/shim") assert.match(dep.path, /^react(?:-native|\/jsx-runtime)?$/);
        const path = join(destination, `perf-${name}.js`);
        writeFileSync(path, file.contents);
        console.log(sha(file.contents), path);
    }
} finally {
    dispose();
}
