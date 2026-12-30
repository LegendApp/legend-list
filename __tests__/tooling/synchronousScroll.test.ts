import { expect, it } from "bun:test";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

it("lets React Native codegen resolve the synchronous scroll manifest by package name", () => {
    const cwd = resolve(import.meta.dir, "../../packages/synchronous-scroll");
    const query = 'require.resolve("@legendapp/list-synchronous-scroll/package.json")';
    const manifest = execFileSync("node", ["-p", query], { cwd, encoding: "utf8" });
    expect(manifest.trim()).toBe(resolve(cwd, "package.json"));
});

const autolinking = resolve(import.meta.dir, "../../example/node_modules/.bin/expo-modules-autolinking");

it.if(existsSync(autolinking))("autolinks the Android descriptor without activating a second scroll manager", () => {
    const root = mkdtempSync(resolve(tmpdir(), "legend-list-link-"));
    const adapter = resolve(import.meta.dir, "../../packages/synchronous-scroll");
    const name = "@legendapp/list-synchronous-scroll";
    try {
        mkdirSync(resolve(root, "node_modules/@legendapp"), { recursive: true });
        symlinkSync(adapter, resolve(root, "node_modules", name), "dir");
        writeFileSync(resolve(root, "package.json"), JSON.stringify({ dependencies: { [name]: "*" }, name: "probe" }));
        const output = execFileSync(
            autolinking,
            ["react-native-config", "--project-root", root, "--platform", "android", "--json"],
            { encoding: "utf8" },
        );
        const config = JSON.parse(output).dependencies[name].platforms.android;
        expect(config.sourceDir).toBe(resolve(adapter, "android"));
        expect(config.packageInstance).toBe("new SynchronousScrollPackage(false)");
        expect(config.componentDescriptors).toContain("LegendListSynchronousScrollComponentDescriptor");
    } finally {
        rmSync(root, { force: true, recursive: true });
    }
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

it.if(process.platform === "darwin")("keeps momentum across independently rounded row and offset corrections", () => {
    const dir = mkdtempSync(resolve(tmpdir(), "legend-list-coast-"));
    try {
        const source = resolve(import.meta.dir, "CoastTranslation.cpp");
        const test = resolve(dir, "CoastTranslation");
        execFileSync("xcrun", ["clang++", "-std=c++20", source, "-o", test]);
        execFileSync(test);
    } finally {
        rmSync(dir, { force: true, recursive: true });
    }
});

it.if(process.platform === "darwin")("paces only attached macOS lists and restores AppKit delivery", () => {
    const dir = mkdtempSync(resolve(tmpdir(), "legend-list-wheels-"));
    try {
        const source = resolve(import.meta.dir, "WheelPacing.mm");
        const test = resolve(dir, "WheelPacing");
        execFileSync("xcrun", ["clang++", "-std=c++20", "-fobjc-arc", "-framework", "AppKit", source, "-o", test]);
        execFileSync(test);
    } finally {
        rmSync(dir, { force: true, recursive: true });
    }
});
