package dev.legendapp.synchronousscroll;

import com.facebook.react.uimanager.ReactStylesDiffMap;
import com.facebook.react.uimanager.StateWrapper;
import com.facebook.react.uimanager.ThemedReactContext;
import com.facebook.react.uimanager.ViewProps;
import com.facebook.react.uimanager.annotations.ReactProp;
import com.facebook.react.views.scroll.FpsListener;
import com.facebook.react.views.scroll.ReactScrollView;
import com.facebook.react.views.scroll.ReactScrollViewCommandHelper.ScrollToCommandData;
import com.facebook.react.views.scroll.ReactScrollViewManager;

public final class SynchronousScrollViewManager extends ReactScrollViewManager {
    private static final String HOST_NAMESPACE = "legend-list-sync-scroll:v1:";
    private static final String HOST_WITHOUT_ID = HOST_NAMESPACE + "none";
    private static final String HOST_ID_PREFIX = HOST_NAMESPACE + "id:";
    private final FpsListener fpsListener;
    private boolean creatingOptedInView;

    SynchronousScrollViewManager(FpsListener fpsListener) {
        super(fpsListener);
        this.fpsListener = fpsListener;
    }

    @Override
    protected ReactScrollView createViewInstance(int tag, ThemedReactContext context,
            ReactStylesDiffMap props, StateWrapper state) {
        creatingOptedInView = props != null && props.hasKey(ViewProps.NATIVE_ID)
                && isOptedIn(props.getString(ViewProps.NATIVE_ID));
        try {
            return super.createViewInstance(tag, context, props, state);
        } finally {
            creatingOptedInView = false;
        }
    }

    @Override
    public ReactScrollView createViewInstance(ThemedReactContext context) {
        return creatingOptedInView
                ? new SynchronousScrollView(context, fpsListener)
                : super.createViewInstance(context);
    }

    @Override
    @ReactProp(name = ViewProps.NATIVE_ID)
    public void setNativeId(ReactScrollView view, String nativeId) {
        boolean optedIn = isOptedIn(nativeId);
        if (view instanceof SynchronousScrollView scroll) scroll.setOptedIn(optedIn);
        if (optedIn) {
            nativeId = HOST_WITHOUT_ID.equals(nativeId) ? null : nativeId.substring(HOST_ID_PREFIX.length());
        }
        super.setNativeId(view, nativeId);
    }

    @Override
    public void scrollTo(ReactScrollView scroll, ScrollToCommandData data) {
        // Only an explicit command may wait for coverage. Layout and animator writes are synchronous.
        if (!data.mAnimated && scroll instanceof SynchronousScrollView view
                && view.prepareCommand(data.mDestX, data.mDestY)) return;
        super.scrollTo(scroll, data);
    }

    private static boolean isOptedIn(String nativeId) {
        return nativeId != null
                && (HOST_WITHOUT_ID.equals(nativeId) || nativeId.startsWith(HOST_ID_PREFIX));
    }
}
