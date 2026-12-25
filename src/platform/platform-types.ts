export interface NativeScrollEvent {
    contentOffset: { x: number; y: number };
    contentSize: { width: number; height: number };
    layoutMeasurement: { width: number; height: number };
    contentInset: { top: number; left: number; bottom: number; right: number };
    zoomScale: number;
    /** Native event emission time in milliseconds, when available. */
    timestamp?: number;
}

export interface NativeSyntheticEvent<T> {
    nativeEvent: T;
    persist?(): void;
}

export interface LayoutChangeEvent {
    nativeEvent: {
        layout: LayoutRectangle;
    };
}

export interface LayoutRectangle {
    x: number;
    y: number;
    width: number;
    height: number;
}
