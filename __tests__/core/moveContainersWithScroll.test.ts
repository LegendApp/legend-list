import { afterEach, describe, expect, it } from "bun:test";
import "../setup";

import { moveContainersWithScroll, setAlignItemsAtEndPadding } from "@/core/moveContainersWithScroll";
import { ScrollAdjustHandler } from "@/core/ScrollAdjustHandler";
import { Platform } from "@/platform/Platform";
import { peek$ } from "@/state/state";
import { createMockContext } from "../__mocks__/createMockContext";

const originalPlatform = Platform.OS;

function createContext(hasItemLayoutAnimationInternal: boolean) {
    return createMockContext({ scrollAdjust: 0 }, { props: { hasItemLayoutAnimationInternal } });
}

describe("moveContainersWithScroll", () => {
    afterEach(() => {
        Platform.OS = originalPlatform;
    });

    it("moves the containers with native scroll corrections when item layout animations are on", () => {
        const ctx = createContext(true);

        moveContainersWithScroll(ctx, 44);
        moveContainersWithScroll(ctx, -17);

        expect(peek$(ctx, "containersOffset")).toBe(27);
    });

    it("leaves the containers in place without item layout animations", () => {
        const ctx = createContext(false);

        moveContainersWithScroll(ctx, 44);

        expect(peek$(ctx, "containersOffset")).toBeUndefined();
    });

    it("leaves the containers in place on web", () => {
        Platform.OS = "web";
        const ctx = createContext(true);

        moveContainersWithScroll(ctx, 44);

        expect(peek$(ctx, "containersOffset")).toBeUndefined();
    });

    it("moves the containers in the same update as a scroll adjustment", () => {
        const ctx = createContext(true);
        const handler = new ScrollAdjustHandler(ctx);
        ctx.state.scrollAdjustHandler = handler;

        handler.requestAdjust(44);

        expect(peek$(ctx, "scrollAdjust")).toBe(44);
        expect(peek$(ctx, "containersOffset")).toBe(44);
    });

    it("moves the containers against an alignItemsAtEnd spacer change, so rows glide instead of jumping", () => {
        const ctx = createContext(true);

        setAlignItemsAtEndPadding(ctx, 300);
        setAlignItemsAtEndPadding(ctx, 317);

        expect(peek$(ctx, "alignItemsAtEndPadding")).toBe(317);
        expect(peek$(ctx, "containersOffset")).toBe(-317);
    });

    it("sets the spacer alone without item layout animations", () => {
        const ctx = createContext(false);

        setAlignItemsAtEndPadding(ctx, 120);

        expect(peek$(ctx, "alignItemsAtEndPadding")).toBe(120);
        expect(peek$(ctx, "containersOffset")).toBeUndefined();
    });
});
