package dev.legendapp.synchronousscroll;

import android.content.Context;
import android.os.SystemClock;
import android.view.MotionEvent;
import android.view.ViewGroup;
import android.view.animation.AnimationUtils;
import android.widget.OverScroller;
import com.facebook.react.bridge.ReactContext;
import com.facebook.react.views.scroll.FpsListener;
import com.facebook.react.views.scroll.ReactScrollView;
import java.util.List;

public final class SynchronousScrollView extends ReactScrollView implements ScrollSupport {
    private static final int PREPARE_TIMEOUT_MS = 250;
    private static final int FLING_TIMEOUT_MS = 400;
    private static final int HOLD_TIMEOUT_MS = 1000;
    // The list ignores a request sent just before it resizes, lands or finishes its own scroll.
    private static final int RETRY_MS = 200;

    SynchronousScrollController controller;
    private boolean optedIn;
    private Motion input;
    private boolean sawFlingOffset;
    // The scroller drawing a fling, and how far corrections have moved the list from its curve.
    private final OverScroller scroller = getOverScrollerFromParent();
    private int flingStart, flingEnd, flingShift;
    // Where the fling last left the list. Until the next frame, any other offset comes from a layout clamp.
    private int flingOffset;
    // The fastest this fling has moved, in px per ms, which also limits how fast a stalled list catches up.
    private float pace;
    private long frameTime, curveEnded, askedAt;
    private boolean tracked, onCurve, catchingUp;
    private boolean touching;
    private boolean bypass;
    private boolean paging;
    private int snapInterval;
    private boolean hasSnapOffsets;
    private Request pending;
    // The pending request was a window, which needs no finish event.
    private boolean requestedWindow;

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
        touching = false;
        detachScrollListener((ReactContext) getContext());
        if (catchingUp || (pending != null && pending.motion() == Motion.FLING)) abortAnimation();
        super.onDetachedFromWindow();
    }

    @Override
    public void onScrollEnded(ViewGroup view) {
        if (view == this && controller != null) controller.resetWindow();
        if (view == this && pending != null && pending.motion() == Motion.FLING) abortAnimation();
    }

    void setOptedIn(boolean optedIn) {
        if (!optedIn) finish(false);
        this.optedIn = optedIn;
    }

    @Override
    public boolean dispatchTouchEvent(MotionEvent event) {
        int action = event.getActionMasked();
        if (action == MotionEvent.ACTION_DOWN || action == MotionEvent.ACTION_UP ||
                action == MotionEvent.ACTION_CANCEL) {
            touching = action == MotionEvent.ACTION_DOWN;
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
        super.fling(velocityY);
        catchingUp = false;
        pace = flingShift = 0;
        curveEnded = 0;
        frameTime = AnimationUtils.currentAnimationTimeMillis();
        tracked = scroller != null && optedIn && controller != null && !paging && snapInterval == 0 && !hasSnapOffsets;
        if (!tracked) return;
        // React Native ends an upward fling at the current top. Rows can still arrive above it.
        if (scroller.getFinalY() == 0 && getScrollY() > 0) {
            launch(getScrollY(), -scroller.getCurrVelocity(), Integer.MIN_VALUE);
        }
        flingStart = scroller.getStartY();
        flingEnd = scroller.getFinalY();
        flingOffset = getScrollY();
    }

    boolean inMotion() {
        return touching || followsFling();
    }

    private void launch(int y, float velocity, int top) {
        // A running scroller would add its own velocity.
        scroller.forceFinished(true);
        scroller.fling(getScrollX(), y, 0, (int) velocity, 0, 0, top, Integer.MAX_VALUE, 0, getHeight() / 2);
    }

    /** Springing back, a keyboard scroll or a React Native restart replaces the curve and uses the list's own offsets. */
    private boolean followsFling() {
        return tracked && !scroller.isFinished()
                && scroller.getStartY() == flingStart && scroller.getFinalY() == flingEnd;
    }

    @Override
    protected boolean overScrollBy(int dx, int dy, int x, int y, int rangeX, int rangeY,
                                   int overX, int overY, boolean touch) {
        // ScrollView subtracts the current offset from the scroller's. Corrections move only the offset.
        if (onCurve) {
            dy += flingShift;
            // Shrinking content can put the curve at or past the end. React Native would take an upward fling as
            // arriving there and stop it.
            if (flingEnd < flingStart) dy = Math.min(dy, Math.max(0, scrollEnd() - 1) - y);
            // A stalled proposal can now be several screens behind the original curve.
            long elapsed = Math.max(1, AnimationUtils.currentAnimationTimeMillis() - frameTime);
            if (!catchingUp) {
                pace = Math.max(pace, (float) Math.abs(dy) / elapsed);
            } else {
                // Even in a short list we can keep up with the fling's own speed. A dropped frame adds no distance.
                int limit = Math.max(1, (int) (pace * Math.min(elapsed, 20)));
                dy = Math.max(-limit, Math.min(dy, limit));
            }
        }
        return super.overScrollBy(dx, dy, x, y, rangeX, rangeY, overX, overY, touch);
    }

    @Override
    public int getOverScrollMode() {
        // ScrollView compares the scroller's own position with the edges, so it would stretch mid-list.
        return onCurve && (flingShift != 0 || catchingUp || waitsAtEdge(scroller.getCurrY())) ? OVER_SCROLL_NEVER : super.getOverScrollMode();
    }

    @Override
    public void computeScroll() {
        sawFlingOffset = false;
        input = Motion.FLING;
        onCurve = followsFling();
        // No correction undid the clamp, so the fling goes on from there.
        if (onCurve) flingShift += getScrollY() - flingOffset;
        try {
            super.computeScroll();
            // ScrollView skips overScrollBy if the raw curve happens to meet a corrected offset.
            // The curve's position in the shifted content can still be a full step away.
            if (onCurve && !sawFlingOffset && flingShift != 0 && getScrollY() == scroller.getCurrY()) {
                overScrollBy(0, 0, getScrollX(), getScrollY(), 0, scrollEnd(), 0, 0, false);
            }
            if (onCurve && catchingUp && scroller.isFinished()) scrollOn();
        } finally {
            input = null;
            onCurve = false;
            windowStep = false;
            flingOffset = getScrollY();
            frameTime = AnimationUtils.currentAnimationTimeMillis();
        }
        if (!sawFlingOffset && pending != null && pending.motion() == Motion.FLING) {
            finish(false);
        }
    }

    /** The curve can end while the list is still behind. Go on to where it would have left the list, but not for long. */
    private void scrollOn() {
        long now = AnimationUtils.currentAnimationTimeMillis();
        if (curveEnded == 0) curveEnded = now;
        if (now - curveEnded < FLING_TIMEOUT_MS && getScrollY() != edge(flingEnd + flingShift)) {
            scroller.forceFinished(false);
        } else {
            abortAnimation();
        }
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
        finish(false);
        catchingUp = false;
        super.abortAnimation();
    }

    @Override
    public void scrollBy(int dx, int dy) {
        // React Native uses scrollBy to reveal a focused child. The old fling would take it offscreen again.
        if (dy != 0 && followsFling()) {
            if (prepareCommand(getScrollX() + dx, getScrollY() + dy)) return;
            abortAnimation();
        }
        super.scrollBy(dx, dy);
    }

    @Override
    public void scrollTo(int x, int y) {
        int source = getScrollY();
        if (x != getScrollX() || y != source) {
            // Shorter content clamps the offset that a command is about to leave. The command still decides where to go.
            boolean commanded = pending != null && pending.motion() == Motion.COMMAND;
            finish(false);
            if (commanded) return;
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
        if (onCurve) {
            if (waitsAtEdge(y)) {
                y = edge(y);
                clampedY = false;
            } else if (reachEdge(x, y, clampedX, clampedY)) return;
        }
        if (input == null || clampedX || clampedY || !canPrepare(x, y)) {
            finish(false);
        } else if (holdOffset(x, y)) {
            // Let RN see the held frame as active without sending the same offset to JS again.
            windowStep = input == Motion.FLING && pending != null;
            return;
        }
        if (onCurve && y == scroller.getCurrY() + flingShift) catchingUp = false;
        try {
            if (clampedX || clampedY) super.onOverScrolled(x, y, clampedX, clampedY);
            else moveTo(x, y);
        } finally {
            windowStep = false;
        }
    }

    private int scrollEnd() {
        return getChildCount() == 0 ? 0 : Math.max(0, getChildAt(0).getHeight() - getHeight());
    }

    private int edge(int y) {
        return Math.max(0, Math.min(y, scrollEnd()));
    }

    /** The last step before an edge also waits for its rows. */
    private boolean waitsAtEdge(int y) {
        int edge = edge(y);
        return edge != y && canPrepare(getScrollX(), edge)
                && (pending != null || !controller.coversBoth(this, getScrollY(), edge));
    }

    /** At a real edge the stock bounce takes over, in the list's own offsets. */
    private boolean reachEdge(int x, int y, boolean clampedX, boolean clampedY) {
        int end = scrollEnd();
        boolean top = y < 0, stock = flingShift == 0 && !catchingUp;
        // An unshifted curve needs help only past the top, where it has no bound.
        if (stock ? !top || clampedY : !top && y <= end) return false;
        finish(false);
        float velocity = (top ? -1 : 1) * scroller.getCurrVelocity();
        int from = stock ? scroller.getCurrY() : top ? 0 : end;
        super.onOverScrolled(x, stock ? y : from, clampedX, !stock);
        // From an edge, the next frame passes it and stretches with this velocity.
        if (stock || (int) velocity != 0) launch(from, velocity, 0);
        return true;
    }

    private void moveTo(int x, int y) {
        float velocity = onCurve ? scroller.getCurrVelocity() : 0;
        super.onOverScrolled(x, y, false, false);
        // React Native ends a fling that lands exactly on the end, before it can stretch.
        if ((int) velocity != 0 && y > 0 && y == scrollEnd()) launch(y, velocity, 0);
    }

    private boolean canPrepare(int x, int y) {
        return optedIn && controller != null && !bypass && getScrollEnabled()
                && !paging && snapInterval == 0 && !hasSnapOffsets && !getRemoveClippedSubviews()
                && !hasNestedScrollingParent() && x == getScrollX()
                && getPaddingTop() == 0 && getPaddingBottom() == 0
                && y != getScrollY() && y >= 0 && getChildCount() == 1
                && y <= scrollEnd();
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
                controller.filled = false;
                if (input == Motion.FLING) {
                    abortAnimation();
                    return true;
                }
                bypass = true;
                finish(false);
                return false;
            }
            if (!applyCoveredOffset() && onCurve && SystemClock.uptimeMillis() - askedAt >= RETRY_MS) requestRows();
            return true;
        }
        return prepare(x, y, input);
    }

    @Override
    public void scrollToPreservingMomentum(int x, int y) {
        // A correction for the source anchor would overwrite the command at its destination.
        if (pending != null && pending.motion() == Motion.COMMAND) return;
        // React Native restarts the fling, which adds distance each time. Keep the original curve.
        if (!followsFling()) {
            super.scrollToPreservingMomentum(x, y);
            return;
        }
        finish(false);
        // React Native clamps to shorter content before it corrects the anchor. Correct the offset from before that.
        super.scrollTo(x, y + flingOffset - getScrollY());
        flingShift += getScrollY() - flingOffset;
        flingOffset = getScrollY();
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
        if (motion == Motion.FLING && onCurve && controller.coveredTarget != source) {
            moveTo(x, controller.coveredTarget);
            source = getScrollY();
        }
        pending = new Request(motion, x, source, y, getWidth(), getHeight(),
                SystemClock.uptimeMillis() + (motion == Motion.COMMAND ? 48 : motion == Motion.FLING ? HOLD_TIMEOUT_MS : PREPARE_TIMEOUT_MS));
        catchingUp = onCurve;
        requestRows();
        postInvalidateOnAnimation();
        return true;
    }

    private void requestRows() {
        int source = pending.source(), y = pending.target(), request = y;
        askedAt = SystemClock.uptimeMillis();
        if (onCurve) {
            // While behind, one step is not enough. Ask for the rows where the fling is now, within a screen.
            int reach = Math.max(getHeight() - 1, Math.abs(y - source));
            int behind = edge(scroller.getCurrY() + flingShift + (int) (Math.signum(y - source) * Math.min(pace, scroller.getCurrVelocity() / 1000) * 40)) - source;
            request = source + Math.max(-reach, Math.min(behind, reach));
        }
        requestedWindow = pending.motion() == Motion.FLING && onCurve && controller.drawDistance > 0;
        if (requestedWindow) controller.extend(this, source, request, pace);
        else controller.prepare(this, request, source);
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
        int target = request.target();
        if (request.motion() != Motion.COMMAND) moveTo(request.x(), target);
        finish(getScrollY() == target);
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
        if (!requestedWindow) controller.finish(this, request.target(), getScrollY(), landed);
        requestedWindow = false;
    }
}
