package dev.legend.benchmark;

import android.view.View;
import android.widget.ScrollView;
import com.facebook.react.bridge.ReactApplicationContext;
import com.facebook.react.bridge.ReactContextBaseJavaModule;
import com.facebook.react.bridge.ReactMethod;
import com.facebook.react.uimanager.UIManagerHelper;

// Register alongside MemoryProbe in the benchmark host only.
public final class ViewportProbe extends ReactContextBaseJavaModule {
    public ViewportProbe(ReactApplicationContext context) {
        super(context);
    }

    @Override public String getName() { return "ViewportProbe"; }

    @ReactMethod
    public void fling(int tag, String label) {
        ReactApplicationContext context = getReactApplicationContext();
        context.runOnUiQueueThread(() -> {
            View host = UIManagerHelper.getUIManagerForReactTag(context, tag).resolveView(tag);
            if (!(host instanceof ScrollView scroll)) {
                throw new IllegalStateException("No mounted scroll view for " + label);
            }
            scroll.fling(14000);
        });
    }
}
