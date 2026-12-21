import * as React from "react";
import { Platform, Text } from "react-native";

import * as platformScroll from "@/core/doScrollTo";
import * as nativeScroll from "@/core/doScrollTo.native";
import type { LegendListRef } from "@/types.base";
import { beforeAll, describe, expect, spyOn, test } from "bun:test";
import { createRecordingScrollHost, listImplementations, type SharedLegendList } from "../helpers/sharedListHarness";
import { sourceFor } from "../helpers/sourceFor";
import { act } from "../helpers/testingLibrary";
import TestRenderer, { type ReactTestRenderer } from "../helpers/testRenderer";
import { installFakeClock } from "../helpers/webScrollHarness";

// Kitchen Sink's Markdown parser edits block 200, then splits 201 into three blocks.
// Use known sizes so both routes end with the same eight visible rows, even without native text layout.
function replay(LegendList: SharedLegendList, stepped: boolean) {
    const clock = installFakeClock();
    const os = Platform.OS;
    Object.assign(Platform, { OS: "macos" });
    // Bun resolves the original list's scroll driver to the web implementation.
    const prepare = spyOn(platformScroll, "prepareScroll").mockImplementation(nativeScroll.prepareScroll);
    const driver = spyOn(platformScroll, "doScrollTo").mockImplementation(nativeScroll.doScrollTo);
    const start = spyOn(platformScroll, "getScrollStart").mockImplementation(nativeScroll.getScrollStart);
    const ref = React.createRef<LegendListRef>();
    const sourceRows = Array.from({ length: 275 }, (_, i) => i);
    const source = sourceFor(sourceRows);
    const { renderScrollComponent, writes } = createRecordingScrollHost();
    const calls: number[] = [];
    const layout = { height: 437, width: 880 };
    let tree!: ReactTestRenderer;
    const host = () => tree.root.findByType("RecordingScrollHost" as never).props;
    const mounted = () => tree.root.findAllByType(Text as never).map((node) => Number(node.props.children));
    let inFlight: number[] = [];
    const jump = (offset?: number) => {
        writes.length = 0;
        act(() => {
            if (offset === undefined) void ref.current!.scrollToIndex({ animated: false, index: 199 });
            else void ref.current!.scrollToOffset({ animated: false, offset });
        });
        act(() => clock.advance(16));
        const y = writes.at(-1)?.y;
        if (y === undefined) throw new Error("Missing native scroll command");
        if (offset === undefined) inFlight = mounted();
        act(() =>
            host().onScroll({
                nativeEvent: {
                    contentInset: { bottom: 0, left: 0, right: 0, top: 0 },
                    contentOffset: { x: 0, y },
                    contentSize: { height: 199 * 60 + 76 * 55, width: layout.width },
                    layoutMeasurement: layout,
                },
            }),
        );
        act(() => clock.advance(16));
    };
    try {
        act(() => {
            tree = TestRenderer.create(
                <LegendList
                    dataSource={source}
                    estimatedItemSize={60}
                    getFixedItemSize={(_, index) => (index >= 199 ? 55 : 60)}
                    recycleItems
                    ref={ref}
                    renderItem={({ item, index }) => {
                        calls.push(index);
                        return <Text>{item}</Text>;
                    }}
                    renderScrollComponent={renderScrollComponent}
                />,
            );
        });
        act(() => host().onLayout({ nativeEvent: { layout } }));
        act(() => clock.advance(500));
        if (stepped) {
            for (let y = 600; y <= 12000; y += 600) jump(y);
            act(() => clock.advance(500));
        }
        jump();
        act(() => clock.advance(500));
        const state = ref.current!.getState();
        const before = mounted();
        calls.length = 0;
        act(() => {
            source.update(200);
        });
        const edit = calls.splice(0);
        act(() =>
            source.batch(() => {
                source.update(201);
                sourceRows.splice(202, 0, 275, 276);
                source.insert(202, 2);
            }),
        );
        return {
            after: mounted(),
            before,
            calls,
            edit,
            end: state.end,
            endBuffered: state.endBuffered,
            inFlight,
            scroll: ref.current!.getState().scroll,
            start: state.start,
            startBuffered: state.startBuffered,
        };
    } finally {
        act(() => tree?.unmount());
        start.mockRestore();
        driver.mockRestore();
        prepare.mockRestore();
        clock.restore();
        Object.assign(Platform, { OS: os });
    }
}

describe.each(listImplementations)("$name Markdown split", ({ LegendList }) => {
    describe.each([false, true])("forward offset steps: %p", (stepped) => {
        let result: ReturnType<typeof replay>;
        beforeAll(() => {
            result = replay(LegendList, stepped);
        });

        test("keeps the same visible rows before the split and shows both new blocks after it", () => {
            expect(result).toMatchObject({ edit: [200], end: 206, scroll: 199 * 60, start: 199 });
            expect(result.before).toEqual(expect.arrayContaining([199, 200, 201, 202, 203, 204, 205, 206]));
            expect(result.after).toEqual(expect.arrayContaining([199, 200, 201, 275, 276, 202, 203, 204]));
            expect(new Set(result.after).size).toBe(result.after.length);
            expect(result.calls).toEqual(expect.arrayContaining([201, 202, 203, 204, 205, 206]));
            expect(new Set(result.calls).size).toBe(result.calls.length);
            expect(result.calls.every((index) => index >= 201)).toBe(true);
        });

        test("covers the source and destination until native acknowledges the jump", () => {
            const source = stepped ? [200, 201, 202, 203, 204, 205, 206, 207, 208] : [0, 1, 2, 3, 4, 5, 6, 7];
            expect(result.inFlight).toEqual(expect.arrayContaining(source));
            expect(result.inFlight).toEqual(expect.arrayContaining([199, 200, 201, 202, 203, 204, 205, 206]));
        });

        test("bounds the draw window and the mounted pool across jumps", () => {
            // The source and destination overlap on the stepped route.
            const budget = stepped ? 21 : 26;
            expect(result.endBuffered - result.startBuffered + 1).toBeLessThanOrEqual(18);
            expect(result.before.length).toBeLessThanOrEqual(budget);
            expect(result.after.length).toBeLessThanOrEqual(budget);
        });

        test("limits renderItem calls when a split inserts two blocks", () => {
            expect(result.calls.length).toBeLessThanOrEqual(stepped ? 10 : 11);
        });
    });
});
