import { expect, test } from "bun:test";
import { createRequire } from "node:module";
import { candidate, checkGraph, measure } from "../../example-web/tests/experimental-bundle.mjs";

const require = createRequire(import.meta.url);
const esbuild = createRequire(require.resolve("tsup"))("esbuild");

for (const native of [false, true]) {
    test(`the independent ${native ? "native" : "web"} list builds with and without the collection`, async () => {
        // Allow small compiler and gzip variations, but require an explicit review for growth.
        const [minified, gzip] = await measure(native, false);
        const [withSource, withSourceGzip] = await measure(native, true);
        expect(minified).toBeLessThanOrEqual(native ? 96_500 : 78_000);
        expect(gzip).toBeLessThanOrEqual(native ? 34_950 : 27_750);
        expect(withSource - minified).toBeLessThanOrEqual(3_000);
        expect(withSourceGzip - gzip).toBeLessThanOrEqual(1_000);
    });
}

test("rejects a mixed platform graph or a fallback to the public list", async () => {
    const graph = async (contents, external = []) => {
        const { metafile } = await esbuild.build({
            bundle: true,
            external,
            metafile: true,
            packages: "external",
            stdin: { contents, resolveDir: process.cwd() },
            write: false,
        });
        return metafile;
    };
    const publicList = 'export { LegendList } from "./src/react";';
    const independent = `export { LegendList as Candidate } from ${JSON.stringify(candidate())};`;
    const masonry = await graph(`${independent}export { masonryGeometry } from "./src/experimental/MasonryLayout";`);
    expect(() => checkGraph(masonry, false)).toThrow(/Default list imported masonry/);
    const bothWindows = await graph(`${independent}export { previousJump } from "./src/experimental/window.native";`);
    expect(() => checkGraph(bothWindows, false)).toThrow(/Unexpected window implementation/);
    for (const contents of [publicList, independent + publicList]) {
        const mixed = await graph(contents);
        expect(() => checkGraph(mixed, false)).toThrow(/Independent list imported/);
    }
    const withOldStore = await graph(
        `${independent}export { useDataSource } from "./src/data-source";export { createListLayout } from "./src/core/LayoutStore";`,
    );
    expect(() => checkGraph(withOldStore, false)).toThrow(/Independent list imported .*LayoutStore/);
    const hidden = await graph(`${independent}export { LegendList } from "@legendapp/list/react";`, [
        "@legendapp/list/react",
    ]);
    expect(() => checkGraph(hidden, false)).toThrow(/@legendapp/);
    const missing = await graph('export { Geometry } from "./src/experimental/Geometry";');
    expect(() => checkGraph(missing, false)).toThrow(/Missing independent implementation/);
});

test("integration entries bind the independent web list under the browser condition", async () => {
    const { exports } = require("../../package.json");
    expect(Object.keys(exports)).not.toContain("./data-source");
    // The package maps the React Native entry to the React entry for browsers and Metro web.
    expect(exports["./react-native"].browser.import).toBe("./react.mjs");
    const entries = {
        "@legendapp/list/react": candidate(),
        "@legendapp/list/react-native": candidate(),
        "@legendapp/list/reanimated": require.resolve("../../src/integrations/reanimated.tsx"),
    };
    for (const entry of ["section-list/index.ts", "integrations/reanimated.tsx", "integrations/keyboard.tsx"]) {
        const { metafile } = await esbuild.build({
            bundle: true,
            conditions: ["browser"],
            entryPoints: [require.resolve(`../../src/${entry}`)],
            external: ["react", "react-dom", "react-native", "react-native-keyboard-controller", "react-native-reanimated"],
            format: "esm",
            logLevel: "silent",
            metafile: true,
            plugins: [
                {
                    name: "package-entries",
                    setup(build) {
                        build.onResolve({ filter: /^@legendapp\/list\/(react|react-native|reanimated)$/ }, ({ path }) => ({
                            path: entries[path],
                        }));
                    },
                },
            ],
            write: false,
        });
        const inputs = Object.keys(metafile.inputs);
        expect(inputs).toContain("src/experimental/LegendList.tsx");
        expect(inputs).not.toContain("src/experimental/LegendList.native.tsx");
    }
});
