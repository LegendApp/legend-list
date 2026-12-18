import { describe, expect, it, mock, spyOn } from "bun:test";
import "../setup";

import { ScrollAdjust } from "@/components/ScrollAdjust";
import { PixelRatio } from "@/platform/PixelRatio";
import { Platform } from "@/platform/Platform";
import { StateProvider, set$, useStateContext } from "@/state/state";
import { createMockState } from "../__mocks__/createMockState";
import { act, render } from "../helpers/testingLibrary";

describe("ScrollAdjust native axis", () => {
    it.each([
        ["iOS Fabric 3x", "ios", true, 3, [2, 0, 4, 0]],
        ["iOS Fabric 2x", "ios", true, 2, [2, 0, 4, 0]],
        ["iOS Paper", "ios", false, 3, [2, -1, 4, 0]],
        ["Android", "android", true, 2.625, [2, -1, 4, 0]],
    ] as const)("keeps the anchor on accepted pixel boundaries on %s", (_, platform, fabric, scale, expected) => {
        spyOn(PixelRatio, "get").mockReturnValue(scale);
        mock.module("@/constants-platform", () => ({ IsNewArchitecture: fabric }));
        Platform.OS = platform;
        let ctx: ReturnType<typeof useStateContext>;
        function Setup({ horizontal }: { horizontal: boolean }) {
            ctx = useStateContext();
            ctx.state = createMockState({ props: { horizontal } });
            ctx.values.set("scrollAdjust", -25);
            ctx.values.set("scrollAdjustUserOffset", 25);
            return <ScrollAdjust />;
        }
        for (const horizontal of [false, true]) {
            const { toJSON, unmount } = render(
                <StateProvider>
                    <Setup horizontal={horizontal} />
                </StateProvider>,
            );
            const axis = horizontal ? "translateX" : "translateY";
            const style = () => toJSON().props.style;
            expect(style().left).toBe(horizontal ? 10_000_000 : 0);
            expect(style().top).toBe(horizontal ? 0 : 10_000_000);
            // Fabric can skip the first commit and compare the second directly with zero.
            for (const [index, pixels] of [2, -1, 4.2, 0].entries()) {
                act(() => {
                    set$(ctx, "scrollAdjust", -25 + pixels / scale);
                });
                expect(style().transform[0][axis] * scale).toBeCloseTo(expected[index]);
            }
            unmount();
        }
    });

    it("keeps distinct iOS Fabric positions more than half a point apart after float32 conversion", () => {
        Platform.OS = "ios";
        let ctx: ReturnType<typeof useStateContext>;
        function Setup() {
            ctx = useStateContext();
            ctx.state = createMockState();
            return <ScrollAdjust />;
        }
        const { toJSON } = render(
            <StateProvider>
                <Setup />
            </StateProvider>,
        );
        for (const sign of [1, -1]) {
            let previous = 0;
            for (const delta of [-2 / 3, 0, 2 / 3, 4 / 3, 2]) {
                const requested = sign * (2 ** 21 + delta);
                act(() => {
                    set$(ctx, "scrollAdjust", requested);
                });
                const position = Math.fround(toJSON().props.style.transform[0].translateY);
                expect(Math.abs(position - requested)).toBeLessThanOrEqual(0.5);
                if (position !== previous) expect(Math.abs(position - previous)).toBeGreaterThan(0.5);
                previous = position;
            }
        }
    });

    it("keeps the adjustment in layout on macOS", () => {
        Object.assign(Platform, { OS: "macos" });
        function Setup() {
            const ctx = useStateContext();
            ctx.state = createMockState();
            ctx.values.set("scrollAdjust", -131.9);
            return <ScrollAdjust />;
        }
        const { toJSON } = render(
            <StateProvider>
                <Setup />
            </StateProvider>,
        );
        const style = toJSON().props.style;
        expect(style.top).toBe(10_000_000 - 131.9);
        expect(style.transform).toBeUndefined();
    });
});
