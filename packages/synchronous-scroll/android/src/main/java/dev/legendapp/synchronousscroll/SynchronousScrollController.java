package dev.legendapp.synchronousscroll;

import android.graphics.Rect;
import android.view.View;
import android.view.ViewGroup;
import android.view.ViewTreeObserver;
import android.widget.HorizontalScrollView;
import android.widget.ScrollView;
import com.facebook.react.R;
import com.facebook.react.bridge.Arguments;
import com.facebook.react.bridge.WritableMap;
import com.facebook.react.uimanager.ThemedReactContext;
import com.facebook.react.uimanager.UIManagerHelper;
import com.facebook.react.uimanager.events.Event;
import com.facebook.react.uimanager.events.EventDispatcher;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.List;

final class SynchronousScrollController extends View {
    static final String EVENTS_NAME = "topPrepareScroll";
    private static final String ROW_PREFIX = "legend-list-sync-row:";
    private static final int COVERAGE_TOLERANCE = 1;

    private final ViewTreeObserver.OnPreDrawListener beforeDraw = this::beforeDraw;
    private int scrollTag;
    private double generation;
    private SynchronousScrollView scroll;

    private record Row(int start, int end, int index) {}

    SynchronousScrollController(ThemedReactContext context) {
        super(context);
    }

    void setGeneration(double generation) {
        if (this.generation != generation && scroll != null) scroll.finish(false);
        this.generation = generation;
    }

    void setScrollTag(int tag) {
        if (tag != scrollTag) detachScroll();
        scrollTag = tag;
    }

    @Override
    protected void onAttachedToWindow() {
        super.onAttachedToWindow();
        getViewTreeObserver().addOnPreDrawListener(beforeDraw);
    }

    @Override
    protected void onDetachedFromWindow() {
        getViewTreeObserver().removeOnPreDrawListener(beforeDraw);
        detachScroll();
        super.onDetachedFromWindow();
    }

    private boolean beforeDraw() {
        View candidate = scrollTag > 0 ? this : null;
        while (candidate != null && candidate.getId() != scrollTag) {
            candidate = candidate.getParent() instanceof View parent ? parent : null;
        }
        if (candidate != scroll || (scroll != null && !scroll.isAttachedToWindow())) {
            detachScroll();
            if (candidate instanceof SynchronousScrollView view && view.isAttachedToWindow()
                    && view.controller == null
                    && UIManagerHelper.getSurfaceId(view) == UIManagerHelper.getSurfaceId(this)) {
                scroll = view;
                scroll.controller = this;
            }
        }
        if (scroll != null) scroll.advanceDrag();
        return true;
    }

    private void detachScroll() {
        if (scroll == null) return;
        scroll.finish(false);
        scroll.controller = null;
        scroll = null;
    }

    boolean needsPreparation(SynchronousScrollView view, int source, int target) {
        List<Row> rows = rows(view);
        return covers(rows, source, view.getHeight()) && !covers(rows, target, view.getHeight());
    }

    boolean coversBoth(SynchronousScrollView view, int source, int target) {
        List<Row> rows = rows(view);
        return covers(rows, source, view.getHeight()) && covers(rows, target, view.getHeight());
    }

    private static List<Row> rows(SynchronousScrollView view) {
        List<Row> rows = new ArrayList<>();
        collectRows(view.getChildAt(0), -view.getScrollX(), 0,
                new Rect(0, 0, view.getWidth(), view.getChildAt(0).getHeight()), rows);
        rows.sort(Comparator.comparingInt(Row::start).thenComparingInt(Row::index));
        return rows;
    }

    private static void collectRows(View view, int parentX, int parentY, Rect clip, List<Row> rows) {
        if (view.getVisibility() != VISIBLE || view.getAlpha() <= .01f
                || !view.isAttachedToWindow()
                || view instanceof ScrollView || view instanceof HorizontalScrollView) return;

        int x = parentX + view.getLeft();
        int y = parentY + view.getTop();
        if (view.getTag(R.id.view_tag_native_id) instanceof String id && id.startsWith(ROW_PREFIX)) {
            String index = id.substring(ROW_PREFIX.length());
            int separator = index.indexOf(':');
            try {
                if (separator >= 0) {
                    // Sticky rows translate as we scroll. Their marker gives the natural top in the row layer.
                    if (view.getScaleX() != 1 || view.getScaleY() != 1 || view.getTranslationX() != 0
                            || view.getRotation() != 0 || view.getRotationX() != 0 || view.getRotationY() != 0) return;
                    float top = Float.parseFloat(index.substring(separator + 1));
                    if (!Float.isFinite(top)) return;
                    y = parentY + Math.round(top * view.getResources().getDisplayMetrics().density);
                    index = index.substring(0, separator);
                } else if (!view.getMatrix().isIdentity()) return;
                int parsed = Integer.parseInt(index);
                Rect box = new Rect(x, y, x + view.getWidth(), y + view.getHeight());
                if (parsed >= 0 && box.intersect(clip)) rows.add(new Row(box.top, box.bottom, parsed));
            } catch (NumberFormatException ignored) {
                // An application nativeID is not necessarily a Legend List row.
            }
            return;
        }

        if (view instanceof ViewGroup parent && view.getMatrix().isIdentity()) {
            if (parent.getClipChildren()) {
                Rect box = new Rect(x, y, x + view.getWidth(), y + view.getHeight());
                if (!box.intersect(clip)) return;
                clip = box;
            }
            x -= parent.getScrollX();
            y -= parent.getScrollY();
            for (int i = 0; i < parent.getChildCount(); ++i) {
                collectRows(parent.getChildAt(i), x, y, clip, rows);
            }
        }
    }

    private static boolean covers(List<Row> rows, int offset, int height) {
        int previousIndex = -1;
        int position = offset;
        int end = offset + height;
        for (Row row : rows) {
            if (row.end() <= position) continue;
            if (row.start() > position + COVERAGE_TOLERANCE) return false;
            if (previousIndex != -1 && row.index() != previousIndex + 1) return false;
            if (row.end() >= end - COVERAGE_TOLERANCE) return true;
            position = row.end();
            previousIndex = row.index();
        }
        return false;
    }

    void prepare(SynchronousScrollView view, int target, int source) {
        emit(view, true, false, target, source);
    }

    void finish(SynchronousScrollView view, int target, int current, boolean landed) {
        emit(view, false, landed, target, current);
    }

    private void emit(SynchronousScrollView view, boolean active, boolean landed, int target, int current) {
        ThemedReactContext context = (ThemedReactContext) getContext();
        EventDispatcher dispatcher = UIManagerHelper.getEventDispatcherForReactTag(context, getId());
        if (dispatcher == null) return;

        float density = view.getResources().getDisplayMetrics().density;
        WritableMap data = Arguments.createMap();
        data.putBoolean("active", active);
        data.putBoolean("landed", landed);
        data.putDouble("offset", target / (double) density);
        data.putDouble("currentOffset", current / (double) density);
        dispatcher.dispatchEvent(new PrepareScrollEvent(UIManagerHelper.getSurfaceId(this), getId(), data));
    }

    private static final class PrepareScrollEvent extends Event<PrepareScrollEvent> {
        private final WritableMap data;

        PrepareScrollEvent(int surfaceId, int viewTag, WritableMap data) {
            super(surfaceId, viewTag);
            this.data = data;
        }

        @Override public String getEventName() { return EVENTS_NAME; }
        @Override public boolean canCoalesce() { return false; }
        @Override protected WritableMap getEventData() { return data; }
    }
}
