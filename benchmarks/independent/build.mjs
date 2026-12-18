import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { checkGraph } from "../../example-web/tests/experimental-bundle.mjs";

export const base = "005fa3f192b7684fc5e377013b9134bccd7ddabc";
export const esbuild = createRequire(createRequire(import.meta.url).resolve("tsup"))("esbuild");
export const sha = (bytes) => createHash("sha256").update(bytes).digest("hex");
export const production = {
    bundle: true,
    minify: true,
    write: false,
    metafile: true,
    jsx: "automatic",
    target: "es2020",
    define: { __DEV__: "false", "process.env.NODE_ENV": '"production"' },
};
export function reference(commit = base) {
    const directory = mkdtempSync(join(realpathSync(tmpdir()), "list-perf-"));
    const dispose = () => rmSync(directory, { recursive: true, force: true });
    try {
        const input = execFileSync("git", ["archive", commit, "src", "tsconfig.json"], { maxBuffer: 5000000 });
        execFileSync("tar", ["-xf", "-", "-C", directory], { input });
        return { directory, dispose };
    } catch (error) {
        dispose();
        throw error;
    }
}

export function verify(metafile, directory, native, arm) {
    const files = Object.keys(metafile.inputs).map((p) => resolve(p));
    if (arm === "base") {
        assert.ok(files.includes(join(directory, "src", native ? "react-native.ts" : "react.ts")));
        assert.ok(!files.some((file) => file.startsWith(resolve("src/experimental") + "/")));
    } else {
        assert.ok(!files.some((file) => file.startsWith(directory + "/")));
        checkGraph(metafile, native, !native, native);
    }
}

export function memoryStages(mode) {
    return [
        "warm", "input", "mount", "short",
        ...(mode === "collection" ? ["streamEarly"] : []),
        "long", "repeat", "sparse",
        ...(mode === "collection" ? ["streamLate"] : []),
        "prepend", "reset", "unmount", "release", "dispose",
    ];
}
