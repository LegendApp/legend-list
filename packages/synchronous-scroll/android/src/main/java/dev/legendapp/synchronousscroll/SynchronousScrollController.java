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
        if (this.generation == generation) return;
        resetWindow();
        if (scroll != null) scroll.finish(false);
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
        if (scroll != null) scroll.advance();
        return true;
    }

    private void detachScroll() {
        if (scroll == null) return;
        scroll.finish(false);
        scroll.controller = null;
        scroll = null;
    }

    boolean prepareCommands, suppressScrollEvents;
    double drawDistance, estimatedSize;
    private int direction, requestedEdge, lastHeight, lastWidth, lastContent;
    private final long[] times = new long[5];
    private final int[] offsets = new int[5];
    private int count;

    private double velocity(int target, double density) {
        long now = android.os.SystemClock.uptimeMillis();
        int slot = count % 5;
        offsets[slot] = target;
        times[slot] = now;
        count++;
        double sum = 0, weights = 0;
        int sign = 0;
        for (int n = 1; n < Math.min(5, count); n++) {
            int prev = (slot + 4) % 5;
            if (now - times[prev] > 1000) break;
            int delta = offsets[slot] - offsets[prev];
            long dt = times[slot] - times[prev];
            if (delta != 0) {
                if (sign == 0) sign = Integer.signum(delta);
                if (sign != Integer.signum(delta)) break;
                if (dt > 0) {
                    double weight = Math.exp((times[slot] - now) / 200.0);
                    sum += weight * delta / dt;
                    weights += weight;
                }
            }
            slot = prev;
        }
        return weights == 0 ? 0 : sum / (density * weights);
    }
    private boolean pendingWindow;
    private double before, after, speed;

    void resetWindow() {
        direction = 0;
        pendingWindow = false;
        count = 0;
    }

    // Walk only the contiguous run containing the viewport. Pinned islands do not extend it.
    private boolean window(SynchronousScrollView view, List<Row> rows, int source, int target) {
        int h = view.getHeight(), content = view.getChildAt(0).getHeight();
        int from = -1, to = -1;
        for (int i = 0; i < rows.size(); i++) {
            Row row = rows.get(i);
            if (row.end() <= target) continue;
            from = to = i;
            break;
        }
        if (from < 0) return false;
        while (from > 0 && adjacent(rows.get(from - 1), rows.get(from))) from--;
        while (to + 1 < rows.size() && adjacent(rows.get(to), rows.get(to + 1))) to++;
        int low = rows.get(from).start(), high = rows.get(to).end();
        int sign = Integer.signum(target - source);
        double density = getResources().getDisplayMetrics().density;
        speed = velocity(target, density);
        double shift = Math.max(-1, Math.min(1, speed / 4)) * drawDistance * .5;
        before = drawDistance * (sign > 0 ? .5 : 1.5) - shift;
        after = 2 * drawDistance - before;
        if (target < before * density) {
            after = Math.max(after, 2 * drawDistance + estimatedSize - target / density);
        }
        boolean needTop = low > 1 && target - before * density <= low;
        boolean needBottom = high < content - 1 && target + h + after * density >= high;
        int edge = sign < 0 ? low : high;
        boolean changed = sign != direction || h != lastHeight || view.getWidth() != lastWidth
                || content != lastContent || edge != requestedEdge;
        if (!needTop && !needBottom) {
            pendingWindow = false;
        } else if (!pendingWindow || changed) {
            pendingWindow = true;
            requestedEdge = edge;
            lastHeight = h;
            lastWidth = view.getWidth();
            lastContent = content;
            direction = sign;
            return true;
        }
        direction = sign;
        return false;
    }

    private static boolean adjacent(Row a, Row b) {
        // At multi-million-pixel offsets, float layout plus pixel rounding can
        // separate consecutive edges by two pixels. Never bridge missing indices.
        int tolerance = Math.ulp((float) a.end()) >= .5f ? 2 : COVERAGE_TOLERANCE;
        return b.index() == a.index() + 1 && b.start() <= a.end() + tolerance;
    }

    void commandedOffset(SynchronousScrollView view, int offset) {
        if (!suppressScrollEvents || drawDistance <= 0) return;
        before = after = drawDistance;
        speed = 0;
        emit(view, true, false, offset, offset, true);
    }

    boolean needsPreparation(SynchronousScrollView view, int source, int target, boolean command) {
        List<Row> rows = rows(view);
        boolean ready = covers(rows, source, view.getHeight());
        boolean hold = ready && !covers(rows, target, view.getHeight());
        if (command) return hold;
        if (hold || !ready) resetWindow();
        else if (drawDistance > 0) {
            boolean request = window(view, rows, source, target);
            if (request) emit(view, true, false, target, source, true);
        }
        view.windowStep = suppressScrollEvents && ready && !hold && drawDistance > 0;

        return hold;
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
        Row previous = null;
        int position = offset;
        int end = offset + height;
        for (Row row : rows) {
            if (row.end() <= position) {
                if (row.end() == offset) previous = row;
                continue;
            }
            if (previous != null ? !adjacent(previous, row) : row.start() > position + COVERAGE_TOLERANCE) return false;
            if (row.end() >= end - COVERAGE_TOLERANCE) return true;
            position = row.end();
            previous = row;
        }
        return false;
    }

    void prepare(SynchronousScrollView view, int target, int source) {
        emit(view, true, false, target, source, false);
    }

    void finish(SynchronousScrollView view, int target, int current, boolean landed) {
        emit(view, false, landed, target, current, false);
    }

    private void emit(SynchronousScrollView view, boolean active, boolean landed, int target, int current, boolean window) {
        ThemedReactContext context = (ThemedReactContext) getContext();
        EventDispatcher dispatcher = UIManagerHelper.getEventDispatcherForReactTag(context, getId());
        if (dispatcher == null) return;

        float density = view.getResources().getDisplayMetrics().density;
        WritableMap data = Arguments.createMap();
        if (window) {
            data.putDouble("before", before);
            data.putDouble("after", after);
            data.putDouble("speed", speed);
            data.putDouble("viewport", view.getHeight() / (double) density);
            data.putDouble("content", view.getChildAt(0).getHeight() / (double) density);
        }
        data.putDouble("epoch", generation);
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
