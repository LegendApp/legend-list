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
