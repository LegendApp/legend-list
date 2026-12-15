package dev.legendapp.synchronousscroll;

import com.facebook.react.ReactPackage;
import com.facebook.react.ViewManagerOnDemandReactPackage;
import com.facebook.react.bridge.NativeModule;
import com.facebook.react.bridge.ReactApplicationContext;
import com.facebook.react.internal.featureflags.ReactNativeFeatureFlags;
import com.facebook.react.uimanager.ViewManager;
import com.facebook.react.views.scroll.FpsListener;
import com.facebook.react.views.scroll.ReactScrollViewManager;
import java.util.Arrays;
import java.util.Collection;
import java.util.Collections;
import java.util.List;

public final class SynchronousScrollPackage implements ReactPackage, ViewManagerOnDemandReactPackage {
    private final boolean enabled;
    private final FpsListener fpsListener;

    public SynchronousScrollPackage() {
        this(true);
    }

    public SynchronousScrollPackage(boolean enabled) {
        this(enabled, null);
    }

    public SynchronousScrollPackage(boolean enabled, FpsListener fpsListener) {
        this.enabled = enabled;
        this.fpsListener = fpsListener;
    }

    private boolean canInstallManager() {
        return enabled && !ReactNativeFeatureFlags.useNestedScrollViewAndroid()
                && !ReactNativeFeatureFlags.enableViewRecyclingForScrollView();
    }

    @Override
    public List<NativeModule> createNativeModules(ReactApplicationContext context) {
        return Collections.emptyList();
    }

    @Override
    public List<ViewManager> createViewManagers(ReactApplicationContext context) {
        return Collections.emptyList();
    }

    @Override
    public Collection<String> getViewManagerNames(ReactApplicationContext context) {
        return canInstallManager()
                ? Arrays.asList(ReactScrollViewManager.REACT_CLASS, SynchronousScrollControllerManager.NAME)
                : Collections.emptyList();
    }

    @Override
    public ViewManager<?, ?> createViewManager(ReactApplicationContext context, String name) {
        if (!canInstallManager()) return null;
        return switch (name) {
            case ReactScrollViewManager.REACT_CLASS -> new SynchronousScrollViewManager(fpsListener);
            case SynchronousScrollControllerManager.NAME -> new SynchronousScrollControllerManager();
            default -> null;
        };
    }
}
