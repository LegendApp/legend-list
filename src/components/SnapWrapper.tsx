import * as React from "react";

import type { LooseScrollViewProps } from "@/platform/scrollview-types";
import { useSelector$ } from "@/state/state";

export interface SnapWrapperProps extends LooseScrollViewProps {
    ScrollComponent: React.ComponentType<any>;
}

export const SnapWrapper = /* @__PURE__ */ React.forwardRef(function SnapWrapperInner(
    { ScrollComponent, ...props }: SnapWrapperProps,
    ref: React.Ref<any>,
) {
    const snapToOffsets = useSelector$("snapToOffsets");

    return <ScrollComponent {...props} ref={ref} snapToOffsets={snapToOffsets} />;
});
