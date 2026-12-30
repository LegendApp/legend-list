#pragma once

#ifdef __cplusplus

#include <cmath>
#include <cstdlib>
#include <vector>

namespace legendlist {
constexpr double coverageTolerance = 1;

struct Row {
    double y;
    double end;
    long index;
    long tag;
};

// Slot order can differ from both index and screen order during recycling.
// Keep intervening rows visible to the coverage check, including zero-height rows.
inline void orderRows(std::vector<Row> &rows) {
    if (rows.size() < 2) return;
    std::qsort(rows.data(), rows.size(), sizeof(Row), [](const void *lhs, const void *rhs) {
        const auto &a = *static_cast<const Row *>(lhs);
        const auto &b = *static_cast<const Row *>(rhs);
        if (a.y != b.y) return a.y < b.y ? -1 : 1;
        return (a.index > b.index) - (a.index < b.index);
    });
}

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
    const double start = position;
    bool covered = false;
    const Row *previous = nullptr;
    for (const Row &row : rows) {
        // Rows are ordered by top. Even a row spanning the viewport can overlap the next one
        // while Fabric is committing a new measurement. Check until the last visible seam.
        if (covered && row.y >= end) break;
        if (row.y == row.end) {
            if (previous && row.index == previous->index + 1 && withinRowRounding(position, std::fabs(row.y - position))) {
                previous = &row;
            }
            continue;
        }
        if (row.end <= start) continue;
        if (previous && row.index != previous->index + 1) return false;
        if (scale > 0 && previous) {
            // Distinct Fabric layouts can differ by roundoff at the same interior pixel.
            if (std::fabs(row.y - position) * scale > 1.0 / 1024 ||
                std::round(row.y * scale) != std::round(position * scale)) return false;
        } else if (previous ? !withinRowRounding(position, std::fabs(row.y - position))
                            : row.y > position + (exactEdges ? 0 : tolerance)) {
            return false;
        }
        covered = row.end >= end - (exactEdges ? 0 : tolerance);
        position = row.end;
        previous = &row;
    }
    return covered;
}

// Keep the newly exposed bottom edge on the last prepared row. Only move back
// within the added height, and verify that the new top is mounted as well.
inline double resizedJumpStart(const std::vector<Row> &rows, double start, double oldHeight, double height, double scale) {
    if (height <= oldHeight || oldHeight <= 0 || scale <= 0) return start;
    for (auto it = rows.rbegin(); it != rows.rend(); ++it) {
        const Row &row = *it;
        if (row.y >= start + height || row.y == row.end) continue;
        if (row.end < start + oldHeight || row.end >= start + height) return start;
        const double candidate = std::floor((row.end - height) * scale) / scale;
        if (candidate >= start - (height - oldHeight) &&
            coversRows(rows, candidate, candidate + height, 0, true)) return candidate;
        return start;
    }
    return start;
}
}
#endif
