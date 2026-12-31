import { getFlexEndSpace, getViewportStartOffset } from "@/core/getStartOffsetAdjustment";
import type { StateContext } from "@/state/state";
import { createImperativeHandle } from "@/utils/createImperativeHandle";
import { describe, expect, it } from "bun:test";
import { createMockContext } from "../__mocks__/createMockContext";

function createContext(overrides: {
    alignItemsAtEnd?: boolean;
    alignItemsAtEndPadding?: number;
    alignItemsAtEndPaddingEnabled?: boolean;
    anchoredEndSpace?: boolean;
    anchoredEndSpaceOwner?: "list" | "external";
    anchoredEndSpaceSize?: number;
    contentContainerMinSize?: number;
    dataLength?: number;
    headerSize?: number;
    horizontal?: boolean;
    scrollAxisGap?: number;
    stylePaddingTop?: number;
    totalSize?: number;
}) {
    const values = new Map<string | symbol, number>([
        ["alignItemsAtEndPadding", overrides.alignItemsAtEndPadding ?? 0],
        ["stylePaddingTop", overrides.stylePaddingTop ?? 0],
        ["anchoredEndSpaceSize", overrides.anchoredEndSpaceSize ?? 0],
        ["footerSize", 0],
        ["headerSize", overrides.headerSize ?? 0],
        ["totalSize", overrides.totalSize ?? 0],
    ]);
    const length = overrides.dataLength ?? 2;
    return {
        scrollAxisGap: overrides.scrollAxisGap ?? 0,
        state: {
            contentInsetOverride: undefined,
            props: {
                alignItemsAtEnd: overrides.alignItemsAtEnd ?? false,
                alignItemsAtEndPaddingEnabled: overrides.alignItemsAtEndPaddingEnabled ?? false,
                anchoredEndSpace: overrides.anchoredEndSpace ?? false,
                anchoredEndSpaceOwner: overrides.anchoredEndSpaceOwner,
                contentContainerMinSize: overrides.contentContainerMinSize,
                contentInset: undefined,
                data: new Array(length),
                horizontal: overrides.horizontal ?? false,
                stylePaddingLeft: 0,
                stylePaddingRight: 0,
            },
            totalSize: overrides.totalSize ?? 0,
        },
        values,
    } as unknown as StateContext;
}

describe("getFlexEndSpace / getViewportStartOffset", () => {
    it("counts the flex-end gap above rows when alignItemsAtEnd uses numeric minHeight", () => {
        const ctx = createContext({
            alignItemsAtEnd: true,
            alignItemsAtEndPaddingEnabled: false,
            contentContainerMinSize: 600,
            dataLength: 2,
            totalSize: 120,
        });

        expect(getFlexEndSpace(ctx)).toBe(480);
        expect(getViewportStartOffset(ctx)).toBe(480);
    });

    it("includes top padding and headerSize alongside flex-end space", () => {
        const ctx = createContext({
            alignItemsAtEnd: true,
            alignItemsAtEndPaddingEnabled: false,
            contentContainerMinSize: 600,
            dataLength: 2,
            headerSize: 40,
            stylePaddingTop: 20,
            totalSize: 120,
        });

        expect(getFlexEndSpace(ctx)).toBe(420);
        expect(getViewportStartOffset(ctx)).toBe(480);
    });

    it("returns 0 flex-end space when alignItemsAtEndPaddingEnabled is true", () => {
        const ctx = createContext({
            alignItemsAtEnd: true,
            alignItemsAtEndPadding: 480,
            alignItemsAtEndPaddingEnabled: true,
            contentContainerMinSize: 600,
            dataLength: 2,
            totalSize: 120,
        });

        expect(getFlexEndSpace(ctx)).toBe(0);
        expect(getViewportStartOffset(ctx)).toBe(480);
    });

    it("returns 0 flex-end space for empty lists or horizontal lists", () => {
        expect(
            getFlexEndSpace(
                createContext({
                    alignItemsAtEnd: true,
                    alignItemsAtEndPaddingEnabled: false,
                    contentContainerMinSize: 600,
                    dataLength: 0,
                    totalSize: 0,
                }),
            ),
        ).toBe(0);

        expect(
            getFlexEndSpace(
                createContext({
                    alignItemsAtEnd: true,
                    alignItemsAtEndPaddingEnabled: false,
                    contentContainerMinSize: 600,
                    dataLength: 2,
                    horizontal: true,
                    totalSize: 120,
                }),
            ),
        ).toBe(0);
    });
});

it("reports an anchor relative to the end-aligned rows inside a minimum height", () => {
    const ctx = createMockContext(
        { totalSize: 120 },
        {
            didFinishInitialScroll: true,
            positions: [0, 60],
            props: {
                alignItemsAtEnd: true,
                alignItemsAtEndPaddingEnabled: false,
                contentContainerMinSize: 600,
                data: ["a", "b"],
                keyExtractor: (item: string) => item,
            },
            scroll: 0,
            scrollLength: 600,
            totalSize: 120,
        },
    );
    ctx.state.indexByKey.set("a", 0);
    expect(createImperativeHandle(ctx).anchorVisibleContent({ hold: false, key: "a" })).toEqual({
        key: "a",
        offset: -480,
    });
});
