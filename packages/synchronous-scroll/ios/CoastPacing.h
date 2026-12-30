#pragma once

#ifdef __cplusplus
#include <algorithm>
#include <cmath>

namespace legendlist {
// UIKit keeps its own clock while a render is pending. Only pace the distance
// left over from earlier proposals, never a fresh, fully covered step.
struct CoastPacing {
    double proposal = 0;
    double peakStep = 0;
    double frame = 0;
    double lastTick = 0;
    double frontier = 0;
    double sampledAt = 0;
    double supply = 0;
    bool behind = false;

    void begin(double y, double refreshRate) {
        *this = {};
        proposal = y;
        frame = 1.0 / std::max(1., refreshRate);
    }

    void propose(double y, double next, double now) {
        if ((next - y) * (proposal - y) < 0) begin(y, 1 / frame);
        const double dt = now - lastTick;
        if (dt >= .005 && dt <= .035) frame += .2 * (dt - frame);
        lastTick = now;
        behind = std::abs(proposal - y) > 1 && (proposal - y) * (next - y) > 0;
        peakStep = std::max(peakStep, std::abs(next - proposal));
        proposal = next;
    }

    void translate(double delta) {
        proposal += delta;
        frontier += delta;
    }

    double budget(double y, double target, double edge, double now) {
        const double direction = target > y ? 1 : -1;
        const double growth = (edge - frontier) * direction;
        if (!sampledAt || growth > 2) {
            if (sampledAt) {
                const double dt = std::max(now - sampledAt, frame);
                const double weight = supply ? -std::expm1(-dt / .08) : 1;
                supply += weight * (growth / dt - supply);
            }
            sampledAt = now;
            frontier = edge;
        }
        if (!behind || !supply) return peakStep;
        // Reserve some of the measured throughput for variance between commits,
        // drawing down spare mounted space over several frames.
        const double ahead = std::max(0., (edge - y) * direction);
        return std::max(1., std::min(peakStep, .85 * supply * frame + .25 * ahead));
    }
};
}
#endif
