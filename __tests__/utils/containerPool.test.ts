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

        it("adds slots for the sticky headers one window can hold and the pinned one", () => {
            expect(getInitialContainerPoolSize(200, 14, 22, [30])).toBe(28);
            expect(getInitialContainerPoolSize(200, 14, 22, [30, 31, 32, 33, 34])).toBe(32);
            // 27 rows hold four headers spaced eight apart, wherever the window starts.
            expect(getInitialContainerPoolSize(200, 14, 22, [0, 8, 16, 24, 32, 40, 48, 56])).toBe(32);
        });

        it("ignores duplicate and out of range sticky indices, in any order", () => {
            expect(getInitialContainerPoolSize(200, 14, 22, [34, 30, 30, -1, 200])).toBe(29);
            expect(getInitialContainerPoolSize(30, 14, 22, [0, 4, 8, 12, 16])).toBe(30);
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
