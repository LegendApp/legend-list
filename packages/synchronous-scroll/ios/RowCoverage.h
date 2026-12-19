#pragma once

#ifdef __cplusplus

#include <cmath>
#include <vector>

namespace legendlist {
constexpr double coverageTolerance = 1;

struct Row {
    double y;
    double end;
    long index;
    long tag;
};

// Fabric positions adjacent rows independently using float coordinates. Above 2^24
// points their shared edge can differ by one float step even after both rows mount.
inline double rowPositionStep(double edge) {
    const float point = static_cast<float>(edge);
    return std::nextafter(point, INFINITY) - point;
}

inline bool withinRowRounding(double edge, double gap) {
    return gap <= coverageTolerance || gap <= rowPositionStep(edge);
}

inline double insetCoastTarget(double target, double source, double scale) {
    const double step = rowPositionStep(target);
    return target - std::copysign(step > coverageTolerance ? step : 1 / scale, target - source);
}

inline bool coversRows(const std::vector<Row> &rows, double position, double end, double scale, bool exactEdges) {
    const double tolerance = scale > 0 ? 0 : coverageTolerance;
    const Row *previous = nullptr;
    for (const Row &row : rows) {
        if (row.y == row.end) {
            if (previous && row.index == previous->index + 1 && withinRowRounding(position, std::fabs(row.y - position))) {
                previous = &row;
            }
            continue;
        }
        if (row.end <= position) continue;
        if (previous && row.index != previous->index + 1) return false;
        if (scale > 0 && previous) {
            // Distinct Fabric layouts can differ by roundoff at the same interior pixel.
            if (std::fabs(row.y - position) * scale > 1.0 / 1024 ||
                std::round(row.y * scale) != std::round(position * scale)) return false;
        } else if (previous ? !withinRowRounding(position, row.y - position)
                            : row.y > position + (exactEdges ? 0 : tolerance)) {
            return false;
        }
        if (row.end >= end - (exactEdges ? 0 : tolerance)) return true;
        position = row.end;
        previous = &row;
    }
    return false;
}
}
#endif
