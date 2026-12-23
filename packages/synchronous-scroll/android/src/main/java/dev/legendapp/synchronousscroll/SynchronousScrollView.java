package dev.legendapp.synchronousscroll;

import android.content.Context;
import android.os.SystemClock;
import android.view.MotionEvent;
import android.view.ViewGroup;
import android.widget.OverScroller;
import com.facebook.react.bridge.ReactContext;
import com.facebook.react.views.scroll.FpsListener;
import com.facebook.react.views.scroll.ReactScrollView;
import java.util.List;

public final class SynchronousScrollView extends ReactScrollView implements ScrollSupport {
    private static final int PREPARE_TIMEOUT_MS = 250;

    SynchronousScrollController controller;
    private boolean optedIn;
    private Motion input;
    private boolean sawFlingOffset;
    private boolean trackFling;
    private int flingShift;
    private boolean bypass;
    private boolean paging;
    private int snapInterval;
    private boolean hasSnapOffsets;
    private Request pending;

    private enum Motion { DRAG, FLING, COMMAND }

    private record Request(Motion motion, int x, int source, int target, int width, int height,
                           long deadline) {}

    public SynchronousScrollView(Context context, FpsListener fpsListener) {
        super(context, fpsListener);
    }

    @Override
    protected void onAttachedToWindow() {
        super.onAttachedToWindow();
        attachScrollListener((ReactContext) getContext());
    }

    @Override
    protected void onDetachedFromWindow() {
        trackFling = false;
        detachScrollListener((ReactContext) getContext());
        if (pending != null && pending.motion() == Motion.FLING) abortAnimation();
        super.onDetachedFromWindow();
    }

    @Override
    public void onScrollEnded(ViewGroup view) {
        if (view == this && controller != null) {
            trackFling = false;
            controller.resetWindow();
        }
        if (view == this && pending != null && pending.motion() == Motion.FLING) abortAnimation();
    }

    void setOptedIn(boolean optedIn) {
        if (!optedIn) finish(false);
        this.optedIn = optedIn;
    }

    @Override
    public boolean dispatchTouchEvent(MotionEvent event) {
        int action = event.getActionMasked();
        if (action == MotionEvent.ACTION_DOWN) trackFling = false;
        if (action == MotionEvent.ACTION_DOWN || action == MotionEvent.ACTION_UP ||
                action == MotionEvent.ACTION_CANCEL) {
            finish(false);
            bypass = false;
        }
        input = action == MotionEvent.ACTION_MOVE ? Motion.DRAG : null;
        try {
            return super.dispatchTouchEvent(event);
        } finally {
            input = null;
        }
    }

    @Override
    public void fling(int velocityY) {
        flingShift = 0;
        trackFling = optedIn && controller != null && !paging && snapInterval == 0 && !hasSnapOffsets;
        super.fling(velocityY);
    }

    @Override
    protected boolean overScrollBy(int dx, int dy, int x, int y, int rangeX, int rangeY,
                                   int overX, int overY, boolean touch) {
        // ScrollView computes dy from the scroller's absolute position and the current scrollY.
        // After an anchor correction those two positions have different origins.
        if (input == Motion.FLING && trackFling) dy += flingShift;
        return super.overScrollBy(dx, dy, x, y, rangeX, rangeY, overX, overY, touch);
    }

    @Override
    public void computeScroll() {
        sawFlingOffset = false;
        input = Motion.FLING;
        try {
            super.computeScroll();
        } finally {
            input = null;
        }
        if (!sawFlingOffset && pending != null && pending.motion() == Motion.FLING) {
            finish(false);
        }
    }

    @Override
    protected void onScrollChanged(int x, int y, int oldX, int oldY) {
        // Android reports proposed fling steps even while the viewport stays held.
        if (input == Motion.FLING && pending != null && x == oldX && y == oldY) return;
        super.onScrollChanged(x, y, oldX, oldY);
    }

    boolean windowStep;
    // Suppress only this proposal's ordinary RN event. No time interval controls delivery.
    @Override
    public int getScrollEventThrottle() {
        return windowStep ? Integer.MAX_VALUE : super.getScrollEventThrottle();
    }

    @Override
    public long getLastScrollDispatchTime() {
        return windowStep ? System.currentTimeMillis() : super.getLastScrollDispatchTime();
    }

    @Override
    public void abortAnimation() {
        trackFling = false;
        finish(false);
        super.abortAnimation();
    }

    @Override
    public void scrollTo(int x, int y) {
        int source = getScrollY();
        if (x != getScrollX() || y != source) {
            trackFling = false;
            finish(false);
        }
        super.scrollTo(x, y);
        // Direct scroll commands bypass onOverScrolled. Report the actual, possibly clamped, offset.
        if (input == null && optedIn && controller != null && getScrollY() != source && getChildCount() == 1) {
            controller.commandedOffset(this, getScrollY());
        }
    }

    @Override
    public void setPagingEnabled(boolean enabled) {
        paging = enabled;
        super.setPagingEnabled(enabled);
    }

