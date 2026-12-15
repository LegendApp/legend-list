import { type CodegenTypes, codegenNativeComponent, type ViewProps } from "react-native";

type PrepareEvent = Readonly<{
    active: boolean;
    landed: boolean;
    offset: CodegenTypes.Double;
    currentOffset: CodegenTypes.Double;
}>;

export interface NativeProps extends ViewProps {
    scrollTag: CodegenTypes.Int32;
    generation?: CodegenTypes.Double;
    onPrepare?: CodegenTypes.DirectEventHandler<PrepareEvent>;
}

export default codegenNativeComponent<NativeProps>("LegendListSynchronousScroll");
