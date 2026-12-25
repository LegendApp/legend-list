package dev.legendapp.synchronousscroll;

import android.view.ViewGroup;
import com.facebook.react.bridge.ReactContext;
import com.facebook.react.internal.featureflags.ReactNativeFeatureFlags;

interface ScrollSupport {
    static boolean supported() {
        return !ReactNativeFeatureFlags.enableViewRecyclingForScrollView();
    }

    void onScrollEnded(ViewGroup view);

    default void attachScrollListener(ReactContext context) {}

    default void detachScrollListener(ReactContext context) {}
}
