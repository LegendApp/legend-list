// Run explicitly while these app regressions are open. Promote each passing case to AppScenarios.test.ts.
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
function review(refresh: boolean) {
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
    const render = () =>
        view.update({
            height: 844,
            inputs: {
                data,
                estimatedItemSize: 22,
                estimateFromRows: "visible",
                getFixedItemSize: (i) => sizes[i],
                getItemType: (i) => (sizes[i] === undefined ? "group" : "line"),
                keyExtractor: String,
                native: true,
                recycleItems: true,
            },
        });
    const settle = () => measure(view, () => 43);
    render();
    settle();
    const reached: number[] = [];
    for (const target of [{ end: true }, { index: 1470 }, { index: 0 }, { end: true }] as const) {
        view.update({ target });
        settle();
        if (refresh) {
            render();
            settle();
        }
        reached.push("end" in target ? view.end : view.start);
    }
    return reached;
}

for (const refresh of [false, true]) {
    test(`Review Files keeps the middle and both ends ${refresh ? "after refreshing inline callbacks" : "without a refresh"}`, () => {
        expect(review(refresh)).toEqual([2939, 1470, 0, 2939]);
    });
}

for (const padding of [0, 10]) {
    test(`Chat preserves the first message through eight prepends with ${padding}pt top padding`, () => {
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
            view.update({ target: { offset: 0 } });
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
