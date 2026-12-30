import { afterEach, describe, expect, it, mock } from "bun:test";
import "../setup";

import { cancelScroll } from "@/core/cancelScroll";
import { WorkKey } from "@/core/ScheduledWork";
import { updateScroll } from "@/core/updateScroll";
import { Platform } from "@/platform/Platform";
import { createImperativeHandle } from "@/utils/createImperativeHandle";
import { requestAdjust } from "@/utils/requestAdjust";
import { createMockContext } from "../__mocks__/createMockContext";

const originalPlatform = Platform.OS;

afterEach(() => {
    Platform.OS = originalPlatform;
});

function createAdjustedContext(platform: "ios" | "android") {
    Platform.OS = platform;
    const ctx = createMockContext(
        { readyToRender: true, totalSize: 3000 },
        {
            didContainersLayout: true,
            didFinishInitialScroll: true,
            props: { data: ["a"], maintainVisibleContentPosition: { data: true, size: false } },
            refScroller: {
                current: {
                    getCurrentScrollOffset: () => 900,
                    getMaxScrollOffset: () => 2500,
                    scrollTo: mock(() => {}),
                },
            } as any,
            scroll: 900,
            scrollLength: 500,
            scrollPending: 900,
        },
    );
    requestAdjust(ctx, 600, "data");
    return ctx;
}

describe.each(["ios", "android"] as const)("public cancelScroll clears MVCP ignore window (%s)", (platform) => {
    it("clears the ignore window so an immediate direct scroll updates state.scroll", () => {
        const ctx = createAdjustedContext(platform);
        try {
            expect(ctx.state.scroll).toBe(1500);
            expect(ctx.state.ignoreScrollFromMVCP).toEqual({ lt: 1200 });
            expect(ctx.state.scheduledWork.has(WorkKey.clearMVCPScrollIgnore)).toBe(true);

            ctx.state.ignoreScrollFromMVCPIgnored = true;
            createImperativeHandle(ctx).cancelScroll();

            expect(ctx.state.ignoreScrollFromMVCP).toBeUndefined();
            expect(ctx.state.ignoreScrollFromMVCPIgnored).toBe(false);
            expect(ctx.state.scheduledWork.has(WorkKey.clearMVCPScrollIgnore)).toBe(false);

            updateScroll(ctx, 1000, true);
            expect(ctx.state.scroll).toBe(1000);
        } finally {
            ctx.state.scheduledWork.dispose();
        }
    });

    it("leaves internal cancelScroll(ctx) MVCP ignore window intact", () => {
        const ctx = createAdjustedContext(platform);
        try {
            expect(ctx.state.scroll).toBe(1500);
            expect(ctx.state.ignoreScrollFromMVCP).toEqual({ lt: 1200 });

            cancelScroll(ctx);

            expect(ctx.state.ignoreScrollFromMVCP).toEqual({ lt: 1200 });
            expect(ctx.state.scheduledWork.has(WorkKey.clearMVCPScrollIgnore)).toBe(true);

            updateScroll(ctx, 1000, true);
            expect(ctx.state.scroll).toBe(1500);
            expect(ctx.state.ignoreScrollFromMVCPIgnored).toBe(true);
        } finally {
            ctx.state.scheduledWork.dispose();
        }
    });
});
