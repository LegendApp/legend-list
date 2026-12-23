import { mock } from "bun:test";

// The shared setup replaces the window module with its native version, even for a relative import.
// The query gives this copy its own entry in the module registry.
export const webWindow: typeof import("../../src/experimental/window") = {
    ...require("../../src/experimental/window.ts?web"),
};

// Unit tests run with the native build's constants and window rules. Call this inside a test of the web list to use
// those its bundle ships. The shared cleanup restores the native ones after each test.
export function useWebHost() {
    mock.module("@/experimental/host", () => ({ isNative: false, isWeb: true }));
    mock.module("@/experimental/window", () => webWindow);
}
