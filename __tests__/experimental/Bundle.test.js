import { expect, test } from "bun:test";
import { createRequire } from "node:module";
import { candidate, checkGraph, measure } from "../../example-web/tests/experimental-bundle.mjs";

const require = createRequire(import.meta.url);
const esbuild = createRequire(require.resolve("tsup"))("esbuild");

for (const native of [false, true]) {
    test(`the independent ${native ? "native" : "web"} list builds with and without the collection`, async () => {
        await measure(native, false);
        await measure(native, true);
    });
}

test("rejects a fallback to the public list even if the independent code is also present", async () => {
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
    for (const contents of [publicList, independent + publicList]) {
        const mixed = await graph(contents);
        expect(() => checkGraph(mixed, false, false)).toThrow(/Independent list imported/);
    }
    const withOldStore = await graph(
        `${independent}export { useDataSource } from "./src/data-source";export { createListLayout } from "./src/core/LayoutStore";`,
    );
    expect(() => checkGraph(withOldStore, false, true)).toThrow(/Independent list imported .*LayoutStore/);
    const hidden = await graph(`${independent}export { LegendList } from "@legendapp/list/react";`, [
        "@legendapp/list/react",
    ]);
    expect(() => checkGraph(hidden, false, false)).toThrow(/@legendapp/);
    const missing = await graph('export { Geometry } from "./src/experimental/Geometry";');
    expect(() => checkGraph(missing, false, false)).toThrow(/Missing independent implementation/);
});
