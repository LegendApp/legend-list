import { masonryGeometry } from "@/experimental/MasonryLayout";
import { type ListInputs, Viewport } from "@/experimental/Viewport";
import { expect, test } from "bun:test";

const sizeOf = (index: number, scale: number) => scale * (70 + ((index * 7919) % 211));

/** Measure every mounted row at once, as the host does for a commit. */
function measure(view: Viewport<number>, scale: number) {
    for (;;) {
        const rows = view.frame.rows.filter((row) => view.geometry.needsSize(row));
        if (!rows.length) return;
        view.update({ frame: view.frame, measurements: rows.map((row) => [row, sizeOf(row.index, scale)]) });
    }
}

function open(numColumns: number, ios: boolean, synchronous: boolean, scale: number) {
    const view = new Viewport<number>();
    const inputs: ListInputs<number> = {
        cross: 400,
        data: Array.from({ length: 200 }, (_, index) => index),
        drawDistance: 250,
        estimatedItemSize: 120,
        ios,
        keyExtractor: String,
        numColumns,
        recycleItems: true,
        synchronous,
        ...(numColumns > 1 && { layoutInternal: masonryGeometry }),
    };
    view.update({ height: 625, inputs });
    measure(view, scale);
    return view;
}

const hosts = [
    { ios: true, name: "ios", synchronous: false },
    { ios: true, name: "ios with an adapter", synchronous: true },
    { ios: false, name: "android", synchronous: false },
];
const lists = [1, 2, 3].flatMap((columns) =>
    hosts.filter((host) => columns === 1 || !host.synchronous).map((host) => ({ ...host, columns })),
);

// Estimates are too small, about right and too large.
for (const scale of [1.5, 1, 0.4]) {
    test.each(lists)(
        `$name keeps a far jump where it was asked to go, $columns columns at ${scale}x`,
        ({ columns, ios, synchronous }) => {
            const view = open(columns, ios, synchronous, scale);
            const jump = (target: { offset: number } | { index: number; viewPosition: number }) => {
                const origin = view.scroll;
                view.jump = { origin, sent: [], start: origin, step: 0 };
                if ("index" in target) view.landing = { expires: Infinity, target };
                view.update({ target });
                measure(view, scale);
                // Native confirms the jump, and the list fills the rest of its buffer.
                view.jump = view.landing = undefined;
                view.update({ refreshJump: true });
                measure(view, scale);
            };
            for (const offset of [3500, 1700]) {
                jump({ offset });
                expect(view.scroll).toBe(offset);
            }
            for (const index of [150, 60]) {
                jump({ index, viewPosition: 0 });
                expect(view.geometry.offset(index) - view.scroll).toBeCloseTo(0, 6);
            }
            if (columns > 1) return;
            // A row above that grows later moves the offset and keeps the target in place.
            const above = view.frame.rows.find((row) => row.index < 60)!;
            view.update({ frame: view.frame, measurements: [[above, view.geometry.size(above.index) + 40]] });
            expect(view.geometry.offset(60) - view.scroll).toBeCloseTo(0, 6);
        },
    );
}
