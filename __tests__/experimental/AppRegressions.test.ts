import { Controls } from "@/experimental/Controls";
import { Viewport } from "@/experimental/Viewport";
import { expect, test } from "bun:test";

function measure(view: Viewport<number>, height: (item: number) => number) {
    for (let pass = 0; pass < 10; pass++) {
        const frame = view.frame;
        const unknown = frame.rows.filter((row) => !row.fixed && view.geometry.known(row.index) === undefined);
        if (!unknown.length) return;
        view.update({ frame, measurements: unknown.map((row) => [row, height(row.item!)]) });
    }
    throw new Error("Rows did not settle in ten measurement passes");
}

// Match the file order, hunk counts, context and inserted/deleted lines in the Review Files fixture.
function review(change: string) {
    const sizes: (number | undefined)[] = [];
    for (const dir of [0, 2, 3, 1]) {
        for (let file = dir; file < 48; file += 4) {
            sizes.push(undefined, 40);
            const changed = 2 + ((file * 7) % 11);
            for (let hunk = 0; hunk < 1 + (file % 5); hunk++) {
                sizes.push(54, ...Array(5 + 2 * changed).fill(22));
            }
        }
    }
    expect(sizes.length).toBe(2940);
    const data = sizes.map((_, i) => i);
    const view = new Viewport<number>();
    const inputs = {
        cross: 600,
        data,
        estimatedItemSize: 22,
        estimateFromRows: "visible" as const,
        getFixedItemSize: (i: number) => sizes[i],
        getItemType: (i: number) => (sizes[i] === undefined ? "group" : "line"),
        ios: change === "ios",
        keyExtractor: String,
        native: true,
        recycleItems: true,
    };
    const render = () => view.update({ height: inputs.ios ? 584 : 844, inputs: { ...inputs } });
    if (inputs.ios) view.drawLimit = Infinity;
    const settle = () => measure(view, () => 43);
    render();
    settle();
    if (inputs.ios) {
        view.jump = { origin: 0, sent: [] };
        view.update({ target: { end: true } });
        settle();
        const acknowledged = view.frame.total;
        view.jump = undefined;
        render();
        settle();
        expect(view.frame.total).toBe(acknowledged);
    }
    const reached: number[] = [];
    for (const target of [{ end: true }, { index: 1470 }, { index: 0 }, { end: true }] as const) {
        view.update({ target });
        settle();
        if (change !== "none") {
            if (change === "size" || change === "both") inputs.getFixedItemSize = (i) => sizes[i];
            if (change === "type" || change === "both")
                inputs.getItemType = (i) => (sizes[i] === undefined ? "group" : "line");
            if (change === "copy") inputs.data = [...data];
            render();
            settle();
        }
        reached.push("end" in target ? view.end : view.start);
    }
    return reached;
}

for (const change of ["none", "same", "size", "type", "both", "copy", "ios"]) {
    test(`Review Files keeps the middle and both ends (refresh: ${change})`, () => {
        expect(review(change)).toEqual([2939, 1470, 0, 2939]);
    });
}

for (const [padding, scroll] of [
    [0, 0],
    [10, 0],
    [10, 9],
    [10, 10],
]) {
    test(`Chat preserves the first message through eight prepends with ${padding}pt top padding at offset ${scroll}`, () => {
        const view = new Viewport<number>();
        const messages = Array.from({ length: 315 }, (_, i) => i);
        const render = (length: number) =>
            view.update({
                height: 584,
                inputs: {
                    data: messages.slice(-length),
                    estimateFromRows: true,
                    initialScrollAtEnd: true,
                    insetEnd: 8,
                    insetStart: padding,
                    keyExtractor: String,
                    maintainScrollAtEnd: true,
                    maintainVisibleContentPosition: true,
                    native: true,
                    recycleItems: true,
                },
            });
        const settle = () => measure(view, (i) => [93, 93, 93, 69, 183, 148, 129, 93, 93, 262][i % 10]);
        render(35);
        settle();
        const shifts: number[] = [];
        for (let length = 70; length <= messages.length; length += 35) {
            view.update({ target: { offset: scroll } });
            settle();
            const first = view.frame.rows.find((r) => r.index === 0)!;
            const screenY = () => view.frame.rows.find((r) => r.key === first.key)!.top + view.leading - view.scroll;
            const y = screenY();
            render(length);
            expect(Math.abs(screenY() - y)).toBeLessThanOrEqual(2);
            settle();
            shifts.push(screenY() - y);
        }
        expect(shifts.filter((shift) => Math.abs(shift) > 2)).toEqual([]);
    });
}

// The destination enters the window at its estimate. Only after commit does one row grow by 60.
for (const [native, position, prior] of [
    [false, 0, false],
    [false, 0.5, false],
    [false, 0.5, true],
    [false, 1, false],
    [false, "end", false],
    [true, "end", false],
] as const) {
    test(`${native ? "native" : "web"} first and repeat jumps align at ${position} after measuring the ${prior ? "preceding" : "target"} row`, async () => {
        const view = new Viewport<number>();
        const controls = new Controls(view, () => controls.commit());
        const data = Array.from({ length: 400 }, (_, i) => i);
        const inputs = {
            data,
            estimatedItemSize: 50,
            keyExtractor: String,
            native,
            recycleItems: true,
            renderItem: () => null,
        };
        controls.props = inputs;
        view.update({ height: 300, inputs });
        controls.commit();
        const index = position === "end" ? data.length - 1 : 200;
        const size = (i: number) => (i === index - Number(prior) ? 110 : 50);
        measure(view, size);
        controls.commit();
        const errors = [];
        for (let attempt = 0; attempt < 2; attempt++) {
            const done =
                position === "end"
                    ? controls.ref.scrollToEnd({ animated: false })
                    : controls.ref.scrollToIndex({ animated: false, index, viewPosition: position });
            measure(view, size);
            controls.commit();
            await done;
            const row = view.frame.rows.find((r) => r.index === index)!;
            const expected = (view.height - size(index)) * (position === "end" ? 1 : position);
            errors.push(row.top + view.leading - view.scroll - expected);
        }
        expect(errors).toEqual([0, 0]);
    });
}

