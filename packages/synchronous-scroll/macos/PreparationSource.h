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

    bool update(NSRect nextBounds, NSRect nextViewport, CGFloat nextBottom) {
        if (NSEqualRects(bounds, nextBounds) && NSEqualRects(viewport, nextViewport)) return true;

        // MVCP can move the tail while the scroller is waiting for destination rows.
        CGFloat dy = NSMinY(nextBounds) - NSMinY(bounds);
        if (!scroller || documentBottom == nextBottom ||
            std::abs(documentBottom - NSMaxY(viewport)) > coverageTolerance ||
            std::abs(nextBottom - NSMaxY(nextViewport)) > coverageTolerance ||
            !NSEqualRects(NSOffsetRect(bounds, 0, dy), nextBounds) ||
            !NSEqualRects(NSOffsetRect(viewport, 0, dy), nextViewport)) return false;

        bounds = nextBounds;
        viewport = nextViewport;
        documentBottom = nextBottom;
        return true;
    }
};
}
#endif