    @Override
    public void setSnapInterval(int interval) {
        snapInterval = interval;
        super.setSnapInterval(interval);
    }

    @Override
    public void setSnapOffsets(List<Integer> offsets) {
        hasSnapOffsets = offsets != null && !offsets.isEmpty();
        super.setSnapOffsets(offsets);
    }

    @Override
    protected void onOverScrolled(int x, int y, boolean clampedX, boolean clampedY) {
        if (input == Motion.FLING) sawFlingOffset = true;
        if (input == null || clampedX || clampedY || !canPrepare(x, y)) {
            finish(false);
        } else if (holdOffset(x, y)) {
            return;
        }
        try {
            super.onOverScrolled(x, y, clampedX, clampedY);
        } finally {
            windowStep = false;
        }
    }

    private boolean canPrepare(int x, int y) {
        return optedIn && controller != null && !bypass && getScrollEnabled()
                && !paging && snapInterval == 0 && !hasSnapOffsets && !getRemoveClippedSubviews()
                && !hasNestedScrollingParent() && x == getScrollX()
                && getPaddingTop() == 0 && getPaddingBottom() == 0
                && y != getScrollY() && y >= 0 && getChildCount() == 1
                && y <= getChildAt(0).getHeight() - getHeight();
    }

    private boolean holdOffset(int x, int y) {
        int source = getScrollY();
        if (pending != null && (!sameGeometry(pending)
                || !canPrepare(pending.x(), pending.target()) || pending.motion() != input
                || Integer.signum(y - source) != Integer.signum(pending.target() - source))) {
            finish(false);
        }
        if (pending != null) {
            if (SystemClock.uptimeMillis() >= pending.deadline()) {
                if (input == Motion.FLING) {
                    abortAnimation();
                    return true;
                }
                bypass = true;
                finish(false);
                return false;
            }
            applyCoveredOffset();
            return true;
        }
        return prepare(x, y, input);
    }

    @Override
    public void scrollToPreservingMomentum(int x, int y) {
        // A correction for the source anchor would overwrite the command at its destination.
        if (pending != null && pending.motion() == Motion.COMMAND) return;
        // Restarting an Android fling on every measurement adds distance each time. Keep its
        // original curve unless it would stop at the old top before reaching the new one.
        OverScroller scroller = trackFling && controller != null ? getOverScrollerFromParent() : null;
        int source = getScrollY();
        if (scroller == null || scroller.isFinished() ||
                (scroller.getFinalY() == 0 && flingShift + y > source)) {
            trackFling = false;
            super.scrollToPreservingMomentum(x, y);
            return;
        }
        finish(false);
        super.scrollTo(x, y);
        flingShift += getScrollY() - source;
    }

    boolean prepareCommand(int x, int y) {
        if (pending != null && pending.motion() == Motion.COMMAND) {
            Request old = pending;
            pending = null;
            controller.finish(this, old.target(), getScrollY(), false);
        }
        if (controller == null || !controller.prepareCommands || Math.abs(y - getScrollY()) <= getHeight()
                || !canPrepare(x, y)) return false;
        abortAnimation();
        return prepare(x, y, Motion.COMMAND);
    }

    private boolean prepare(int x, int y, Motion motion) {
        int source = getScrollY();
        if (!controller.needsPreparation(this, source, y, motion == Motion.COMMAND)) return false;
        pending = new Request(motion, x, source, y, getWidth(), getHeight(),
                SystemClock.uptimeMillis() + (motion == Motion.COMMAND ? 48 : PREPARE_TIMEOUT_MS));
        controller.prepare(this, y, source);
        postInvalidateOnAnimation();
        return true;
    }

    private boolean sameGeometry(Request request) {
        return request.x() == getScrollX() && request.source() == getScrollY()
                && request.width() == getWidth() && request.height() == getHeight();
    }

    void advance() {
        if (pending == null || pending.motion() == Motion.FLING) return;
        if (!sameGeometry(pending) || !canPrepare(pending.x(), pending.target())
                || SystemClock.uptimeMillis() >= pending.deadline()) {
            if (pending.motion() == Motion.DRAG) bypass = true;
            finish(false);
        } else if (!applyCoveredOffset()) {
            postInvalidateOnAnimation();
        }
    }

    private boolean applyCoveredOffset() {
        Request request = pending;
        if (!controller.coversBoth(this, request.source(), request.target())) return false;
        if (request.motion() != Motion.COMMAND) super.onOverScrolled(request.x(), request.target(), false, false);
        finish(getScrollY() == request.target());
        return true;
    }

    void finish(boolean landed) {
        if (controller != null) controller.resetWindow();
        Request request = pending;
        if (request == null) return;
        pending = null;
        // A requested position must survive a generation change, a missing row, or a stalled JS thread.
        if (request.motion() == Motion.COMMAND) {
            scrollTo(request.x(), request.target());
            landed = getScrollY() == request.target();
        }
        controller.finish(this, request.target(), getScrollY(), landed);
    }
}
