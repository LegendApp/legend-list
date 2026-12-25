// biome-ignore lint/style/useImportType: Leaving this out makes it crash in some environments
import * as React from "react";
import { useCallback, useLayoutEffect, useRef } from "react";

import type { ScrollViewMethods } from "@/components/ListComponentScrollView";
import { getObservedBox, updateLayoutBaseline } from "@/core/containerLayoutBaseline";
import { createResizeObserver } from "@/hooks/createResizeObserver";
import type { LayoutChangeEvent, LayoutRectangle, LooseView } from "@/platform/scrollview-types";

export function useOnLayoutSync<T extends ScrollViewMethods | LooseView | HTMLElement>(options: {
    ref: React.RefObject<T | null>;
    measureInLayoutEffect?: boolean;
    measureOnChange?: React.ReactNode;
    onLayoutProp?: (event: LayoutChangeEvent) => void;
    onLayoutChange: (rectangle: LayoutRectangle, fromLayoutEffect: boolean) => void;
    webLayoutResync?: () => boolean;
    webExternalScroll?: boolean;
}): { onLayout?: (event: LayoutChangeEvent) => void } {
    const { ref, measureInLayoutEffect = true, onLayoutChange, onLayoutProp, webExternalScroll = false } = options;
    const latest = useRef(options);
    const onExternalLayout = useCallback(
        (event: LayoutChangeEvent) => {
            onLayoutChange(event.nativeEvent.layout, false);
            onLayoutProp?.(event);
        },
        [onLayoutChange, onLayoutProp],
    );

    const observed = useRef<{ element: HTMLElement; emit: (rect: DOMRect) => void; stop: () => void } | null>(null);
    const stop = () => {
        observed.current?.stop?.();
        observed.current = null;
    };
    useLayoutEffect(() => stop, [measureInLayoutEffect, webExternalScroll]);
    useLayoutEffect(() => {
        const remeasure = latest.current.measureOnChange !== options.measureOnChange;
        latest.current = options;
        // The external scroll adapter measures the owner's viewport and list-relative position.
        if (webExternalScroll) return;
        const current = ref.current;
        const element = ((current as ScrollViewMethods | null)?.getScrollableNode?.() ?? current) as HTMLElement | null;
        // Recycling can retain the node across keys. A sticky wrapper can replace it under the same key.
        if (observed.current?.element === element) {
            // A parent can scroll to the new end before ResizeObserver reports a replaced header or footer.
            if (remeasure) observed.current.emit(element.getBoundingClientRect());
            return;
        }
        stop();
        if (!element) return;

        const baseline = measureInLayoutEffect ? {} : getObservedBox(element);
        const emit = (rect: Pick<DOMRectReadOnly, "width" | "height" | "left" | "top">, initial = false) => {
            const callbacks = latest.current;
            const changed = updateLayoutBaseline(baseline, rect);
            if (!initial && !callbacks.webLayoutResync?.() && !changed) return;
            const { height, width, left: x, top: y } = rect;
            if (height === 0 && width === 0) return;
            const layout = { height, width, x, y };
            callbacks.onLayoutChange(layout, initial);
            callbacks.onLayoutProp?.({ nativeEvent: { layout } } as LayoutChangeEvent);
        };
        if (measureInLayoutEffect) emit(element.getBoundingClientRect(), true);
        const unsubscribe = createResizeObserver(element, ({ borderBoxSize, contentRect, target }) => {
            const box = Array.isArray(borderBoxSize) ? borderBoxSize[0] : borderBoxSize;
            if (box) {
                emit({ height: box.blockSize, left: contentRect.left, top: contentRect.top, width: box.inlineSize });
            } else if (target instanceof HTMLElement) emit(target.getBoundingClientRect());
            else if (contentRect) emit(contentRect);
        });
        observed.current = { element, emit, stop: unsubscribe };
    });
    return webExternalScroll ? { onLayout: onExternalLayout } : {};
}

export { useOnLayoutSync as useContainerOnLayout };
