import { Viewport } from "@/experimental/Viewport";
import { expect, test } from "bun:test";
import { sourceFor } from "../helpers/sourceFor";

test("the macOS scrollbar keeps absolute paragraph positions after a measurement and an edit", () => {
    const rows = Array.from({ length: 2400 }, (_, i) => i);
    const dataSource = sourceFor(rows);
    const view = new Viewport<number>();
    const height = 600;
    const options = {
        dataSource,
        drawDistance: 250,
        estimatedItemSize: 100,
        estimateFromRows: "visible" as const,
        maintainVisibleContentPosition: true,
        synchronous: "macos" as const,
    };
    view.update({ height, inputs: options });
    view.drawLimit = Infinity;
    view.update({ frame: view.frame, measurements: view.frame.rows.map((row) => [row, 100]) });
    view.update({ observed: 120000 });
    const initial = view.start;
    const first = view.frame.rows.find((row) => row.index < initial)!;
    // The newly measured paragraph is before the viewport. AppKit uses the
    // absolute scrollbar range to choose the next block and place the caret.
    const frame = view.update({
        frame: view.frame,
        measurements: view.frame.rows.map((row) => [row, row === first ? 175 : 100]),
    });
    expect(frame.total).toBe(240075);
    expect(view.geometry.offset(initial)).toBe(120075);
    expect(view.scroll).toBe(120075);
    const anchor = frame.rows.find((row) => row.index === initial)!;
    expect(anchor.top - view.scroll).toBe(0);
    const edit = view.update({ frame, measurements: [[anchor, 160]] });
    expect(edit.total).toBe(240135);
    expect(view.scroll).toBe(120075);
    view.update({ observed: 180135 });
    expect(view.start).toBe(1800);
});
