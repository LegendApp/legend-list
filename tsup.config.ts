import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { defineConfig, type Options } from "tsup";
import { checkGraph } from "./example-web/tests/viewport-bundle.mjs";
import { viewportProperties, mangleCache } from "./scripts/privateProperties";

// Apply the same isolation check to the shipped graph as to the source benchmark.
function guard(native: boolean): NonNullable<Options["esbuildPlugins"]>[number] {
    return {
        name: "independent-list",
        setup(build) {
            build.initialOptions.metafile = true;
            build.onEnd(({ metafile, errors }) => {
                if (errors.length) return;
                assert(metafile);
                const name = native ? "react-native" : "react";
                const root = Object.entries(metafile.outputs).find(
                    ([, file]) => file.entryPoint === `src/${name}.ts`,
                );
                assert(root, `Missing independent ${name} entry`);
                const [path, output] = root;
                const inputs = Object.fromEntries(Object.keys(output.inputs).map((key) => [key, metafile.inputs[key]]));
                checkGraph({ inputs, outputs: { [path]: output } }, native, true);
            });
        },
    };
}

// esbuild's define cannot replace properties of an imported binding. Specialize
// only our platform facade, leaving React Native's runtime OS untouched.
function specializePlatform(web: boolean): Options["esbuildPlugins"] {
    return [
        {
            name: "legend-platform",
            setup(build) {
                build.onLoad({ filter: /\.tsx?$/ }, async ({ path }) => {
                    const source = await readFile(path, "utf8");
                    if (!source.includes('from "@/platform/Platform"')) return;
                    const contents = source.replace(/\bPlatform\.isWeb\b/g, String(web));
                    return {
                        contents: web ? contents.replace(/\bPlatform\.OS\b/g, '"web"') : contents,
                        loader: path.endsWith(".tsx") ? "tsx" : "ts",
                    };
                });
            },
        },
    ];
}

const external = [
    "react",
    "react-dom",
    "react-native",
    "react-native-keyboard-controller",
    "react-native-reanimated",
    "@legendapp/list",
    "@legendapp/list/react",
    "@legendapp/list/react-native",
    "@legendapp/list/animated",
    "@legendapp/list/reanimated",
];

const webEntryPoints: Record<string, string> = {
    "masonry-react": "src/masonry-react.ts",
    react: "src/react.ts",
};

const nativeEntryPoints = {
    animated: "src/integrations/animated.tsx",
    keyboard: "src/integrations/keyboard.tsx",
    masonry: "src/masonry.ts",
    "react-native": "src/react-native.ts",
    reanimated: "src/integrations/reanimated.tsx",
    "section-list": "src/section-list/index.ts",
};

const dtsEntryPoints = {
    ...webEntryPoints,
    ...nativeEntryPoints,
};

const dtsConfigs: Options[] = Object.entries(dtsEntryPoints).map(([name, entry]) => ({
    clean: false,
    dts: { only: true },
    entry: { [name]: entry },
    external,
    format: ["cjs"],
    name: `dts:${name}`,
    silent: true,
    splitting: false,
}));

export default defineConfig([
    ...[false, true].map(
        (development): Options => ({
            clean: !development,
            define: { __DEV__: String(development) },
            dts: false,
            entry: development ? { "react.development": webEntryPoints.react } : webEntryPoints,
            esbuildOptions(options) {
                Object.assign(options, viewportProperties);
                options.mangleCache = { ...mangleCache };
            },
            esbuildPlugins: [...specializePlatform(true)!, guard(false)],
            external,
            format: ["cjs", "esm"],
            silent: true,
            splitting: false,
            target: "es2020",
            treeshake: true,
        }),
    ),
    {
        clean: false,
        dts: false,
        entry: nativeEntryPoints,
        esbuildOptions(options) {
            Object.assign(options, viewportProperties);
            options.mangleCache = { ...mangleCache };
            options.resolveExtensions = [".native.tsx", ".native.ts", ".tsx", ".ts", ".json"];
        },
        esbuildPlugins: [...specializePlatform(false)!, guard(true)],
        external,
        format: ["cjs", "esm"],
        silent: true,
        splitting: false,
        target: "es2020",
        treeshake: true,
    },
    ...dtsConfigs,
]);
