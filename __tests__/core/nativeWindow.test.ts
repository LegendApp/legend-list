import { expect, it } from "bun:test";
import "../setup";

import { Viewport } from "@/core/Viewport";
import { Platform } from "@/platform/Platform";
import { createMockContext } from "../__mocks__/createMockContext";

it("uses the supplied margins once and resumes JS projection outside the native window pass", () => {
    const os = Platform.OS;
    Platform.OS = "android";
    try {
        const ctx = createMockContext({ totalSize: 10000 }, { scrollLength: 400 });
        const sample = () => new Viewport(ctx, 2000, 250, 2, true);
        const baseline = sample();
        expect([baseline.top, baseline.bottom, baseline.projection]).toEqual([1937.5, 2837.5, 62.5]);
        const supplied = new Viewport(ctx, 2000, 250, 2, true, { after: 315, before: 185, offset: 2000, speed: 1 });
        ctx.state.scrollForNextCalculateItemsInView = { bottom: 4000, top: 1000 };
        expect(supplied.fits()).toBe(false);
        expect([supplied.top, supplied.bottom, supplied.projection]).toEqual([1815, 2715, 0]);
        supplied.move(2020);
        expect([supplied.top, supplied.bottom]).toEqual([1835, 2735]);
        expect(sample().projection).toBe(62.5);
        expect(sample().fits()).toBe(true);
        ctx.state.scrollForNextCalculateItemsInView = { bottom: 2450, top: 1950 };
        expect(sample().fits()).toBe(false);
        expect(sample().fits(true)).toBe(true);
        ctx.state.scrollForNextCalculateItemsInView.bottom = 2350;
        expect(sample().fits(true)).toBe(false);
    } finally {
        Platform.OS = os;
    }
});
