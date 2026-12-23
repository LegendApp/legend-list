import { mock } from "bun:test";

// Unit tests run with the native build's constant. Call this inside a test of the web list to use
// the value its bundle ships. The shared cleanup restores the native one after each test.
export function useWebHost() {
    mock.module("@/experimental/host", () => ({ isNative: false, isWeb: true }));
}
