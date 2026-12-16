import { readFile } from "node:fs/promises";
import { defineConfig, type Options } from "tsup";
import { mangleCache, mangleProps } from "./scripts/privateProperties";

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
    "data-source": "src/data-source.ts",
    react: "src/react.ts",
};

const nativeEntryPoints = {
    animated: "src/integrations/animated.tsx",
    keyboard: "src/integrations/keyboard.tsx",
    "keyboard-legacy": "src/integrations/keyboard-legacy.tsx",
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
    {
        clean: true,
        define: { __DEV__: "false" },
        dts: false,
        entry: webEntryPoints,
        esbuildOptions(options) {
            options.mangleProps = mangleProps;
            options.mangleCache = { ...mangleCache };
        },
        esbuildPlugins: specializePlatform(true),
        external,
        format: ["cjs", "esm"],
        silent: true,
        splitting: false,
        target: "es2020",
        treeshake: true,
    },
    {
        clean: false,
        dts: false,
        entry: nativeEntryPoints,
        esbuildOptions(options) {
            options.mangleProps = mangleProps;
            options.mangleCache = { ...mangleCache };
            options.resolveExtensions = [".native.tsx", ".native.ts", ".tsx", ".ts", ".json"];
        },
        esbuildPlugins: specializePlatform(false),
        external,
        format: ["cjs", "esm"],
        silent: true,
        splitting: false,
        target: "es2020",
        treeshake: true,
    },
    ...dtsConfigs,
]);
