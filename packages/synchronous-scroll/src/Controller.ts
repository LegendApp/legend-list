import { createElement, useLayoutEffect, useState } from "react";
import { findNodeHandle, StyleSheet } from "react-native";

import type { SynchronousScrollControllerProps } from "./index";
import NativeController from "./specs/LegendListSynchronousScrollNativeComponent";

const styles = StyleSheet.create({
    controller: {
        height: 0,
        position: "absolute",
        width: 0,
    },
});

export function Controller({
    generation,
    onPrepare,
    onScrollbarDrag,
    scrollViewRef,
}: SynchronousScrollControllerProps) {
    const [scrollTag, setScrollTag] = useState<number | null>(null);

    useLayoutEffect(() => {
        function resolveScrollTag() {
            const scrollView = scrollViewRef.current as {
                getNativeScrollRef?: () => Parameters<typeof findNodeHandle>[0];
            } & Parameters<typeof findNodeHandle>[0];
            const tag = findNodeHandle(scrollView?.getNativeScrollRef ? scrollView.getNativeScrollRef() : scrollView);
            setScrollTag(tag);
            return tag;
        }
        if (resolveScrollTag() === null) {
            const frame = requestAnimationFrame(resolveScrollTag);
            return () => cancelAnimationFrame(frame);
        }
    });

    return scrollTag === null
        ? null
        : createElement(NativeController, {
              generation,
              onPrepare: ({ nativeEvent }) => {
                  if (nativeEvent.active) onPrepare(nativeEvent.offset, nativeEvent.currentOffset);
                  else onPrepare(null, nativeEvent.landed ? nativeEvent.currentOffset : undefined);
              },
              onScrollbarDrag: ({ nativeEvent }) => onScrollbarDrag?.(nativeEvent.dragging),
              pointerEvents: "none",
              scrollTag,
              style: styles.controller,
          });
}
