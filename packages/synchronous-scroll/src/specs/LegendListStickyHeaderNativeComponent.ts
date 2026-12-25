import { type CodegenTypes, codegenNativeComponent, type ViewProps } from "react-native";

export interface NativeProps extends ViewProps {
    stickyStart: CodegenTypes.Double;
    stickyLimit: CodegenTypes.Double;
}

export default codegenNativeComponent<NativeProps>("LegendListStickyHeader", { excludedPlatforms: ["android"] });
