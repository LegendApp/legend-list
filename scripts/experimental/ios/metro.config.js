const { dirname } = require("node:path");
const deps = require("node:fs").realpathSync(process.env.RN_MODULES);
const fromHost = require("node:module").createRequire(deps + "/../package.json");
const { getDefaultConfig, mergeConfig } = fromHost("@react-native/metro-config");

module.exports = mergeConfig(getDefaultConfig(__dirname), {
    maxWorkers: 2,
    watchFolders: [dirname(deps)],
    resolver: { nodeModulesPaths: [deps] },
});
