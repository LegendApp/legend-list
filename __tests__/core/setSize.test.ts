import { describe, expect, it } from "bun:test";
import "../setup"; // Import global test setup

import { setSize } from "../../src/core/setSize";
import { listen$ } from "../../src/state/state";
import { createMockContext } from "../__mocks__/createMockContext";

describe("setSize", () => {
    it("stores the size before notifying totalSize listeners that re-enter setSize", () => {
        const ctx = createMockContext({ totalSize: 0 }, { totalSize: 0 });
        const observedSizes: Array<number | undefined> = [];

        listen$(ctx, "totalSize", () => {
            // A listener may synchronously query layout, which reads the size back and
            // calls setSize again for an unmeasured variable-height item.
            observedSizes.push(ctx.state.sizes.get("row"));
            if (ctx.state.sizes.get("row") === undefined) {
                setSize(ctx, "row", 100);
            }
        });

        setSize(ctx, "row", 100);

        expect(observedSizes).toEqual([100]);
        expect(ctx.state.sizes.get("row")).toBe(100);
        expect(ctx.state.totalSize).toBe(100);
    });
});
