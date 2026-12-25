const { withMainApplication } = require("expo/config-plugins");

const registration = "add(0, dev.legendapp.synchronousscroll.SynchronousScrollPackage())";

module.exports = function withSynchronousScroll(config) {
    return withMainApplication(config, (config) => {
        const app = config.modResults;
        const existing =
            /^\s*add\(\s*0\s*,\s*(?:dev\.legendapp\.synchronousscroll\.)?SynchronousScrollPackage\(\s*\)\s*\)/m;
        if (existing.test(app.contents)) return config;

        const packages = /^([ \t]*)(?:return[ \t]+)?PackageList\(this\)\.packages\.apply\s*\{[ \t]*(\r?\n)/gm;
        if (
            app.language !== "kt" ||
            [...app.contents.matchAll(packages)].length !== 1 ||
            /\bSynchronousScrollPackage\s*\(/.test(app.contents)
        ) {
            throw new Error(
                "Cannot register Legend List in MainApplication. Remove @legendapp/list-synchronous-scroll from Expo plugins and register SynchronousScrollPackage manually at index 0.",
            );
        }

        // React Native uses the first package that provides the vertical scroll manager.
        app.contents = app.contents.replace(
            packages,
            (block, indent, newline) => block + indent + "  " + registration + newline,
        );
        return config;
    });
};
