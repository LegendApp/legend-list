import * as React from "react";

import { expect, it, mock } from "bun:test";
import "../setup";

import { Platform } from "../../src/platform/Platform";
import { useStateContext } from "../../src/state/state";
import TestRenderer, { act, type ReactTestRenderer } from "../helpers/testRenderer";
import { installFakeClock } from "../helpers/webScrollHarness";

it("keeps web row sizes while the list is under display: none", async () => {
    Platform.OS = "web";
    const clock = installFakeClock();
    const originalHTMLElement = globalThis.HTMLElement;
    globalThis.HTMLElement = class {} as typeof HTMLElement;
    const [containers, positionView, onLayoutSync, scrollAdjust, measurement] = await Promise.all([
        import("../../src/components/Containers?hidden-rows-web"),
        import("../../src/components/PositionView?hidden-rows-web"),
        import("../../src/hooks/useOnLayoutSync?hidden-rows-web"),
        import("../../src/components/ScrollAdjust?hidden-rows-web"),
        import("../../src/core/measureContainersInLayoutEffect?hidden-rows-web"),
    ]);
    mock.module("@/components/Containers", () => ({ Containers: containers.Containers }));
    mock.module("@/components/PositionView", () => ({
        PositionView: positionView.PositionView,
        PositionViewSticky: positionView.PositionViewSticky,
    }));
    mock.module("@/hooks/useOnLayoutSync", () => ({
        useContainerOnLayout: onLayoutSync.useOnLayoutSync,
        useOnLayoutSync: onLayoutSync.useOnLayoutSync,
    }));
    mock.module("@/components/ScrollAdjust", () => ({ ScrollAdjust: scrollAdjust.ScrollAdjust }));
    mock.module("@/core/measureContainersInLayoutEffect", () => ({
        measureContainersInLayoutEffect: measurement.measureContainersInLayoutEffect,
    }));
    let resizeViewport: ((entry: unknown) => void) | undefined;
    mock.module("@/hooks/createResizeObserver", () => ({
        createResizeObserver: (element: unknown, callback: (entry: unknown) => void) => {
            if (element === viewport) resizeViewport = callback;
        },
    }));
    const { LegendList } = await import("../../src/components/LegendList?hidden-rows-web");

    // Under display: none an element has no layout box: no client rects and a 0×0 rect.
    let hidden = false;
    const row = (width: number, height: number) => ({
        getBoundingClientRect: () => (hidden ? { height: 0, width: 0 } : { height, width }),
        getClientRects: () => (hidden ? [] : [{}]),
        getRootNode: () => ({ activeElement: null }),
        get offsetHeight() {
            return hidden ? 0 : height;
        },
        get offsetWidth() {
            return hidden ? 0 : width;
        },
    });
    const viewport = row(300, 600);
    let ctx!: ReturnType<typeof useStateContext>;
    function Surface({ children, ref }: any) {
        ctx = useStateContext();
        React.useImperativeHandle(ref, () => ({
            getCurrentScrollOffset: () => 0,
            getScrollableNode: () => viewport,
            measure: () => {},
            scrollTo: () => {},
        }));
        return <>{children}</>;
    }
    const data = Array.from({ length: 1000 }, (_, index) => ({ id: `row-${index}` }));
    const list = (extraData: number) => (
        <LegendList
            data={data}
            estimatedItemSize={120}
            estimatedListSize={{ height: 600, width: 300 }}
            extraData={extraData}
            keyExtractor={(item: { id: string }) => item.id}
            recycleItems
            renderItem={() => null}
            renderScrollComponent={(scrollProps: any) => <Surface {...scrollProps} />}
        />
    );
    let renderer: ReactTestRenderer | undefined;
    try {
        act(() => {
            renderer = TestRenderer.create(list(0), {
                createNodeMock: (element) => (element.type === "div" ? row(300, 40) : null),
            });
        });
        act(() =>
            resizeViewport!({
                borderBoxSize: [{ blockSize: 600, inlineSize: 300 }],
                contentRect: { left: 0, top: 0 },
                target: viewport,
            }),
        );
        const visibleRows = ctx.state.containerItemKeys.size;
        const totalSize = ctx.state.totalSize;
        expect(visibleRows).toBeGreaterThan(0);
        expect(ctx.state.sizesKnown.get("row-0")).toBe(40);

        hidden = true;
        act(() => renderer!.update(list(1)));

        expect(ctx.state.containerItemKeys.size).toBe(visibleRows);
        expect(ctx.state.totalSize).toBe(totalSize);
        expect(ctx.state.sizesKnown.get("row-0")).toBe(40);
    } finally {
        act(() => renderer?.unmount());
        clock.restore();
        globalThis.HTMLElement = originalHTMLElement;
    }
});
