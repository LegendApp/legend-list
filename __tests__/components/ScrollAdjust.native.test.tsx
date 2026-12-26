import { Signal } from "@/state/Signal";
import { describe, expect, it } from "bun:test";
import "../setup";

import { ScrollAdjust } from "@/components/ScrollAdjust";
import { Platform } from "@/platform/Platform";
import { StateProvider, useStateContext } from "@/state/state";
import { createMockState } from "../__mocks__/createMockState";
import { render } from "../helpers/testingLibrary";

function Setup({ horizontal, adjust = 50 }: { horizontal: boolean; adjust?: number }) {
    const ctx = useStateContext();
    ctx.state = createMockState({ props: { horizontal } });
    ctx.values.set(Signal.scrollAdjust, adjust);
    ctx.values.set(Signal.scrollAdjustUserOffset, 25);
    return <ScrollAdjust />;
}

describe("ScrollAdjust native axis", () => {
    it.each([
        ["android", false, 50, { left: 0, top: 10_000_075, transform: undefined }],
        ["android", true, 50, { left: 10_000_075, top: 0, transform: undefined }],
        ["ios", false, 15_962.375, { left: 0, top: 10_000_000, transform: [{ translateY: 15_987.375 }] }],
        ["ios", true, -50.375, { left: 10_000_000, top: 0, transform: [{ translateX: -25.375 }] }],
    ] as const)("places the spacer on %s with horizontal=%s", (platform, horizontal, adjust, expected) => {
        const previousPlatform = Platform.OS;
        Platform.OS = platform;
        try {
            const { toJSON, unmount } = render(
                <StateProvider>
                    <Setup adjust={adjust} horizontal={horizontal} />
                </StateProvider>,
            );
            const style = (toJSON() as any)?.props?.style;
            unmount();
            const { transform, ...position } = expected;
            expect(style).toMatchObject(position);
            expect(style?.transform).toEqual(transform);
        } finally {
            Platform.OS = previousPlatform;
        }
    });

    it("is never flattened out of the native view tree", () => {
        for (const horizontal of [false, true]) {
            const { toJSON, unmount } = render(
                <StateProvider>
                    <Setup horizontal={horizontal} />
                </StateProvider>,
            );

            expect((toJSON() as any)?.props?.collapsable).toBe(false);

            unmount();
        }
    });
});
