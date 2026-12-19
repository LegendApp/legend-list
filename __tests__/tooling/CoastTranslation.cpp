#include "../../packages/synchronous-scroll/ios/CoastTranslation.h"
#include "../../packages/synchronous-scroll/ios/RowCoverage.h"
#include <cassert>

static void testRowCoverage() {
    using legendlist::coversRows;
    // The 100k chat: adjacent mounted rows have independently rounded tops and heights.
    std::vector<legendlist::Row> rows{{19522800, 19523014 + 2.0 / 3, 99989, 1}, {19523016, 19523300, 99990, 2}};
    assert(coversRows(rows, 19522845, 19523200, 0, true));
    assert(coversRows(rows, 19522845, 19523200, 0, false));
    assert(!coversRows(rows, 19522845, 19523200, 3, false));
    assert(!coversRows(rows, 19522799.5, 19523200, 0, true));
    assert(!coversRows(rows, 19522845, 19523300.5, 0, true));
    // A one-pixel retry can still be inside the seam. Only land with exact viewport edges.
    const double target = 19523015;
    assert(!coversRows(rows, target, target + 100, 0, true));
    for (double source : {19522900., 19523100.}) {
        const double retry = legendlist::insetCoastTarget(target, source, 3);
        assert(coversRows(rows, retry, retry + 100, 0, true));
    }
    assert(legendlist::insetCoastTarget(200, 100, 2) == 199.5);
    rows[1].index++;
    assert(!coversRows(rows, 19522845, 19523200, 0, false));
    rows[1].index--;
    rows[1].y += 2;
    assert(!coversRows(rows, 19522845, 19523200, 0, false));

    // At ordinary offsets, retain the one-point tolerance.
    assert(!coversRows({{0, 98.5, 0, 1}, {100, 200, 1, 2}}, 50, 150, 0, false));
    assert(coversRows({{0, 99, 0, 1}, {100, 200, 1, 2}}, 50, 150, 0, true));
}

int main() {
    testRowCoverage();
    using legendlist::matchesCoastTranslation;
    using legendlist::coastTakeoverVelocity;
    const double decay = -std::log(.998);
    // UIKit projected 11,729 points left after a series of swipes at 10.682 pt/ms.
    for (double sign : {-1., 1.}) {
        const double velocity = sign * 10.682;
        const double remaining = sign * 11729;
        assert(std::abs(coastTakeoverVelocity(velocity, remaining, decay, false) / decay - remaining) < .001);
        assert(coastTakeoverVelocity(velocity, remaining, decay, true) == velocity);
        assert(coastTakeoverVelocity(velocity, sign * 250, decay, true) == sign * 250 * decay);
        assert(coastTakeoverVelocity(velocity, sign * 250, decay, false) == sign * 250 * decay);
    }

    double deadline = 0;
    assert(legendlist::waitForCoastLayout(deadline, 1, .12));
    assert(legendlist::waitForCoastLayout(deadline, 1.10, .12));
    assert(!legendlist::waitForCoastLayout(deadline, 1.13, .12));

    // App A: Fabric moved both edges 52 pixels. UIKit offset and content height moved 53.
    auto matches = [](double bottom, double delta, double extent) {
        return matchesCoastTranslation(1910, 5927.0 / 3, 5678.0 / 3, bottom, delta, extent, std::nullopt, 3);
    };
    const double bottom = 5875.0 / 3;
    const double delta = -53.0 / 3;
    assert(matches(bottom, delta, -17.668));
    assert(!matches(bottom, delta, 0));
    assert(!matches(bottom, delta, -51.0 / 3));
    // App A: three corrections moved UIKit 539 pixels, but both row edges and the extent moved 538.
    assert(matchesCoastTranslation(29188, 29209, 29008.666, 29029.666, -539.0 / 3, -179.336, std::nullopt, 3));
    assert(matches(bottom, delta, -52.0 / 3));
    assert(!matches(bottom, -18, -18));
    assert(!matches(bottom + 1, delta, delta));
    assert(!matches(bottom, -delta, -delta));
    assert(matchesCoastTranslation(0, 100, 10, 110, 10.5, 10.5, std::nullopt, 2));
    assert(matchesCoastTranslation(0, 100, 10, 110, 10.5, 0, 10.1, 2));
}
