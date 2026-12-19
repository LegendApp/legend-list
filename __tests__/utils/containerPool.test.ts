import { getExpandedContainerPoolSize, getInitialContainerPoolSize } from "@/utils/containerPool";
import { describe, expect, it } from "bun:test";

describe("containerPool", () => {
    describe("getInitialContainerPoolSize", () => {
        it("reserves 20 percent beyond the full window regardless of initial alignment", () => {
            expect(getInitialContainerPoolSize(100, 10, 23)).toBe(28);
            expect(getInitialContainerPoolSize(100, 23, 23)).toBe(28);
            expect(getInitialContainerPoolSize(100, 10, 16)).toBe(20);
        });

        it("limits spare slots to available data without dropping active containers", () => {
            expect(getInitialContainerPoolSize(0, 0, 0)).toBe(0);
            expect(getInitialContainerPoolSize(15, 10, 23)).toBe(15);
            expect(getInitialContainerPoolSize(5, 10, 23)).toBe(10);
        });
    });

    describe("getExpandedContainerPoolSize", () => {
        it("returns 0 when there is no data or no active containers", () => {
            expect(getExpandedContainerPoolSize(0, 10)).toBe(0);
            expect(getExpandedContainerPoolSize(10, 0)).toBe(0);
        });

        it("grows by 50 percent when there is enough data", () => {
            expect(getExpandedContainerPoolSize(100, 20)).toBe(30);
        });

        it("caps expansion to the useful container count", () => {
            expect(getExpandedContainerPoolSize(25, 20)).toBe(25);
            expect(getExpandedContainerPoolSize(5, 20)).toBe(20);
        });
    });
});
