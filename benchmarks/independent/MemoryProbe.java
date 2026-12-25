package dev.legend.benchmark;

import android.os.Debug;
import android.os.Process;
import android.view.View;
import android.view.ViewGroup;
import android.view.ViewTreeObserver;
import com.facebook.react.R;
import com.facebook.react.bridge.Arguments;
import com.facebook.react.bridge.Promise;
import com.facebook.react.bridge.ReactApplicationContext;
import com.facebook.react.bridge.ReactContextBaseJavaModule;
import com.facebook.react.bridge.ReactMethod;
import com.facebook.react.bridge.WritableMap;
import com.facebook.react.uimanager.UIManagerHelper;
import java.util.ArrayList;
import java.util.Comparator;

// Install only in the release benchmark host. All memory counters are in KiB.
public final class MemoryProbe extends ReactContextBaseJavaModule {
    public MemoryProbe(ReactApplicationContext context) {
        super(context);
    }

    @Override public String getName() { return "ListMemory"; }

    @ReactMethod(isBlockingSynchronousMethod = true)
    public double cpu() { return Process.getElapsedCpuTime(); }

    @ReactMethod(isBlockingSynchronousMethod = true)
    public WritableMap memory() {
        Debug.MemoryInfo info = new Debug.MemoryInfo();
        Debug.getMemoryInfo(info);
        Runtime runtime = Runtime.getRuntime();
        WritableMap out = Arguments.createMap();
        out.putInt("pid", Process.myPid());
        out.putInt("pss", info.getTotalPss());
        out.putInt("privateDirty", info.getTotalPrivateDirty());
        out.putDouble("nativeAllocated", Debug.getNativeHeapAllocatedSize() / 1024.0);
        out.putDouble("javaUsed", (runtime.totalMemory() - runtime.freeMemory()) / 1024.0);
        return out;
    }

    private static final class Row {
        String id;
        int top, bottom;
    }

    private static final class Trace implements ViewTreeObserver.OnDrawListener {
        final View host;
        final int[] xy = new int[2];
        final ArrayList<Row> rows = new ArrayList<>();
        final ArrayList<Integer> intervals = new ArrayList<>();
        int origin, gap, frames, misses, worst;
        long previous;

        Trace(View host) { this.host = host; }

        void collect(View node) {
            if (!node.isShown() || node.getAlpha() == 0) return;
            Object tag = node.getTag(R.id.view_tag_native_id);
            if (tag instanceof String id && id.startsWith("bench/")) {
                node.getLocationOnScreen(xy);
                Row row = new Row();
                row.id = id;
                row.top = xy[1] - origin;
                row.bottom = row.top + node.getHeight();
                if (row.bottom > 0 && row.top < host.getHeight()) rows.add(row);
            } else if (node instanceof ViewGroup group) {
                for (int i = 0; i < group.getChildCount(); i++) collect(group.getChildAt(i));
            }
        }

        void read() {
            host.getLocationOnScreen(xy);
            origin = xy[1];
            rows.clear();
            collect(host);
            rows.sort(Comparator.comparingInt(row -> row.top));
            int edge = 0;
            gap = 0;
            for (Row row : rows) {
                gap = Math.max(gap, row.top - edge);
                edge = Math.max(edge, row.bottom);
            }
            gap = Math.max(gap, host.getHeight() - edge);
        }

        @Override public void onDraw() {
            long now = System.nanoTime();
            if (previous > 0) intervals.add((int) ((now - previous) / 1000));
            previous = now;
            read();
            frames++;
            if (gap > 2) misses++;
            worst = Math.max(worst, gap);
        }

        WritableMap finish() {
            host.getViewTreeObserver().removeOnDrawListener(this);
            read();
            WritableMap out = Arguments.createMap();
            out.putInt("y", host.getScrollY());
            out.putInt("height", host.getHeight());
            out.putInt("frames", frames);
            out.putInt("misses", misses);
            out.putInt("worst", worst);
            out.putInt("gap", gap);
            if (!rows.isEmpty()) {
                Row first = rows.get(0);
                out.putString("first", first.id);
                out.putInt("top", first.top);
                Row last = rows.get(rows.size() - 1);
                out.putString("last", last.id);
                out.putInt("bottom", last.bottom - host.getHeight());
            }
            intervals.sort(null);
            int n = intervals.size();
            if (n > 0) {
                out.putDouble("p95", intervals.get((n * 95 - 1) / 100) / 1000.0);
                out.putDouble("max", intervals.get(n - 1) / 1000.0);
            }
            return out;
        }
    }

    private Trace trace;

    @ReactMethod
    public void observe(int tag, boolean start, Promise result) {
        ReactApplicationContext context = getReactApplicationContext();
        context.runOnUiQueueThread(() -> {
            try {
                View host = UIManagerHelper.getUIManagerForReactTag(context, tag).resolveView(tag);
                // The JS ref can be set before Fabric mounts its Android view.
                if (host == null && !start && trace == null) {
                    result.resolve(Arguments.createMap());
                    return;
                }
                if (start) {
                    trace = new Trace(host);
                    host.getViewTreeObserver().addOnDrawListener(trace);
                    result.resolve(null);
                } else {
                    Trace sample = trace == null ? new Trace(host) : trace;
                    trace = null;
                    result.resolve(sample.finish());
                }
            } catch (RuntimeException error) {
                result.reject("measure", error);
            }
        });
    }
}
