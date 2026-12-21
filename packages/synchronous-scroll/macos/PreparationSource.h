#pragma once

#ifdef __cplusplus
#import <AppKit/AppKit.h>
#include <algorithm>
#include <cmath>
#include <optional>
#include <vector>

namespace legendlist {
constexpr CGFloat coverageTolerance = 1;

inline bool isWheelProposal(NSTimeInterval age, CGFloat deltaY, CGFloat offsetChange) {
    return age >= 0 && age <= 0.10 && deltaY * offsetChange < 0;
}

struct ThumbDrag {
    bool active = false;
    NSUInteger revision = 0;

    bool setActive(bool dragging) {
        if (active == dragging) return false;
        active = dragging;
        ++revision;
        return true;
    }
};

// AppKit repeats the knob fraction on mouse-up, even if measuring rows
// has changed the document height since the last drag landed.
struct ScrollerRelease {
    double fraction = 0;
    NSPoint pointer = {};
    bool tracking = false;
    bool landed = false;
    std::optional<NSPoint> queued;

    void queue(NSPoint point, NSPoint preparing) {
        if (NSEqualPoints(point, preparing)) queued.reset();
        else queued = point;
    }

    // Row measurements can move the end while its paint is pending. A queued
    // drag point belongs to the next preparation, not the one in flight.
    bool retargetEnd(NSClipView *clip, NSRect &target) const {
        if (fraction != 1 || queued) return false;
        NSRect end = target;
        end.origin.y = NSMaxY(clip.documentView.frame) - NSHeight(end);
        end = [clip constrainBoundsRect:end];
        if (NSEqualRects(end, target)) return false;
        target = end;
        return true;
    }

    bool action(NSEventType type, NSPoint location, double value) {
        const bool duplicate = type == NSEventTypeLeftMouseUp && landed && tracking &&
            std::abs(location.y - pointer.y) < 1e-6 && std::abs(value - fraction) < 1e-12;
        tracking = type == NSEventTypeLeftMouseDragged;
        if (!tracking) queued.reset();
        landed = false;
        pointer = location;
        fraction = value;
        return duplicate && value != 1;
    }
};

struct Row {
    CGFloat start;
    CGFloat end;
    NSInteger index;
};

inline bool hasRowCoverage(NSRect viewport, std::vector<Row> &rows, bool scrollerSource) {
    // An anchor correction can expose a strip at either edge. Keep the remaining rows
    // on screen while preparing the jump. Destinations and wheel input need full coverage.
    if (NSIsEmptyRect(viewport)) return false;
    if (scrollerSource) {
        return std::any_of(rows.begin(), rows.end(), [&](const Row &row) {
            return row.start < NSMaxY(viewport) && row.end > NSMinY(viewport);
        });
    }
    std::sort(rows.begin(), rows.end(), [](const Row &a, const Row &b) {
        return a.start < b.start || (a.start == b.start && a.index < b.index);
    });

    CGFloat position = NSMinY(viewport);
    const Row *previous = nullptr;
    for (const Row &row : rows) {
        if (row.end <= position) continue;
        if (row.start > position + coverageTolerance || (previous && row.index != previous->index + 1)) return false;
        if (row.end >= NSMaxY(viewport) - coverageTolerance) return true;
        position = row.end;
        previous = &row;
    }
    return false;
}

// Keep a scrollbar request for the final viewport the same distance from the end
// when measuring its rows changes the document height before AppKit can land.
struct ScrollbarTarget {
    CGFloat remaining = NAN;

    void reset(NSRect viewport, CGFloat bottom, bool scroller) {
        const CGFloat gap = bottom - NSMaxY(viewport);
        remaining = scroller && gap >= -coverageTolerance && gap < NSHeight(viewport) ? std::max<CGFloat>(0, gap) : NAN;
    }

    CGFloat adjustment(NSRect viewport, CGFloat bottom) const {
        return std::isfinite(remaining) ? bottom - NSMaxY(viewport) - remaining : 0;
    }
};

struct PendingMount {
    NSUInteger revision = 0;
    bool pending = false;
    bool extended = false;

    enum class Timeout { Retry, WaitForPaint, Cancel };

    Timeout scrollbarTimeout() {
        if (extended) return Timeout::Cancel;
        extended = true;
        return pending ? Timeout::WaitForPaint : Timeout::Retry;
    }

    NSUInteger begin() {
        pending = true;
        return ++revision;
    }

    bool complete(NSUInteger mounted) {
        if (!pending || mounted != revision) return false;
        pending = false;
        return true;
    }
};

struct PreparationSource {
    NSRect bounds;
    NSRect viewport;
    CGFloat documentBottom;
    bool scroller;
    CGFloat anchorY = NAN;

    bool updateForProposal(const PreparationSource &next) {
        return scroller == next.scroller && update(next.bounds, next.viewport, next.documentBottom, next.anchorY);
    }

    bool update(NSRect nextBounds, NSRect nextViewport, CGFloat nextBottom, CGFloat nextAnchorY = NAN) {
        if (NSEqualRects(bounds, nextBounds) && NSEqualRects(viewport, nextViewport)) return true;

        // Rows measured below the anchor change document height without moving the viewport.
        // Fall back to document growth only when the scroll adjust view is unavailable.
        CGFloat dy = NSMinY(nextBounds) - NSMinY(bounds);
        CGFloat adjustment = std::isfinite(anchorY) ? nextAnchorY - anchorY : nextBottom - documentBottom;
        const bool anchored = std::isfinite(adjustment) && adjustment != 0 && std::abs(dy - adjustment) <= coverageTolerance;
        // AppKit clamps the source if measurements put its bottom beyond the document.
        const bool clamped = NSMaxY(viewport) > nextBottom && std::abs(NSMaxY(nextViewport) - nextBottom) <= coverageTolerance;
        if (!scroller || (!anchored && !clamped) ||
            !NSEqualRects(NSOffsetRect(bounds, 0, dy), nextBounds) ||
            !NSEqualRects(NSOffsetRect(viewport, 0, dy), nextViewport)) return false;

        bounds = nextBounds;
        viewport = nextViewport;
        documentBottom = nextBottom;
        anchorY = nextAnchorY;
        return true;
    }
};
}
#endif
