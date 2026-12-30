import { type ScrollViewProps, View } from "react-native";

import { LegendList } from "@/experimental/react-native";
import { afterEach, expect, test } from "bun:test";
import { act } from "../helpers/testingLibrary";
import TestRenderer, { type ReactTestRenderer } from "../helpers/testRenderer";

let tree: ReactTestRenderer | undefined;

afterEach(() => {
    act(() => tree?.unmount());
    tree = undefined;
});

function hostBehavior(contentInsetAdjustmentBehavior?: ScrollViewProps["contentInsetAdjustmentBehavior"]) {
    let host!: ScrollViewProps;
    act(() => {
        tree = TestRenderer.create(
            <LegendList
                contentInsetAdjustmentBehavior={contentInsetAdjustmentBehavior}
                data={[1, 2]}
                getFixedItemSize={() => 100}
                keyExtractor={String}
                recycleItems
                renderItem={() => null}
                renderScrollComponent={(props) => {
                    host = props;
                    return <View />;
                }}
            />,
        );
    });
    return host.contentInsetAdjustmentBehavior;
}

test.each(["never", "automatic", "scrollableAxes", "always"] as const)(
    "passes iOS inset adjustment %s to the scroll view",
    (behavior) => {
        expect(hostBehavior(behavior)).toBe(behavior);
    },
);

test("leaves iOS inset adjustment off by default", () => {
    expect(hostBehavior()).toBe("never");
});
