import { expect, mock, test } from "bun:test";
import "../setup";
import React from "react";

import { act, render } from "../helpers/testingLibrary";

// Load the package separately from this consumer so the build cannot rename both sides of the API.
for (const entry of ["react-native.mjs", "react-native.js"]) {
    test(`${entry} preserves public props, row data and ref state`, async () => {
        const { LegendList } = await import(`../../dist/${entry}`);
        const ref = React.createRef<any>();
        const visible = mock((_info: any) => {});
        const data = Array.from({ length: 20 }, (_, i) => ({ id: String(i), scheduledWork: i }));
        let surface: any;
        const screen = render(
            <LegendList
                data={data}
                estimatedListSize={{ height: 150, width: 300 }}
                getFixedItemSize={() => 50}
                keyExtractor={(item: (typeof data)[number]) => item.id}
                recycleItems={false}
                ref={ref}
                renderItem={() => null}
                renderScrollComponent={(props: any) => {
                    surface = props;
                    return <>{props.children}</>;
                }}
                viewabilityConfigCallbackPairs={[
                    { onViewableItemsChanged: visible, viewabilityConfig: { id: "rows" } },
                ]}
            />,
        );
        try {
            await act(async () =>
                surface.onLayout({ nativeEvent: { layout: { height: 150, width: 300, x: 0, y: 0 } } }),
            );
            expect(visible).toHaveBeenCalled();
            expect(
                visible.mock.calls.flatMap(([info]) =>
                    info.viewableItems.map((token: any) => token.item.scheduledWork),
                ),
            ).toContain(1);
            const state = ref.current.getState();
            expect(state.positionAtIndex(6)).toBe(300);
            expect(state.positionByKey("1")).toBe(50);
            expect(state.scrollLength).toBe(150);
        } finally {
            screen.unmount();
        }
    });
}
