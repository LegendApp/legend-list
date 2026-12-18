#pragma once

#ifdef __cplusplus

#include <algorithm>
#include <cmath>
#include <optional>

namespace legendlist {
inline double coastTakeoverVelocity(double velocity, double remaining, double decay, bool snapping) {
    // Repeated swipes amplify UIKit’s projected distance without increasing the release velocity.
    // A snap target instead specifies alignment, so keep the original speed limit.
    if (!snapping) return remaining * decay;
    return std::copysign(std::min(std::abs(velocity), std::abs(remaining) * decay), velocity);
}

inline bool waitForCoastLayout(double &deadline, double now, double timeout) {
    if (!deadline) deadline = now + timeout;
    return now < deadline;
}

inline bool matchesCoastTranslation(double oldTop, double oldBottom, double top, double bottom, double delta,
                                    double extentDelta, std::optional<double> unroundedDelta, double scale) {
    const double topShift = top - oldTop;
    const double bottomShift = bottom - oldBottom;
    const double edgeTolerance = 1 / scale / 1024;
    const double direction = delta > 0 ? 1 : -1;
    if (std::abs(topShift - bottomShift) > edgeTolerance ||
        topShift * direction <= edgeTolerance || bottomShift * direction <= edgeTolerance) return false;

    const double topPixels = std::round(top * scale) - std::round(oldTop * scale);
    const double bottomPixels = std::round(bottom * scale) - std::round(oldBottom * scale);
    const double appliedPixels = std::round(delta * scale);
    if (topPixels != bottomPixels || topPixels * direction <= 0 || std::abs(topPixels - appliedPixels) > 1) return false;

    const double extentPixels = std::round(extentDelta * scale);
    // UIKit may have rounded several corrections separately. The extent can confirm either translation.
    return extentPixels == appliedPixels || extentPixels == topPixels ||
        (unroundedDelta && std::abs(topShift - *unroundedDelta) < 0.5 / scale &&
         std::abs(bottomShift - *unroundedDelta) < 0.5 / scale);
}
}
#endif
