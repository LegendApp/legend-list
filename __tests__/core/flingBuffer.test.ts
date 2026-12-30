import { afterEach, beforeEach, describe, expect, it, spyOn } from "bun:test";
import "../setup";

import { calculateItemsInView } from "@/core/calculateItemsInView";
import { scrollTo } from "@/core/scrollTo";
import { updateScroll } from "@/core/updateScroll";
import { Viewport } from "@/core/Viewport";
import { Platform } from "@/platform/Platform";
import { createMockContext } from "../__mocks__/createMockContext";

describe("regular iOS fling buffer", () => {
    const os = Platform.OS;
    let ctx: ReturnType<typeof createMockContext>;
    let now: number;
    let clock: { mockRestore(): void };
    beforeEach(() => {
        Platform.OS = "ios";
        now = 1000;
        clock = spyOn(Date, "now").mockImplementation(() => now);
        ctx = createMockContext(
            { readyToRender: true, totalSize: 50000 },
            {
                didFinishInitialScroll: true,
                didFullDrawDistancePrewarm: true,
                isMomentumScrolling: true,
                props: { drawDistance: 250 },
                scroll: 10000,
                scrollLength: 800,
            },
        );
    });
    afterEach(() => {
        clock.mockRestore();
        Platform.OS = os;
        ctx.state.scheduledWork.dispose();
    });

    function move(delta: number) {
        now += 16;
        updateScroll(ctx, ctx.state.scroll + delta, false, { fromNativeScrollEvent: true });
    }

    function fling(direction = -1) {
        move(direction * 200);
        move(direction * 200);
    }

    function ahead(speed = 0, distance = 250, project = true) {
        const view = new Viewport(ctx, ctx.state.scroll, distance, speed, project);
        return ctx.state.scrollBufferDirection === 1 ? view.bottom - view.end : view.scroll - view.top;
    }

    it.each([-1, 1])("prepares in direction %i only after deceleration and expires between gestures", (direction) => {
        fling(direction);
        expect(ahead(direction * 12)).toBe(500);
        expect(ahead()).toBe(375);
        now += 160;
        expect(ahead(direction * 3)).toBe(750);
        expect(ahead(direction * 10)).toBe(500);
        ctx.state.isMomentumScrolling = false;
        now += 450;
        expect(ahead()).toBe(750);
        now += 500;
        expect(ahead()).toBe(375);
    });

    it("respects small, zero and already large buffers and the viewport cap", () => {
        fling();
        now += 200;
        expect(ahead(0, 0)).toBe(0);
        expect(ahead(0, 100)).toBe(300);
        expect(ahead(0, 500)).toBe(1000);
        expect(ahead(0, 1000)).toBe(1500);
    });

    it.each(["reverse", "jump", "imperative", "data"])("drops the old direction on %s", (reason) => {
        fling();
        now += 180;
        expect(ahead()).toBe(750);
        if (reason === "reverse") move(1);
        else if (reason === "jump") move(-3000);
        else if (reason === "imperative") scrollTo(ctx, { animated: true, offset: 5000 });
        else calculateItemsInView(ctx, { dataChanged: true });
        now += 180;
        expect(ahead()).toBe(375);
    });

    it("does not widen before normal initial prewarm or during unprojected layout", () => {
        ctx.state.didFullDrawDistancePrewarm = false;
        fling();
        now += 200;
        expect(ahead()).toBe(375);
        ctx.state.didFullDrawDistancePrewarm = true;
        expect(ahead()).toBe(375);
        fling();
        now += 200;
        expect(ahead(0, 250, false)).toBe(375);
    });

    it.each(["sync", "android", "initial"])("keeps the normal buffer for %s", (mode) => {
        if (mode === "sync") ctx.state.synchronousScrollActive = true;
        if (mode === "android") Platform.OS = "android";
        if (mode === "initial") ctx.state.didFinishInitialScroll = false;
        fling();
        now += 200;
        expect(ahead()).toBe(375);
    });
    it("does not arm from slow motion or unowned offsets", () => {
        move(-15);
        move(-15);
        now += 200;
        expect(ahead()).toBe(375);
        ctx.state.isMomentumScrolling = false;
        fling();
        now += 200;
        expect(ahead()).toBe(375);
    });
});
