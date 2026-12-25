#!/bin/bash
# Build a standalone arm64 Simulator app from Release frameworks cached by React Native.
set -euo pipefail
src=$(cd "$(dirname "$0")" && pwd)
: "${RN_MODULES:?Set RN_MODULES to the absolute path of the React Native 0.88.1 node_modules}"
dest=${1:?Pass a fresh output directory}
mkdir "$dest"
dest=$(cd "$dest" && pwd)
cache=${RN_CACHE:-$HOME/Library/Caches/ReactNative}
rn="$RN_MODULES/react-native"
host="$dest/host"
app="$dest/ListCoverage.app"
pkg="$host/node_modules/@legendapp/list-synchronous-scroll"
mkdir -p "$app/Frameworks" "$pkg" "$dest/core" "$dest/deps" "$dest/hermes"
cp -R packages/synchronous-scroll/{src,ios,package.json} "$pkg"
cp "$src"/{Fixture,Probe}.mm "$dest/"
cp "$src"/{metro.config.js,coverage.js} "$host/"
if [[ ${LIST_APP_MATRIX:-0} == 1 ]]; then
    cp "$src/../appMatrix.js" "$host/index.js"
elif [[ ${LIST_WINDOW:-0} == 1 ]]; then
    cp "$src"/../native-window/{index.js,score.js,scroll-transformer.cjs,metro.config.js} "$host/"
elif [[ ${LIST_STARTUP:-0} == 1 ]]; then
    cp "$src/startup.js" "$host/index.js"
elif [[ ${LIST_PRECISION:-0} == 1 ]]; then
    cp "$src/precision.js" "$host/index.js"
elif [[ ${LIST_APP_CASES:-0} == 1 ]]; then
    cp "$src/appCases.js" "$host/index.js"
else
    cp "$src/index.js" "$host/"
fi
rounds=${LIST_JUMP_ROUNDS:-0}
[[ $rounds =~ ^(0|[1-9][0-9]*)$ ]] || exit 2
printf 'export default %d;\n' "$rounds" > "$host/jumpRounds.js"
echo '{"name":"list-coverage","private":true}' > "$host/package.json"
export LIST_UNEVEN_REFERENCE=${LIST_UNEVEN_REFERENCE:-1eab543233fc05904302710b161f941d70e2f4d3}
node benchmarks/independent/native.mjs "$host" --uneven
tar -xzf "$cache/reactnative-core-0.88.1-release.tar.gz" -C "$dest/core"
tar -xzf "$cache/reactnative-dependencies-0.88.1-release.tar.gz" -C "$dest/deps"
tar -xzf "$cache/hermes-ios-260318099.0.5-release.tar.gz" -C "$dest/hermes"
variant=ios-arm64_x86_64-simulator
deps="$dest/deps/packages/react-native/third-party"
hermes="$dest/hermes/destroot"
cp -R "$dest/core/React.xcframework/$variant/React.framework" \
      "$deps/ReactNativeDependencies.xcframework/$variant/ReactNativeDependencies.framework" \
      "$hermes/Library/Frameworks/universal/hermesvm.xcframework/$variant/hermesvm.framework" "$app/Frameworks"
for framework in "$app"/Frameworks/*.framework; do codesign --force --sign - "$framework"; done
node "$RN_MODULES/@react-native/codegen/lib/cli/combine/combine-js-to-schema-cli.js" "$dest/schema.json" "$pkg/src/specs"
node "$rn/scripts/generate-specs-cli.js" -p ios -s "$dest/schema.json" -o "$dest/gen" -n LegendListSynchronousScrollSpec -t components
xcrun --sdk iphonesimulator clang++ -target arm64-apple-ios16.4-simulator \
    -isysroot "$(xcrun --sdk iphonesimulator --show-sdk-path)" -O2 -std=c++20 -DNDEBUG -fobjc-arc \
    -DRCT_NEW_ARCH_ENABLED=1 -F"$app/Frameworks" -I"$dest/gen" -I"$pkg/ios" \
    -I"$rn/ReactCommon" -I"$rn/ReactCommon/jsi" -I"$dest/core/ReactNativeHeaders.xcframework/$variant/Headers" \
    -I"$deps/ReactNativeDependenciesHeaders.xcframework/$variant/Headers" \
    -framework React -framework ReactNativeDependencies -framework hermesvm -framework UIKit \
    -framework QuartzCore -framework CoreGraphics -Wl,-rpath,@executable_path/Frameworks \
    "$pkg/ios/LegendListSynchronousScroll.mm" "$pkg/ios/LegendListStickyHeader.mm" "$pkg/ios/LegendListRowBlock.mm" \
    "$dest/gen"/react/renderer/components/LegendListSynchronousScrollSpec/{ComponentDescriptors,EventEmitters,Props,ShadowNodes}.cpp \
    "$dest/Fixture.mm" "$dest/Probe.mm" -o "$app/ListCoverage"
plutil -create xml1 "$app/Info.plist"
plist() { plutil -insert "$@" "$app/Info.plist"; }
plist CFBundleIdentifier -string dev.legend.list.coverage
plist CFBundleName -string ListCoverage
plist CFBundleExecutable -string ListCoverage
plist CFBundlePackageType -string APPL
plist CFBundleShortVersionString -string 1.0
plist CFBundleVersion -string 1
plist CFBundleSupportedPlatforms -json '["iPhoneSimulator"]'
plist DTPlatformName -string iphonesimulator
plist MinimumOSVersion -string 16.4
plist UIDeviceFamily -json '[1]'
plist UILaunchScreen -json '{}'
cd "$host"
"$RN_MODULES/.bin/metro" build index.js --platform ios --dev false --minify true --config metro.config.js --out "$host/main.jsbundle"
"$hermes/bin/hermesc" -O -emit-binary -out "$app/main.jsbundle" "$host/main.jsbundle.js" 2>"$dest/hermes.log" || {
    tail -20 "$dest/hermes.log" | cut -c1-240 >&2
    exit 1
}
codesign --force --sign - "$app"
codesign --verify --deep --strict "$app"
echo "$app"
