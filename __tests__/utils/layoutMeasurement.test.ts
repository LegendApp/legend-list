import { afterEach, describe, expect, it, spyOn } from "bun:test";
import { PixelRatio } from "../../src/platform/PixelRatio";
import { Platform } from "../../src/platform/Platform";
import { getMeasuredItemSize } from "../../src/utils/layoutMeasurement";

describe("getMeasuredItemSize", () => {
    const originalOS = Platform.OS;

    afterEach(() => {
        Platform.OS = originalOS;
    });

    it("ignores a 1 px snap on non-Android native after roundSize shifts the stored baseline (3x)", () => {
        Platform.OS = "ios";
        const ratioSpy = spyOn(PixelRatio, "get").mockReturnValue(3);
        try {
            // 179 px / 3 = 59.6667 pt -> roundSize stores 59.625 pt
            const stored = getMeasuredItemSize(179 / 3, undefined);
            expect(stored).toBe(59.625);

            // A 1 px snap to 180 px = 60.0 pt is 0.3333 pt from raw, but 0.375 pt from 59.625 pt.
            expect(getMeasuredItemSize(180 / 3, stored)).toBe(stored);
            // A real 2 px change should still be accepted.
            expect(getMeasuredItemSize(181 / 3, stored)).toBe(60.375);
        } finally {
            ratioSpy.mockRestore();
        }
    });

    it("ignores a 1 px snap at 2.625x when roundSize is used", () => {
        Platform.OS = "ios";
        const ratioSpy = spyOn(PixelRatio, "get").mockReturnValue(2.625);
        try {
            // 157 px / 2.625 = 59.8095 pt -> roundSize stores 59.75 pt
            const stored = getMeasuredItemSize(157 / 2.625, undefined);
            expect(stored).toBe(59.75);

            // A 1 px snap to 158 px = 60.1905 pt is 0.381 pt from raw, but 0.4405 pt from 59.75 pt.
            expect(getMeasuredItemSize(158 / 2.625, stored)).toBe(stored);
        } finally {
            ratioSpy.mockRestore();
        }
    });

    it("keeps Android raw without adding rounding slack", () => {
        Platform.OS = "android";
        const ratioSpy = spyOn(PixelRatio, "get").mockReturnValue(2.625);
        try {
            const raw = 157 / 2.625;
            expect(getMeasuredItemSize(raw, undefined)).toBe(raw);
            // 1 px snap is ignored against raw size
            expect(getMeasuredItemSize(158 / 2.625, raw)).toBe(raw);
            // A 1.15 px change exceeds 1/2.625 + 0.01 and is accepted
            const changed = 158.15 / 2.625;
            expect(getMeasuredItemSize(changed, raw)).toBe(changed);
        } finally {
            ratioSpy.mockRestore();
        }
    });

    it("rounds to whole pixels on web", () => {
        Platform.OS = "web";
        expect(getMeasuredItemSize(59.6, 59)).toBe(60);
    });
});
