package dev.legendapp.synchronousscroll;

import com.facebook.react.bridge.ReadableMap;
import com.facebook.react.uimanager.SimpleViewManager;
import com.facebook.react.uimanager.ThemedReactContext;
import com.facebook.react.uimanager.ViewManagerDelegate;
import com.facebook.react.viewmanagers.LegendListSynchronousScrollManagerDelegate;
import com.facebook.react.viewmanagers.LegendListSynchronousScrollManagerInterface;
import java.util.Collections;
import java.util.Map;

public final class SynchronousScrollControllerManager extends SimpleViewManager<SynchronousScrollController>
        implements LegendListSynchronousScrollManagerInterface<SynchronousScrollController> {
    static final String NAME = "LegendListSynchronousScroll";

    private final ViewManagerDelegate<SynchronousScrollController> delegate =
            new LegendListSynchronousScrollManagerDelegate<>(this);

    @Override
    protected ViewManagerDelegate<SynchronousScrollController> getDelegate() {
        return delegate;
    }

    @Override
    public String getName() {
        return NAME;
    }

    @Override
    protected SynchronousScrollController createViewInstance(ThemedReactContext context) {
        return new SynchronousScrollController(context);
    }

    @Override
    public void setScrollTag(SynchronousScrollController view, int tag) {
        view.setScrollTag(tag);
    }

    // Only iOS handles initial placement. Android codegen still requires the setter.
    @Override
    public void setInitialPlacement(SynchronousScrollController view, ReadableMap placement) {}

    @Override
    public void setPrepareCommands(SynchronousScrollController view, boolean enabled) {
        view.prepareCommands = enabled;
    }

    @Override
    public void setSuppressScrollEvents(SynchronousScrollController view, boolean suppress) {
        view.suppressScrollEvents = suppress;
    }

    @Override
    public void setWindowDistance(SynchronousScrollController view, double distance) {
        view.resetWindow();
        view.drawDistance = distance;
    }

    @Override
    public void setEstimatedSize(SynchronousScrollController view, double size) {
        view.resetWindow();
        view.estimatedSize = size;
    }

    @Override
    public void setGeneration(SynchronousScrollController view, double generation) {
        view.setGeneration(generation);
    }

    @Override
    public Map<String, Object> getExportedCustomDirectEventTypeConstants() {
        return Collections.singletonMap(SynchronousScrollController.EVENTS_NAME,
                Collections.singletonMap("registrationName", "onPrepareScroll"));
    }
}
