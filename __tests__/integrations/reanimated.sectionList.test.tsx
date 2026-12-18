import { beforeEach, describe, expect, it, mock } from "bun:test";
import "../setup";

import * as React from "react";

import { getStickyPushLimit } from "../../src/components/stickyPositionUtils";
import { POSITION_OUT_OF_VIEW } from "../../src/constants";
import { IsNewArchitecture } from "../../src/constants-platform";
import { useCombinedRef } from "../../src/hooks/useCombinedRef";
import { useLatestRef } from "../../src/hooks/useLatestRef";
import { useStableRenderComponent } from "../../src/hooks/useStableRenderComponent";
import { peek$, useArr$, useStateContext } from "../../src/state/state";
import { typedForwardRef, typedMemo } from "../../src/types.internal";
import { getComponent } from "../../src/utils/getComponent";
import { registerReanimatedModuleMock } from "../__mocks__/reanimated";
import TestRenderer, { act } from "../helpers/testRenderer";

let lastLegendListProps: any;

const LegendListMock = React.forwardRef(function LegendListStub(props: any, ref: React.Ref<any>) {
    lastLegendListProps = props;
    React.useImperativeHandle(
        ref,
        () => ({
            getState: () => ({ listen: () => () => {} }),
            scrollToIndex: () => {},
        }),
        [],
    );
    return null;
});

const registerLegendListModuleMock = () =>
    mock.module("@legendapp/list/react-native", () => ({
        internal: {
            getComponent,
            getStickyPushLimit,
            IsNewArchitecture,
            POSITION_OUT_OF_VIEW,
            peek$,
            typedForwardRef,
            typedMemo,
            useArr$,
            useCombinedRef,
            useLatestRef,
            useStableRenderComponent,
            useStateContext,
        },
        LegendList: LegendListMock,
    }));

beforeEach(() => {
    lastLegendListProps = undefined;
    registerLegendListModuleMock();
    registerReanimatedModuleMock({
        createAnimatedComponent: <T extends React.ComponentType<any>>(Component: T): T => Component,
        ScrollView: (props: any) => React.createElement("reanimated-scroll-view", props),
        useAnimatedRef: () => ({ current: null }),
        useAnimatedStyle: (updater: () => unknown) => updater(),
        useScrollViewOffset: () => {},
        useSharedValue: (initial: unknown) => ({ value: initial }),
        View: (props: any) => React.createElement("reanimated-view", props),
    });
});

describe("AnimatedLegendSectionList", () => {
    it("renders sections through AnimatedLegendList", async () => {
        const { AnimatedLegendSectionList } = await import("../../src/integrations/reanimated?section-list");
        const ref = React.createRef<any>();

        act(() => {
            TestRenderer.create(
                <AnimatedLegendSectionList
                    ref={ref}
                    renderItem={({ item }: { item: string }) => <item-row>{item}</item-row>}
                    renderSectionHeader={({ section }: any) => <item-row>{section.title}</item-row>}
                    sections={[
                        { data: ["a", "b"], key: "one", title: "One" },
                        { data: ["c"], key: "two", title: "Two" },
                    ]}
                    stickySectionHeadersEnabled
                />,
            );
        });

        // The flattened section data reaches the list, and the Reanimated scroll bridge is installed
        expect(lastLegendListProps.data.map((item: any) => item.key)).toEqual([
            "one:header",
            "one:item:0",
            "one:item:1",
            "two:header",
            "two:item:0",
        ]);
        expect(lastLegendListProps.stickyHeaderIndices).toEqual([0, 3]);
        expect(typeof lastLegendListProps.renderScrollComponent).toBe("function");

        const rendered = lastLegendListProps.data.map(
            (item: any) => lastLegendListProps.renderItem({ extraData: undefined, index: 0, item }).props.children,
        );
        expect(rendered).toEqual(["One", "a", "b", "Two", "c"]);

        // The imperative handle keeps scrollToLocation
        expect(typeof ref.current.scrollToLocation).toBe("function");
    });
});
