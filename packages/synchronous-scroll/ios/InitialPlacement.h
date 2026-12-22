#pragma once

#include <cmath>
#include <vector>
#include <optional>

namespace legendlist {

// The prefix may still be estimated. Only the measured suffix determines what
// appears above the bottom padding. A partial suffix must fill the entire host.
inline std::optional<double> initialSuffixTop(double height, double content, double bottom,
                                              double header, double footer, int count,
                                              const std::vector<double> &sizes) {
    if (!(height > 0 && content > height && bottom >= 0 && header >= 0 && footer >= 0 &&
          count > 0 && !sizes.empty() && sizes.size() <= static_cast<size_t>(count))) return {};
    double top = content - bottom - footer;
    if (!(top > content - height)) return {};
    for (double size : sizes) {
        if (!(size > 0)) return {};
        top -= size;
    }
    if (!(top >= header && top <= content - height)) return {};
    return top;
}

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
