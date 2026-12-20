import assert from "node:assert/strict";
import type { Options } from "tsup";
import { checkGraph } from "../../example-web/tests/experimental-bundle.mjs";
import config from "../../tsup.config";
import { experimentalMangleProps } from "../privateProperties";

// Apply the same isolation check to the shipped graph as to the source benchmark.
function guard(native: boolean): NonNullable<Options["esbuildPlugins"]>[number] {
    return {
        name: "independent-list",
        setup(build) {
            build.initialOptions.metafile = true;
            build.initialOptions.mangleProps = experimentalMangleProps;
            build.onEnd(({ metafile, errors }) => {
                if (errors.length) return;
                assert(metafile);
                const name = native ? "react-native" : "react";
                const root = Object.entries(metafile.outputs).find(
                    ([, file]) => file.entryPoint === `src/experimental/${name}.ts`,
                );
                assert(root, `Missing independent ${name} entry`);
                const [path, output] = root;
                const inputs = Object.fromEntries(Object.keys(output.inputs).map((key) => [key, metafile.inputs[key]]));
                checkGraph({ inputs, outputs: { [path]: output } }, native, false, true);
            });
        },
    };
}

export default (config as Options[]).map((options) => {
    const entries = Object.entries(options.entry as Record<string, string>);
    const plugins = [...(options.esbuildPlugins ?? [])];
    if (!options.dts) plugins.push(guard(entries.some(([name]) => name === "react-native")));
    return {
        ...options,
        entry: Object.fromEntries(
            entries.map(([name, file]) => [
                name,
                name === "react-native" || name === "react" ? `src/experimental/${name}.ts` : file,
            ]),
        ),
        esbuildPlugins: plugins,
        external: [...(options.external ?? []), "@legendapp/list/data-source"],
        outDir: "scripts/experimental/dist",
        tsconfig: "tsconfig.experimental.json",
    };
});
