package dev.legendapp.synchronousscroll;

import android.view.ViewGroup;
import com.facebook.react.bridge.ReactContext;

interface ScrollSupport {
    static boolean supported() {
        return true;
    }

    void onScrollEnded(ViewGroup view);

    default void attachScrollListener(ReactContext context) {}

    default void detachScrollListener(ReactContext context) {}
}
