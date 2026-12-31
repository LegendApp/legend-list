// Global test setup for Legend List tests
import { afterEach, mock } from "bun:test";
import { registerReanimatedModuleMock } from "./__mocks__/reanimated";
import { cleanupRenders } from "./helpers/testingLibrary";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

// Ensure NODE_ENV defaults to a non-production value for dev-mode assertions
if (!process.env.NODE_ENV) {
    process.env.NODE_ENV = "test";
}

// Mock React Native constants if needed
if (typeof global.window === "undefined") {
    global.window = {} as any;
}

// Store original functions for restoration
const originalSetTimeout = globalThis.setTimeout;
const originalClearTimeout = globalThis.clearTimeout;
const originalRequestAnimationFrame = globalThis.requestAnimationFrame;
const originalCancelAnimationFrame = globalThis.cancelAnimationFrame;
const pendingAnimationFrames = new Set<ReturnType<typeof setTimeout>>();
const testRequestAnimationFrame: typeof requestAnimationFrame = (callback) => {
    const handle = originalSetTimeout(() => {
        pendingAnimationFrames.delete(handle);
        callback(Date.now());
    }, 0);
    pendingAnimationFrames.add(handle);
    return handle as unknown as number;
};
const testCancelAnimationFrame: typeof cancelAnimationFrame = (id) => {
    const handle = id as unknown as ReturnType<typeof setTimeout>;
    pendingAnimationFrames.delete(handle);
    originalClearTimeout(handle);
};

globalThis.requestAnimationFrame = originalRequestAnimationFrame ?? testRequestAnimationFrame;
globalThis.cancelAnimationFrame = originalCancelAnimationFrame ?? testCancelAnimationFrame;

// Force Bun's resolver to use React Native specific entry points like Metro does
const nativeModuleOverrides: Array<[string, string]> = [
    ["@/experimental/host", "../src/experimental/host.native.ts"],
    ["@/experimental/window", "../src/experimental/window.native.ts"],
];

// Bun's mock.restore() restores spies, but not mock.module() replacements. Snapshot
// the original exports before any test runs, including the native alias targets.
// Requiring them again during cleanup would just capture the last test's mock.
let baseModuleExports: Array<[string, Record<string, unknown>]> | undefined;

export function registerBaseModuleMocks() {
    registerReanimatedModuleMock();
    // Mock react-native module for all tests to avoid loading the real RN package
    mock.module("react-native", () => require("./__mocks__/react-native.ts"));
    mock.module("react-native/index.js", () => require("./__mocks__/react-native.ts"));

    if (baseModuleExports) {
        for (const [moduleSpecifier, exports] of baseModuleExports) {
            mock.module(moduleSpecifier, () => exports);
        }
    } else {
        for (const [moduleSpecifier, nativePath] of nativeModuleOverrides) {
            mock.module(moduleSpecifier, () => require(nativePath));
        }
    }
}

registerBaseModuleMocks();
const nativeMocks = require("./__mocks__/react-native.ts");
// Tests switch runtimes in place, while each shipped entry loads just one platform module.
Object.defineProperty(nativeMocks.Platform, "isWeb", { get: () => nativeMocks.Platform.OS === "web" });
const defaultPlatform = { ...nativeMocks.Platform };
const defaultI18nManager = { ...nativeMocks.I18nManager };
baseModuleExports = nativeModuleOverrides.map(([moduleSpecifier]) => [
    moduleSpecifier,
    { ...require(moduleSpecifier) },
]);
for (const moduleSpecifier of ["@legendapp/list/react-native", "@legendapp/list/react"]) {
    baseModuleExports.push([moduleSpecifier, { ...require(moduleSpecifier) }]);
}

// Global cleanup between tests to prevent contamination
afterEach(() => {
    cleanupRenders();

    for (const handle of pendingAnimationFrames) {
        originalClearTimeout(handle);
    }
    pendingAnimationFrames.clear();

    // Restore any potentially mocked functions
    if (globalThis.setTimeout !== originalSetTimeout) {
        globalThis.setTimeout = originalSetTimeout;
    }
    if (globalThis.clearTimeout !== originalClearTimeout) {
        globalThis.clearTimeout = originalClearTimeout;
    }
    globalThis.requestAnimationFrame = originalRequestAnimationFrame ?? testRequestAnimationFrame;
    globalThis.cancelAnimationFrame = originalCancelAnimationFrame ?? testCancelAnimationFrame;

    mock.restore();
    Object.assign(nativeMocks.Platform, defaultPlatform);
    Object.assign(nativeMocks.I18nManager, defaultI18nManager);
    registerBaseModuleMocks();
});
