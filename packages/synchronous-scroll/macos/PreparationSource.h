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

        // Measuring rows above an anchor shifts the viewport and document bottom together.
        CGFloat dy = NSMinY(nextBounds) - NSMinY(bounds);
        CGFloat growth = nextBottom - documentBottom;
        if (!scroller || growth == 0 || std::abs(dy - growth) > coverageTolerance ||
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
