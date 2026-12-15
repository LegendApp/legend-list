#pragma once

#ifdef __cplusplus
#import <AppKit/AppKit.h>
#include <cmath>

namespace legendlist {
constexpr CGFloat coverageTolerance = 1;

struct PreparationSource {
    NSRect bounds;
    NSRect viewport;
    CGFloat documentBottom;
    bool scroller;
    CGFloat anchorY = NAN;

    bool update(NSRect nextBounds, NSRect nextViewport, CGFloat nextBottom, CGFloat nextAnchorY = NAN) {
        if (NSEqualRects(bounds, nextBounds) && NSEqualRects(viewport, nextViewport)) return true;

        // Rows measured below the anchor change document height without moving the viewport.
        // Fall back to document growth only when the scroll adjust view is unavailable.
        CGFloat dy = NSMinY(nextBounds) - NSMinY(bounds);
        CGFloat adjustment = std::isfinite(anchorY) ? nextAnchorY - anchorY : nextBottom - documentBottom;
        if (!scroller || !std::isfinite(adjustment) || adjustment == 0 ||
            std::abs(dy - adjustment) > coverageTolerance ||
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
