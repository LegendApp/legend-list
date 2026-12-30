#include "../../packages/synchronous-scroll/ios/CoastPacing.h"
#include "../../packages/synchronous-scroll/ios/CoastTranslation.h"
#include "../../packages/synchronous-scroll/ios/InitialPlacement.h"
#include "../../packages/synchronous-scroll/ios/RowCoverage.h"
#include <cassert>

static void testRecycledRowOrder() {
    using legendlist::coversRows;
    using legendlist::orderRows;
    // A distant row is still mounted. The empty row shares its top with the next row.
    std::vector<legendlist::Row> rows{
        {160, 240, 13, 1}, {80, 160, 12, 2}, {80000, 80080, 1000, 3}, {0, 80, 10, 4}, {80, 80, 11, 5}};
    orderRows(rows);
    assert(rows[0].tag == 4 && rows[1].tag == 5 && rows.back().index == 1000);
    assert(coversRows(rows, 0, 240, 3, true));
    assert(!coversRows(rows, 160, 80080, 0, false));

    // Following only consecutive indices would overlook the stale slot in the middle.
    rows.push_back({81, 161, 80, 6});
    orderRows(rows);
    assert(!coversRows(rows, 0, 240, 0, false));
}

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

    // A newly recycled row can grow past its estimated end before its neighbour moves.
    assert(!coversRows({{0, 140, 0, 1}, {100, 200, 1, 2}}, 50, 150, 0, false));
    assert(!coversRows({{0, 180, 0, 1}, {100, 200, 1, 2}}, 50, 150, 0, true));
    assert(!coversRows({{0, 140, 0, 1}, {100, 110, 1, 2}, {140, 200, 2, 3}}, 50, 150, 0, false));
    assert(coversRows({{0, 180, 0, 1}, {100, 200, 1, 2}}, 0, 100, 0, true));
    assert(coversRows({{0, 101, 0, 1}, {100, 200, 1, 2}}, 50, 150, 0, true));
    assert(coversRows({{0, 100, 0, 1}, {100, 200, 1, 2}}, 50, 150, 0, true));

    // A provisional row fully inside another must not be skipped, even with matching outer indices.
    assert(!coversRows({{0, 140, 0, 1}, {100, 110, 9, 2}, {140, 200, 1, 3}}, 50, 150, 0, true));
    assert(coversRows({{0, 140, 0, 1}, {100, 200, 1, 2}}, 140, 200, 0, true));
    assert(!coversRows({{0, 140, 0, 1}, {100, 200, 1, 2}}, 110, 120, 3, false));

    // At ordinary offsets, retain the one-point tolerance.
    assert(!coversRows({{0, 98.5, 0, 1}, {100, 200, 1, 2}}, 50, 150, 0, false));
    assert(coversRows({{0, 99, 0, 1}, {100, 200, 1, 2}}, 50, 150, 0, true));
}

static void testAnimatedJumpResize() {
    using legendlist::coversRows;
    std::vector<legendlist::Row> rows;
    auto append = [&](long i) { rows.push_back({72.0 + i * 72, 144.0 + i * 72, i, i}); };
    for (long i = 0; i <= 24; ++i) append(i);

    // The toolbar collapses between the instant jump and the first animated step.
    constexpr double start = 3024 - 3 * 600;
    assert(coversRows(rows, start, start + 600, 0, false));
    assert(!coversRows(rows, start, start + 664, 0, false));
    assert(!coversRows(rows, 1232, 1232 + 664, 0, false));
    using legendlist::resizedJumpStart;
    // The real mounted edge is one point beyond the nominal fixed row.
    rows.back().end = 1873;
    assert(resizedJumpStart(rows, start, 600, 664, 3) == 1209);
    assert(resizedJumpStart(rows, start, 600, 600, 3) == start);
    assert(resizedJumpStart(rows, start, 600, 640, 3) == start);
    assert(resizedJumpStart(rows, start, 600, 580, 3) == start);
    rows.back().end = 1872.9;
    assert(resizedJumpStart(rows, start, 600, 664, 2) == 1208.5);
    rows.back().end = 1872;
    // A distant retained row cannot bridge a gap at the new top.
    auto sparse = rows;
    sparse.erase(sparse.begin() + 15);
    assert(resizedJumpStart(sparse, start, 600, 664, 3) == start);
    append(25);
    assert(resizedJumpStart(rows, start, 600, 664, 3) == start);
    assert(coversRows(rows, 1232, 1232 + 664, 0, false));
}

static void testInitialPlacement() {
    using legendlist::atInitialTarget;
    using legendlist::initialTarget;
    assert(initialTarget(500, 658, 7910, 658, 7910, false) == 500);
    assert(!atInitialTarget(499, 500));
    assert(!atInitialTarget(501, 500));
    assert(atInitialTarget(500.33, 500));
    // The host shrinks while the initial end is still being placed.
    assert(initialTarget(7252, 658, 7910, 610, 7910, true) == 7300);
    assert(!initialTarget(7252, 658, 7910, 610, 7910, false));
    assert(!initialTarget(7252, 658, 7910, 610, 7869, true));
    assert(!initialTarget(7252, 658, 7910, 300, 7910, true));
    assert(!initialTarget(500, 658, 7910, 610, 7910, true));
    assert(!initialTarget(7252, 658, 7910, 700, 7910, true));
}

int main() {
    testAnimatedJumpResize();
    testInitialPlacement();
    testRecycledRowOrder();
    testRowCoverage();
    using legendlist::matchesCoastTranslation;
    for (double sign : {-1., 1.}) {
        legendlist::CoastPacing pace;
        pace.begin(0, 60);
        pace.propose(0, sign * 340, 1);
        assert(!pace.behind);
        assert(pace.budget(0, sign * 340, sign * 400, 1) == 340);
        // After a stalled frame, allow progressively larger moves as rows arrive.
        pace.propose(0, sign * 670, 1 + 1. / 60);
        assert(pace.behind);
        double slow = pace.budget(0, sign * 670, sign * 450, 1.05);
        assert(slow > 0 && slow < 340);
        double fast = pace.budget(0, sign * 670, sign * 850, 1.07);
        assert(fast > slow && fast <= 340);
        // A coordinate correction does not consume momentum or add throughput.
        double supply = pace.supply;
        pace.translate(300);
        pace.budget(300, 300 + sign * 670, 300 + sign * 850, 1.08);
        assert(pace.supply == supply);
        pace.propose(300 + sign * 670, 300 + sign * 980, 1.09);
        assert(!pace.behind);
        pace.propose(300 + sign * 670, 300 + sign * 600, 1.10);
        assert(!pace.behind && !pace.supply);
        pace.begin(10, 120);
        assert(pace.frame == 1. / 120 && !pace.peakStep && !pace.behind);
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