// A new array after a settings window resize should not change the selected page.
// Clone identical values to isolate geometry invalidation from an actual page height change.
for (const resize of [false, true]) {
    test(`Settings keeps page 15 under the title on an equivalent data refresh (resize: ${resize})`, () => {
        const view = new Viewport<number>();
        const data = Array.from({ length: 30 }, (_, i) => i);
        const inputs = {
            anchoredEndSpace: { anchorIndex: 29, anchorOffset: 52 },
            data,
            estimatedItemSize: 100,
            estimateFromRows: true,
            insetEnd: 20,
            insetStart: 52,
            keyExtractor: String,
            native: true,
        };
        const settle = () => measure(view, (i) => 32 + 48 * (3 + ((7 * i) % 11)));
        function layout(cross: number, height: number, top?: number) {
            view.update({ height, inputs: { ...inputs, alwaysRender: top ? { top } : undefined, cross } });
            settle();
        }
        layout(700, 568, data.length);
        layout(700, 568);
        view.update({ target: { offset: view.positionAtIndex(15) + 10 } });
        settle();
        if (resize) {
            layout(460, 448);
            layout(700, 688);
        }
        const y = () => view.positionAtIndex(15) + view.leading - view.scroll;
        expect(y()).toBe(42);
        inputs.data = [...data];
        layout(700, resize ? 688 : 568);
        expect(Math.abs(y() - 42)).toBeLessThanOrEqual(2);
    });
}

test("editor wrapping a focused paragraph leaves text above the caret stationary", () => {
    const view = new Viewport<number>();
    view.update({
        height: 840,
        inputs: {
            data: Array.from({ length: 2401 }, (_, i) => i),
            drawDistance: 250,
            estimatedItemSize: 100,
            keyExtractor: String,
            maintainVisibleContentPosition: true,
            native: true,
            recycleItems: true,
            synchronous: "macos",
        },
    });
    view.update({ target: { index: 1800 } });
    measure(view, (i) => (i % 2 ? 125 : 75));
    const y = (index: number) => view.frame.rows.find((row) => row.index === index)!.top - view.scroll;
    const before = [y(1800), y(1804), y(1805)];
    expect(before[1]).toBeGreaterThan(0);
    expect(before[2]).toBeLessThan(840);
    // Focus adds one point. Typing wraps a line and then deleting it shrinks the paragraph.
    for (const growth of [1, 26, 1, 0]) {
        const frame = view.frame;
        const row = frame.rows.find((r) => r.index === 1804)!;
        view.update({ frame, measurements: [[row, 75 + growth]] });
        expect(y(1800)).toBe(before[0]);
        expect(y(1804)).toBe(before[1]);
        expect(y(1805)).toBe(before[2] + growth);
    }
});

// A window resize can be followed by a new transcript array before native
// layout reports the new heights. Provisional sizes must survive both commits.
for (const replace of [false, true]) {
    test(`paged transcript keeps the middle message through three window sizes (replace: ${replace})`, () => {
        const view = new Viewport<number>();
        const messages = Array.from({ length: 315 }, (_, i) => 405 + i);
        let data = messages.slice(-35);
        const layout = (height: number, cross: number) =>
            view.update({
                height,
                inputs: {
                    cross,
                    data,
                    estimateFromRows: true,
                    initialScrollAtEnd: true,
                    insetEnd: 8,
                    insetStart: 10,
                    keyExtractor: String,
                    maintainScrollAtEnd: true,
                    maintainVisibleContentPosition: true,
                    native: true,
                    recycleItems: true,
                },
            });
        const settle = (extra = 0) =>
            measure(view, (id) => [93, 93, 93, 69, 183, 148, 129, 93, 93, 262][id % 10] + extra);
        layout(584, 900);
        settle();
        for (let n = 70; n <= messages.length; n += 35) {
            view.update({ target: { offset: 0 } });
            settle();
            data = messages.slice(-n);
            layout(584, 900);
            settle();
        }
        view.update({ target: { end: true } });
        settle();
        view.update({ target: { index: 157 } });
        settle();
        const y = () => view.geometry.offset(157) + view.leading - view.scroll;
        expect(Math.abs(y())).toBeLessThanOrEqual(1);
        for (const [height, width] of [
            [364, 600],
            [704, 600],
            [504, 900],
        ]) {
            const observed = view.scroll;
            layout(height, width);
            if (replace) {
                data = data.slice();
                layout(height, width);
            }
            view.update({ observed });
            settle(width === 600 ? 20 : 0);
            expect(view.frame.rows.find((r) => r.key === "562")?.item).toBe(562);
            expect(Math.abs(y())).toBeLessThanOrEqual(2);
            expect(view.start).toBe(157);
        }
    });
}
