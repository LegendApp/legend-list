import * as React from "react";
import { Text } from "react-native";

import { LegendList as IndependentLegendList } from "@/experimental/react-native";
import { LegendList as OriginalLegendList } from "@/react-native";
import { act } from "./testingLibrary";
import TestRenderer, { type ReactTestInstance, type ReactTestRenderer } from "./testRenderer";

// Both lists accept the same public props, so shared cases are written against the original's type.
export type SharedLegendList = typeof OriginalLegendList;

export const listImplementations: Array<{ name: "original" | "independent"; LegendList: SharedLegendList }> = [
    { LegendList: OriginalLegendList, name: "original" },
    { LegendList: IndependentLegendList as unknown as SharedLegendList, name: "independent" },
];

// The mocked native ScrollView drops refs, so imperative scroll cases render through this recording host.
export function createRecordingScrollHost() {
    const writes: Array<{ x?: number; y?: number; animated?: boolean }> = [];
    const Host = React.forwardRef((props: React.PropsWithChildren<object>, forwarded) => {
        React.useImperativeHandle(forwarded, () => ({
            getScrollableNode: () => ({}),
            measure: () => {},
            scrollTo: (options: { x?: number; y?: number; animated?: boolean }) => writes.push(options),
            scrollToEnd: () => {},
        }));
        return React.createElement("RecordingScrollHost", props, props.children);
    });
    return { renderScrollComponent: (props: object) => <Host {...props} />, writes };
}

export type MountedList = Awaited<ReturnType<typeof mountList>>;

// Mounts a list on the mocked native host, lays out the scroll view and returns public-behavior probes.
export async function mountList(
    element: React.ReactElement,
    { height = 400, width = 320, rowHeight = 50 }: { height?: number; width?: number; rowHeight?: number } = {},
) {
    let renderer!: ReactTestRenderer;
    // react-test-renderer prints a deprecation notice on every create; keep passing runs quiet.
    const consoleError = console.error;
    console.error = (...args: unknown[]) => {
        if (typeof args[0] === "string" && args[0].startsWith("react-test-renderer is deprecated")) return;
        consoleError(...args);
    };
    try {
        await act(async () => {
            renderer = TestRenderer.create(element, {
                createNodeMock: () => ({
                    measure: (callback: (...values: number[]) => void) => callback(0, 0, width, rowHeight),
                }),
            });
        });
    } finally {
        console.error = consoleError;
    }
    const host = (): ReactTestInstance => {
        const hosts = renderer.root.findAll(
            (node) =>
                typeof node.type === "string" &&
                typeof node.props.onScroll === "function" &&
                typeof node.props.onLayout === "function",
        );
        if (!hosts.length) throw new Error("No scroll host with onScroll and onLayout was rendered");
        return hosts[hosts.length - 1];
    };
    const flush = (frames = 4) =>
        act(async () => {
            for (let i = 0; i < frames; i++) await new Promise((resolve) => setTimeout(resolve, 0));
        });
    const layout = async (nextHeight = height, nextWidth = width) => {
        await act(async () =>
            host().props.onLayout({ nativeEvent: { layout: { height: nextHeight, width: nextWidth, x: 0, y: 0 } } }),
        );
        await flush();
    };
    const scroll = async (offset: number, horizontal = false) => {
        await act(async () =>
            host().props.onScroll({
                nativeEvent: {
                    contentInset: { bottom: 0, left: 0, right: 0, top: 0 },
                    contentOffset: horizontal ? { x: offset, y: 0 } : { x: 0, y: offset },
                    contentSize: { height: 100_000, width: 100_000 },
                    layoutMeasurement: { height, width },
                },
            }),
        );
        await flush();
    };
    const texts = () =>
        renderer.root
            .findAllByType(Text as never)
            .map((node) => node.props.children)
            .filter((value) => value !== undefined && value !== null)
            .map(String);
    return {
        flush,
        host,
        layout,
        renderer,
        scroll,
        texts,
        unmount: () => act(async () => renderer.unmount()),
        update: (next: Parameters<ReactTestRenderer["update"]>[0]) => act(async () => renderer.update(next)),
    };
}
