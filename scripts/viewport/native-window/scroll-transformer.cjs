// Count events before React Native invokes the optional list handler. Installing
// a listener on the list would itself turn off native event suppression.
const fs = require("node:fs");
const rn = require(require.resolve("@react-native/metro-babel-transformer", { paths: [process.env.RN_MODULES] }));

exports.getCacheKey = () => rn.getCacheKey() + fs.readFileSync(__filename, "utf8");
exports.transform = (input) => {
    if (input.filename.endsWith("/Libraries/Components/ScrollView/ScrollView.js")) {
        const marker = "this._observedScrollSinceBecomingResponder = true;";
        if (input.src.split(marker).length !== 2) throw Error("Expected one RN ScrollView._handleScroll");
        const src = input.src.replace(marker, marker + "\n global.__windowScrollEvent?.(!!this.props.onScroll);");
        return rn.transform({ ...input, src });
    }
    return rn.transform(input);
};
