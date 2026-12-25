import { type CodegenTypes, codegenNativeComponent, type ViewProps } from "react-native";

export interface NativeProps extends ViewProps {
    blockOffset: CodegenTypes.Double;
}

export default codegenNativeComponent<NativeProps>("LegendListRowBlock", { excludedPlatforms: ["android"] });
