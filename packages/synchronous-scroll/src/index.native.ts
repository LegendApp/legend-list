import type { SynchronousScrollAdapter } from "./index";

const componentName = "LegendListSynchronousScroll";

export const synchronousScroll: SynchronousScrollAdapter = {
    getController() {
        const { Platform, UIManager } = require("react-native") as typeof import("react-native");
        const fabric = (globalThis as { nativeFabricUIManager?: unknown }).nativeFabricUIManager;
        const supportedIOS = Platform.OS === "ios" && !Platform.isTV && !Platform.isVision && !Platform.isMacCatalyst;
        if (!fabric || (!supportedIOS && Platform.OS !== "macos" && Platform.OS !== "android")) return undefined;

        try {
            if (!UIManager.hasViewManagerConfig(componentName)) return undefined;
        } catch {
            // Bridgeless can expose UIManager before its component registry is available.
            return undefined;
        }
        return (require("./Controller") as typeof import("./Controller")).Controller;
    },
    getInitialEnd(props, bottom) {
        const list = props as {
            data?: readonly unknown[];
            initialScrollIndex?:
                | number
                | { index: number; viewPosition?: number; viewOffset?: number; viewPositionFallback?: string };
            initialScrollAtEnd?: boolean;
            dataSource?: unknown;
            positionComponentInternal?: unknown;
            anchoredEndSpace?: unknown;
            ListHeaderComponent?: unknown;
            ListFooterComponent?: unknown;
            ListHeaderComponentStyle?: unknown;
            ListFooterComponentStyle?: unknown;
        };
        const target = list.initialScrollIndex;
        const count = list.data?.length;
        if (
            !count ||
            list.dataSource ||
            list.positionComponentInternal ||
            list.anchoredEndSpace ||
            list.ListHeaderComponentStyle ||
            list.ListFooterComponentStyle
        )
            return;
        if (
            !list.initialScrollAtEnd &&
            !(
                typeof target === "object" &&
                target?.index === count - 1 &&
                target.viewPosition === 1 &&
                target.viewOffset == null &&
                !target.viewPositionFallback
            )
        )
            return;
        return { bottom, count, footer: !!list.ListFooterComponent, header: !!list.ListHeaderComponent };
    },
    getScrollViewNativeID(nativeID) {
        const { Platform } = require("react-native") as typeof import("react-native");
        if (Platform.OS !== "android") return nativeID;
        return nativeID === undefined ? "legend-list-sync-scroll:v1:none" : `legend-list-sync-scroll:v1:id:${nativeID}`;
    },
    getStickyHeader() {
        const { Platform, UIManager } = require("react-native") as typeof import("react-native");
        if (Platform.OS !== "ios") return undefined;
        try {
            if (!UIManager.hasViewManagerConfig("LegendListStickyHeader")) return undefined;
        } catch {
            return undefined;
        }
        return (
            require("./specs/LegendListStickyHeaderNativeComponent") as typeof import("./specs/LegendListStickyHeaderNativeComponent")
        ).default;
    },
};
