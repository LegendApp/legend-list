import { describe, expect, it } from "bun:test";
import "../setup";

import { getAutoOtherAxisStyle } from "../../src/components/listComponentStyles";

describe("ListComponent", () => {
    it("uses measured height as a minimum for horizontal lists that need cross-axis sizing", () => {
        expect(
            getAutoOtherAxisStyle({
                horizontal: true,
                needsOtherAxisSize: true,
                otherAxisSize: 200,
            }),
        ).toEqual({ minHeight: 200 });
    });

    it("uses measured width as a minimum for vertical lists that need cross-axis sizing", () => {
        expect(
            getAutoOtherAxisStyle({
                horizontal: false,
                needsOtherAxisSize: true,
                otherAxisSize: 320,
            }),
        ).toEqual({ minWidth: 320 });
    });

    for (const horizontal of [true, false]) {
        it(`respects a caller-specified cross-axis size ${horizontal ? "height" : "width"}`, () => {
            for (const size of [0, 5, "50%"] as const) {
                expect(
                    getAutoOtherAxisStyle({
                        horizontal,
                        needsOtherAxisSize: true,
                        otherAxisSize: 100,
                        style: horizontal ? { height: size } : { width: size },
                    }),
                ).toBeUndefined();
            }
        });
    }

    it("does not return an override when cross-axis sizing is not needed", () => {
        expect(
            getAutoOtherAxisStyle({
                horizontal: true,
                needsOtherAxisSize: false,
                otherAxisSize: 200,
            }),
        ).toBeUndefined();
    });

    it("does not return an override for missing or zero measured cross-axis size", () => {
        expect(
            getAutoOtherAxisStyle({
                horizontal: true,
                needsOtherAxisSize: true,
                otherAxisSize: undefined,
            }),
        ).toBeUndefined();

        expect(
            getAutoOtherAxisStyle({
                horizontal: false,
                needsOtherAxisSize: true,
                otherAxisSize: 0,
            }),
        ).toBeUndefined();
    });
});
