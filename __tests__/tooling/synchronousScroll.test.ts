import { expect, it } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

it("lets React Native codegen resolve the synchronous scroll manifest by package name", () => {
    const cwd = resolve(import.meta.dir, "../../packages/synchronous-scroll");
    const query = 'require.resolve("@legendapp/list-synchronous-scroll/package.json")';
    const manifest = execFileSync("node", ["-p", query], { cwd, encoding: "utf8" });
    expect(manifest.trim()).toBe(resolve(cwd, "package.json"));
});

it.if(process.platform === "darwin")("keeps anchored scrollbar jumps active during row measurement", () => {
    const dir = mkdtempSync(resolve(tmpdir(), "legend-list-scroll-"));
    try {
        const source = resolve(import.meta.dir, "PreparationSource.mm");
        const test = resolve(dir, "PreparationSource");
        execFileSync("xcrun", ["clang++", "-std=c++20", "-framework", "AppKit", source, "-o", test]);
        execFileSync(test);
    } finally {
        rmSync(dir, { force: true, recursive: true });
    }
});
