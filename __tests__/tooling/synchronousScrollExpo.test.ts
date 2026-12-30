import { expect, it } from "bun:test";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

const expo = resolve(import.meta.dir, "../../example/node_modules/expo");
const adapter = resolve(import.meta.dir, "../../packages/synchronous-scroll");

it.if(existsSync(expo))("resolves the packed Expo plugin and registers the Android package once", async () => {
    const root = mkdtempSync(resolve(tmpdir(), "legend-list-expo-"));
    try {
        const name = "@legendapp/list-synchronous-scroll";
        const installed = resolve(root, "node_modules", name);
        mkdirSync(installed, { recursive: true });
        symlinkSync(expo, resolve(root, "node_modules/expo"), "dir");
        const archive = execFileSync("npm", ["pack", "--ignore-scripts", "--silent", "--pack-destination", root], {
            cwd: adapter,
            encoding: "utf8",
        }).trim();
        execFileSync("tar", ["-xzf", resolve(root, archive), "--strip-components", "1", "-C", installed]);
        const { compileModsAsync, withStaticPlugin } = require(resolve(expo, "config-plugins"));
        const prebuild = () => {
            const config = withStaticPlugin({ name: "Example", slug: "example" }, { plugin: name, projectRoot: root });
            return compileModsAsync(config, { platforms: ["android"], projectRoot: root });
        };
        const dir = resolve(root, "android/app/src/main/java/com/example");
        mkdirSync(dir, { recursive: true });
        const file = resolve(dir, "MainApplication.kt");
        const original =
            "package com.example\n\nval packages =\n    PackageList(this).packages.apply {\n      add(OtherPackage())\n    }\n";
        writeFileSync(file, original);
        await prebuild();
        const expected = original.replace(
            "add(OtherPackage())",
            "add(0, dev.legendapp.synchronousscroll.SynchronousScrollPackage())\n      add(OtherPackage())",
        );
        expect(readFileSync(file, "utf8")).toBe(expected);
        await prebuild();
        expect(readFileSync(file, "utf8")).toBe(expected);

        const manual = expected.replace("dev.legendapp.synchronousscroll.", "");
        writeFileSync(file, manual);
        await prebuild();
        expect(readFileSync(file, "utf8")).toBe(manual);

        for (const custom of [
            original.replace(".apply", ".also"),
            original + original,
            manual.replace("add(0, ", "add("),
        ]) {
            writeFileSync(file, custom);
            await expect(prebuild()).rejects.toThrow("register SynchronousScrollPackage manually");
            expect(readFileSync(file, "utf8")).toBe(custom);
        }
    } finally {
        rmSync(root, { force: true, recursive: true });
    }
});
