import { expect, it, mock } from "bun:test";
import { createMockContext } from "../__mocks__/createMockContext";

it("keeps the web scroll callback and ref intact when sticky headers are enabled", async () => {
    // Load the DOM entry points independently of the suite's Metro aliases.
    const { Platform } = await import("../../src/platform/Platform?web");
    const { IsNewArchitecture } = await import("../../src/constants-platform?web");
    const { useStickyScrollHandler } = await import("../../src/platform/useStickyScrollHandler?web");
    expect(Platform.isWeb).toBe(true);
    expect(IsNewArchitecture).toBe(true);
    const onScroll = mock(() => {});
    const ref = { current: null };
    const handler = useStickyScrollHandler([0, 4], false, createMockContext(), onScroll, ref);
    expect(handler.refScrollView).toBe(ref);
    expect(handler.onScroll).toBe(onScroll);
});
