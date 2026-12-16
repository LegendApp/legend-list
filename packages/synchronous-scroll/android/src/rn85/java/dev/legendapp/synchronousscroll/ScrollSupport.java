package dev.legendapp.synchronousscroll;

import com.facebook.react.bridge.ReactContext;
import com.facebook.react.bridge.ScrollEndedListener;
import com.facebook.react.internal.featureflags.ReactNativeFeatureFlags;

interface ScrollSupport extends ScrollEndedListener {
    static boolean supported() {
        return !ReactNativeFeatureFlags.useNestedScrollViewAndroid()
                && !ReactNativeFeatureFlags.enableViewRecyclingForScrollView();
    }

    default void attachScrollListener(ReactContext context) {
        context.getScrollEndedListeners().addListener(this);
    }

    default void detachScrollListener(ReactContext context) {
        context.getScrollEndedListeners().removeListener(this);
    }
}
