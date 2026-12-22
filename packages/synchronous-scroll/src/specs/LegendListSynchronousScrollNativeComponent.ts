import { type CodegenTypes, codegenNativeComponent, type ViewProps } from "react-native";

type PrepareScrollEvent = Readonly<{
    before?: CodegenTypes.Double;
    after?: CodegenTypes.Double;
    speed?: CodegenTypes.Double;
    content?: CodegenTypes.Double;
    viewport?: CodegenTypes.Double;
    epoch?: CodegenTypes.Double;
    active: boolean;
    landed: boolean;
    offset: CodegenTypes.Double;
    currentOffset: CodegenTypes.Double;
    animated?: boolean;
}>;

export interface NativeProps extends ViewProps {
    initialEnd?: Readonly<{
        count: CodegenTypes.Int32;
        bottom: CodegenTypes.Double;
        header: boolean;
        footer: boolean;
    }>;
    initialPlacement?: Readonly<{
        offset: CodegenTypes.Double;
        height: CodegenTypes.Double;
        content: CodegenTypes.Double;
        follow: boolean;
        pending: boolean;
    }>;
    onInitialPlacement?: CodegenTypes.DirectEventHandler<
        Readonly<{
            generation: CodegenTypes.Double;
            offset: CodegenTypes.Double;
            height: CodegenTypes.Double;
            content: CodegenTypes.Double;
        }>
    >;
    prepareCommands?: boolean;
    suppressScrollEvents?: boolean;
    windowDistance?: CodegenTypes.Double;
    estimatedSize?: CodegenTypes.Double;
    scrollTag: CodegenTypes.Int32;
    generation?: CodegenTypes.Double;
    onScrollbarDrag?: CodegenTypes.DirectEventHandler<Readonly<{ dragging: boolean }>>;
    onPrepareScroll?: CodegenTypes.DirectEventHandler<PrepareScrollEvent>;
}

export default codegenNativeComponent<NativeProps>("LegendListSynchronousScroll");
