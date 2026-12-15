import { expect, it } from "bun:test";
import { execFileSync } from "node:child_process";
import { resolve } from "node:path";

it("lets React Native codegen resolve the synchronous scroll manifest by package name", () => {
    const cwd = resolve(import.meta.dir, "../../packages/synchronous-scroll");
    const query = 'require.resolve("@legendapp/list-synchronous-scroll/package.json")';
    const manifest = execFileSync("node", ["-p", query], { cwd, encoding: "utf8" });
    expect(manifest.trim()).toBe(resolve(cwd, "package.json"));
});
