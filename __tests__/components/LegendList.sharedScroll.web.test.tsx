import { expect, it } from "bun:test";
import "../setup";

import { mountList } from "./LegendList.showImmediately.cases";

// Lists sharing a scroll element have a negative offset while other content precedes them.
// Run past first paint, because the draw distance widens after it.
const mountShared = () =>
    mountList("web", {
        drawDistance: 100,
        renderScrollComponent: undefined,
        scrollElement: {} as HTMLElement,
        showImmediately: false,
    });

const runPastFirstPaint = (list: Awaited<ReturnType<typeof mountList>>) => {
    for (let frame = 0; frame < 60; frame++) list.tick();
    expect(list.state().props.hasExternalScroll).toBe(true);
    expect(list.state().didFullDrawDistancePrewarm).toBe(true);
};

it("buffers only past the visible part of a list that starts below other content", async () => {
    const list = await mountShared();
    try {
        list.mount();
        list.emitScroll(-100);
        list.layout(200);
        runPastFirstPaint(list);
        // 100px visible plus the 150px forward buffer, in 50px rows.
        expect(list.rows()).toHaveLength(6);
    } finally {
        list.unmount();
    }
});

it("still buffers further ahead for a list at the top of its scroll element", async () => {
    const list = await mountShared();
    try {
        list.mount();
        list.layout(200);
        runPastFirstPaint(list);
        // Prewarm reaches the viewport, both buffers and one estimated item (500px), not just 350px.
        expect(list.rows()).toHaveLength(11);
    } finally {
        list.unmount();
    }
});

it("mounts no more rows when preceding content pushes the list below the viewport", async () => {
    const list = await mountShared();
    try {
        list.mount();
        list.layout(200);
        const firstPaint = list.rows();
        list.emitScroll(-1000);
        runPastFirstPaint(list);
        expect(list.rows()).toEqual(firstPaint);
    } finally {
        list.unmount();
    }
});
