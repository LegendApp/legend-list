#pragma once

#include <cmath>
#include <optional>

namespace legendlist {

// Compare the issued destination with the geometry that actually mounted.
// Only a small viewport shrink can change an explicitly followed end.
inline std::optional<double> initialTarget(double offset, double height, double content,
                                           double mountedHeight, double mountedContent, bool follow) {
    if (!(height > 0 && mountedHeight > 0 && std::abs(content - mountedContent) < 1)) return {};
    const double shrink = height - mountedHeight;
    if (std::abs(shrink) < 1) return offset;
    if (follow && shrink > 0 && shrink <= height * .25 && std::abs(offset + height - content) < 1)
        return mountedContent - mountedHeight;
    return {};
}

inline bool atInitialTarget(double actual, double target) {
    return std::abs(actual - target) < 1;
}

}
