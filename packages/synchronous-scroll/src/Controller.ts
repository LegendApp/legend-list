import { createElement, useLayoutEffect, useState } from "react";
import { findNodeHandle, Platform, StyleSheet } from "react-native";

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
    initialEnd,
    initialPlacement,
    onInitialPlacement,
    cacheRowGeometry,
    generation,
    prepareCommands,
    suppressScrollEvents,
    windowDistance,
    estimatedSize,
    onWindow,
    onPrepareScroll,
    onScrollbarDrag,
    resolveScrollTagRef,
    readOffsetRef,
    scrollViewRef,
}: SynchronousScrollControllerProps) {
    const [scrollTag, setScrollTag] = useState<number | null>(null);

    useLayoutEffect(() => {
        function resolveScrollTag() {
            const scrollView = scrollViewRef.current as {
                getNativeScrollRef?: () => Parameters<typeof findNodeHandle>[0];
            } & Parameters<typeof findNodeHandle>[0];
            const tag = findNodeHandle(scrollView?.getNativeScrollRef ? scrollView.getNativeScrollRef() : scrollView);
            if (tag !== scrollTag) setScrollTag(tag);
            return tag;
        }
        if (resolveScrollTag() === null) {
            const frame = requestAnimationFrame(resolveScrollTag);
            // The controller is a child of the scroll host, so its layout effect can run before ref attachment.
            if (resolveScrollTagRef) resolveScrollTagRef.current = resolveScrollTag;
            return () => {
                if (resolveScrollTagRef) resolveScrollTagRef.current = null;
                cancelAnimationFrame(frame);
            };
        }
    });

    useLayoutEffect(() => {
        if (scrollTag === null || !readOffsetRef || Platform.OS !== "ios") return;
        const { NativeModules } = require("react-native") as typeof import("react-native");
        const positions = NativeModules?.LegendListScrollPosition;
        if (!positions) return;
        readOffsetRef.current = (epoch, height) => positions.read(scrollTag, epoch, height);
        return () => {
            readOffsetRef.current = null;
        };
    }, [scrollTag, readOffsetRef]);

    return scrollTag === null && !initialEnd
        ? null
        : createElement(NativeController, {
              estimatedSize,
              generation,
              initialEnd,
              initialPlacement,
              nativeID: cacheRowGeometry ? "legend-list-sync-cache" : undefined,
              onInitialPlacement: ({ nativeEvent: event }) => {
                  if (
                      initialPlacement?.pending &&
                      event.generation === generation &&
                      event.offset === initialPlacement.offset &&
                      event.content === initialPlacement.content &&
                      Math.abs(event.height - initialPlacement.height) < 1
                  )
                      onInitialPlacement?.();
              },
              onPrepareScroll: ({ nativeEvent }) => {
                  if (Platform.OS !== "macos" && nativeEvent.epoch != null && nativeEvent.epoch !== (generation ?? 0))
                      return;
                  if (nativeEvent.viewport && onWindow) onWindow(nativeEvent as Required<typeof nativeEvent>);
                  else if (nativeEvent.active)
                      onPrepareScroll(nativeEvent.offset, nativeEvent.currentOffset, nativeEvent.animated);
                  else onPrepareScroll(null, nativeEvent.landed ? nativeEvent.currentOffset : undefined);
              },
              onScrollbarDrag: ({ nativeEvent }) => onScrollbarDrag?.(nativeEvent.dragging),
              pointerEvents: "none",
              prepareCommands,
              scrollTag: scrollTag ?? 0,
              style: styles.controller,
              suppressScrollEvents,
              windowDistance,
          });
}
