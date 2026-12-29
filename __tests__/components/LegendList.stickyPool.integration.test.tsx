import { afterEach, beforeEach, describe, expect, it, spyOn } from "bun:test";
import "../setup";

import { Animated, Text } from "react-native";

import { Platform } from "../../src/platform/Platform";
import { peek$ } from "../../src/state/state";
import { mountList } from "./LegendList.showImmediately.cases";

const initialPlatform = Platform.OS;
const every = (step: number) => Array.from({ length: 10 }, (_, i) => 30 + i * step);

describe("sticky header container pool", () => {
    let warn: ReturnType<typeof spyOn>;
    const prototype = Animated.Value.prototype as { interpolate?: unknown };
    const originalInterpolate = prototype.interpolate;

    beforeEach(() => {
        warn = spyOn(console, "warn").mockImplementation(() => {});
        prototype.interpolate ??= () => 0;
    });

    afterEach(() => {
        warn.mockRestore();
        prototype.interpolate = originalInterpolate;
        Platform.OS = initialPlatform;
    });

    for (const recycleItems of [false, true]) {
        it.each([
            ["one header", [30]],
            ["adjacent headers", [30, 31, 32, 33, 34]],
            ["a header every 8 rows", every(8)],
            ["a header every 4 rows", every(4)],
        ])(`keeps the initial pool while scrolling to %s, recycleItems ${recycleItems}`, async (_label, sticky) => {
            const list = await mountList("ios", {
                data: Array.from({ length: 200 }, (_, i) => `row-${i}`),
                drawDistance: 250,
                estimatedItemSize: 50,
                estimatedListSize: { height: 600, width: 300 },
                getFixedItemSize: () => 50,
                recycleItems,
                renderItem: ({ item }) => <Text>{item}</Text>,
                stickyHeaderIndices: sticky as number[],
            });
            try {
                list.mount();
                list.layout(600);
                list.tick(200);
                const pooled = peek$(list.context(), "numContainersPooled");
                for (let y = 50; y <= 4000; y += 50) {
                    list.emitScroll(y);
                    list.tick(100);
                }
                expect(list.state().stickyContainerPool.size).toBeGreaterThan(0);
                expect(peek$(list.context(), "numContainersPooled")).toBe(pooled);
                const messages = warn.mock.calls.map(([message]: unknown[]) => String(message));
                expect(messages.filter((m: string) => m.includes("No unused container"))).toEqual([]);
            } finally {
                list.unmount();
            }
        });
    }
});
