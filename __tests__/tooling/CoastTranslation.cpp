#include "../../packages/synchronous-scroll/ios/CoastTranslation.h"
#include <cassert>

int main() {
    using legendlist::matchesCoastTranslation;
    // App A: Fabric moved both edges 52 pixels. UIKit offset and content height moved 53.
    auto matches = [](double bottom, double delta, double extent) {
        return matchesCoastTranslation(1910, 5927.0 / 3, 5678.0 / 3, bottom, delta, extent, std::nullopt, 3);
    };
    const double bottom = 5875.0 / 3;
    const double delta = -53.0 / 3;
    assert(matches(bottom, delta, -17.668));
    assert(!matches(bottom, delta, 0));
    assert(!matches(bottom, delta, -52.0 / 3));
    assert(!matches(bottom, -18, -18));
    assert(!matches(bottom + 1, delta, delta));
    assert(!matches(bottom, -delta, -delta));
    assert(matchesCoastTranslation(0, 100, 10, 110, 10.5, 10.5, std::nullopt, 2));
    assert(matchesCoastTranslation(0, 100, 10, 110, 10.5, 0, 10.1, 2));
}
