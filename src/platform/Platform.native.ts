import { Platform as RNPlatform } from "react-native";

// The native entry can discard web paths even though the OS is resolved at runtime.
export const Platform = { isWeb: false, OS: RNPlatform.OS };

export const PlatformAdjustBreaksScroll = Platform.OS === "android" || Platform.OS === "macos";
