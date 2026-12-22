import type { ComponentType, RefObject } from "react";

export interface SynchronousScrollControllerProps {
    /** @internal Retry once the parent scroll ref has attached. */
    resolveScrollTagRef?: { current: (() => void) | null };
    scrollViewRef: RefObject<unknown>;
    onScrollbarDrag?: (dragging: boolean) => void;
    /** @internal Latest applied offset for a matching data generation and viewport. */
    readOffsetRef?: { current: ((generation: number, height: number) => number | null) | null };
    /** @internal Only list-owned iOS containers have fully observable layout changes. */
    cacheRowGeometry?: boolean;
    /** @internal End anchor for the first unmeasured iOS mount. */
    initialEnd?: { count: number; bottom: number; header: boolean; footer: boolean };
    initialPlacement?: { offset: number; height: number; content: number; follow: boolean; pending: boolean };
    onInitialPlacement?: () => void;
    prepareCommands?: boolean;
    suppressScrollEvents?: boolean;
    windowDistance?: number;
    estimatedSize?: number;
    onWindow?: (window: {
        /** Position before the proposed step, in scroll coordinates. */
        currentOffset: number;
        offset: number;
        before: number;
        after: number;
        speed: number;
        content: number;
        viewport: number;
    }) => void;
    onPrepareScroll: (offset: number | null, currentOffset?: number, animated?: boolean) => void;
    generation?: number;
}

export interface SynchronousScrollAdapter {
    /** @internal Select end-aligned openings supported by this controller. */
    getInitialEnd?(props: object, bottom: number): SynchronousScrollControllerProps["initialEnd"];
    getController(): ComponentType<SynchronousScrollControllerProps> | undefined;
    /** @internal Pin sticky rows directly on the scroll host when supported. */
    getStickyHeader?(): ComponentType<any> | undefined;
    /** @internal Identify an opted-in scroll host while preserving its user-provided ID. */
    getScrollViewNativeID?(nativeID: string | undefined): string | undefined;
}

export const synchronousScroll: SynchronousScrollAdapter = {
    getController: () => undefined,
};
