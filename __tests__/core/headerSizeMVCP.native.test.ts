import { describe, expect, it, spyOn } from "bun:test";
import { setHeaderSize } from "../../src/core/updateContentMetrics";
import { Platform } from "../../src/platform/Platform";
import * as requestAdjustModule from "../../src/utils/requestAdjust";
import { createMockContext } from "../__mocks__/createMockContext";

describe("native header size MVCP compensation", () => {
    it.each(["ios", "android"] as const)(
        "compensates header size changes on %s when scrolled below the header",
        (os) => {
            const prevPlatform = Platform.OS;
            Platform.OS = os;
            const requestAdjustSpy = spyOn(requestAdjustModule, "requestAdjust");
            const ctx = createMockContext(
                {
                    readyToRender: true,
                    totalSize: 1000,
                },
                {
                    didContainersLayout: true,
                    didFinishInitialScroll: true,
                    props: {
                        data: [1],
                        maintainVisibleContentPosition: { data: false, size: true },
                    },
                    scroll: 200,
                    scrollLength: 500,
                    totalSize: 1000,
                },
            );

            try {
                setHeaderSize(ctx, 60);
                expect(requestAdjustSpy).not.toHaveBeenCalled();

                requestAdjustSpy.mockClear();
                setHeaderSize(ctx, 120);

                expect(requestAdjustSpy).toHaveBeenCalledWith(ctx, 60);
            } finally {
                requestAdjustSpy.mockRestore();
                Platform.OS = prevPlatform;
            }
        },
    );
});
