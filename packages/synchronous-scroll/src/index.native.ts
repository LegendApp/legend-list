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
    getOpening(props, placing, minHeight) {
        const list = props as {
            data?: readonly unknown[];
            initialScrollIndex?:
                | number
                | { index: number; viewPosition?: number; viewOffset?: number; viewPositionFallback?: string };
            initialScrollAtEnd?: boolean;
            horizontal?: boolean;
            maintainScrollAtEnd?: boolean | { animated?: boolean; on?: { layout?: boolean } };
            dataSource?: { getLength(): number };
            positionComponentInternal?: unknown;
            anchoredEndSpace?: unknown;
            columnWrapperStyle?: { rowGap?: number; gap?: number };
            ListHeaderComponentStyle?: unknown;
            ListFooterComponentStyle?: unknown;
        };
        const mode = list.maintainScrollAtEnd;
        // An animated resize after reveal belongs to JS.
        const follow = !!(mode && (mode === true || ((!mode.on || mode.on.layout) && (placing || !mode.animated))));
        if (!placing && !follow) return;
        const target = list.initialScrollIndex;
        const count = placing ? (list.dataSource?.getLength() ?? list.data?.length) : 0;
        const lastRow =
            count &&
            typeof target === "object" &&
            target?.index === count - 1 &&
            target.viewPosition === 1 &&
            target.viewOffset == null &&
            !target.viewPositionFallback;
        // Leave custom spacing and edge styles to the measured host.
        const seed = !!(
            placing &&
            count &&
            (list.initialScrollAtEnd || lastRow) &&
            !minHeight &&
            !list.horizontal &&
            !list.positionComponentInternal &&
            !list.anchoredEndSpace &&
            !(list.columnWrapperStyle?.rowGap ?? list.columnWrapperStyle?.gap) &&
            !list.ListHeaderComponentStyle &&
            !list.ListFooterComponentStyle
        );
        return { follow, seed };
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
