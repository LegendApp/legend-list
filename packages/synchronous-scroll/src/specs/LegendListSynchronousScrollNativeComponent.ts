import { type CodegenTypes, codegenNativeComponent, type ViewProps } from "react-native";

type PrepareEvent = Readonly<{
    active: boolean;
    landed: boolean;
    offset: CodegenTypes.Double;
    currentOffset: CodegenTypes.Double;
    animated?: boolean;
}>;

export interface NativeProps extends ViewProps {
    scrollTag: CodegenTypes.Int32;
    generation?: CodegenTypes.Double;
    onScrollbarDrag?: CodegenTypes.DirectEventHandler<Readonly<{ dragging: boolean }>>;
    onPrepare?: CodegenTypes.DirectEventHandler<PrepareEvent>;
}

export default codegenNativeComponent<NativeProps>("LegendListSynchronousScroll");
