#import "../../packages/synchronous-scroll/macos/PreparationSource.h"
#include <cassert>

static void testChangingEnd() {
    @autoreleasepool {
        NSClipView *clip = [[NSClipView alloc] initWithFrame:NSMakeRect(0, 0, 600, 700)];
        NSView *document = [[NSView alloc] initWithFrame:NSMakeRect(0, 0, 600, 24000)];
        clip.documentView = document;
        NSRect target = NSMakeRect(0, 23300, 600, 700);
        legendlist::ScrollerRelease release;
        NSPoint pointer = NSMakePoint(590, 6);

        release.action(NSEventTypeLeftMouseDragged, pointer, 1);
        release.landed = true;
        // The last 24 rows measure 180 points instead of the estimated 60.
        document.frame = NSMakeRect(0, 0, 600, 26880);
        assert(!release.action(NSEventTypeLeftMouseUp, pointer, 1));
        assert(release.retargetEnd(clip, target));
        assert(NSMaxY(target) == 26880);
        assert(!release.retargetEnd(clip, target));

        document.frame = NSMakeRect(0, 0, 600, 27100);
        assert(release.retargetEnd(clip, target));
        assert(NSMaxY(target) == 27100);

        release.queue(NSMakePoint(0, 27900), target.origin);
        document.frame = NSMakeRect(0, 0, 600, 28600);
        assert(!release.retargetEnd(clip, target));
        release.action(NSEventTypeLeftMouseDragged, pointer, .999);
        release.landed = true;
        assert(release.action(NSEventTypeLeftMouseUp, pointer, .999));
        assert(!release.retargetEnd(clip, target));
        assert(NSMaxY(target) == 27100);
    }
}

int main() {
    testChangingEnd();
    assert(legendlist::isWheelProposal(0, -135, 135));
    assert(legendlist::isWheelProposal(0.016, 135, -20));
    assert(!legendlist::isWheelProposal(0.11, -135, 135));
    assert(!legendlist::isWheelProposal(0, 135, 135));
    assert(!legendlist::isWheelProposal(0, 0, 135));

    const NSRect firstViewport = NSMakeRect(0, 0, 866, 796);
    const NSRect rowLayer = NSMakeRect(0, 81, 866, 5000);
    std::vector<legendlist::Row> startRows{{81, 114, 0}, {114, 796, 1}};
    assert(!legendlist::hasRowCoverage(firstViewport, startRows, false));
    assert(legendlist::hasRowCoverage(NSIntersectionRect(firstViewport, rowLayer), startRows, false));
    startRows.back().start += 2;
    assert(!legendlist::hasRowCoverage(NSIntersectionRect(firstViewport, rowLayer), startRows, false));

    legendlist::ScrollbarTarget target;
    const auto last = NSMakeRect(0, 732350, 866, 796);
    target.reset(last, 733146, true);
    assert(target.adjustment(last, 732093) == -1053);
    const auto shortened = NSOffsetRect(last, 0, -1053);
    assert(target.adjustment(shortened, 732093) == 0);
    assert(target.adjustment(shortened, 732231) == 138);

    const auto near = NSOffsetRect(last, 0, -73);
    target.reset(near, 733146, true);
    assert(target.adjustment(near, 732093) == -1053);
    target.reset(near, 733146, false);
    assert(target.adjustment(near, 732093) == 0);
    target.reset(NSMakeRect(0, 366505, 866, 796), 733146, true);
    assert(target.adjustment(near, 732093) == 0);

    legendlist::PreparationSource clamped{near, near, 733146, true, 0};
    assert(!clamped.update(NSOffsetRect(shortened, 0, -2), NSOffsetRect(shortened, 0, -2), 732093, 0));
    assert(clamped.update(shortened, shortened, 732093, 0));
    legendlist::PreparationSource wheelSource{near, near, 733146, false, 0};
    assert(!wheelSource.update(shortened, shortened, 732093, 0));

    legendlist::ThumbDrag thumb;
    assert(!thumb.active);
    assert(thumb.setActive(true));
    const auto pendingFlush = ++thumb.revision;
    assert(!thumb.setActive(true));
    assert(thumb.revision == pendingFlush);
    assert(thumb.setActive(false));
    assert(!thumb.active);
    assert(thumb.revision != pendingFlush);
    assert(thumb.setActive(true));
    assert(thumb.revision != pendingFlush);

    legendlist::ScrollerRelease release;
    const NSPoint pointer = NSMakePoint(20, 60);
    auto drag = [&] { assert(!release.action(NSEventTypeLeftMouseDragged, pointer, 0.25)); };
    auto mouseUp = [&] { return release.action(NSEventTypeLeftMouseUp, pointer, 0.25); };
    drag();
    const NSPoint preparing = NSMakePoint(0, 500);
    release.queue(NSMakePoint(0, 1000), preparing);
    drag();
    release.queue(NSMakePoint(0, 1500), preparing);
    assert(release.queued && release.queued->y == 1500);
    release.queue(preparing, preparing);
    assert(!release.queued);
    release.queue(NSMakePoint(0, 2000), preparing);
    assert(!mouseUp());
    assert(!release.queued);
    release.landed = true; // The pending jump finished after mouse-up.
    assert(!mouseUp());
    drag();
    release.landed = true;
    assert(mouseUp());
    drag();
    release.landed = true;
    assert(release.action(NSEventTypeLeftMouseUp, NSMakePoint(20, 60 + 1e-13), 0.25));
    assert(!mouseUp());
    drag();
    release.landed = true;
    assert(!release.action(NSEventTypeLeftMouseUp, NSMakePoint(20, 61), 0.25));
    drag();
    release.landed = true;
    assert(!release.action(NSEventTypeLeftMouseUp, pointer, 0.26));
    drag();
    release.landed = true;
    drag();
    assert(!mouseUp());

    legendlist::PendingMount mount;
    const auto first = mount.begin();
    const auto latest = mount.begin();
    assert(!mount.complete(first));
    assert(mount.pending);
    assert(mount.complete(latest));
    assert(!mount.pending);
    assert(!mount.complete(first));
    assert(!mount.complete(latest));

    using Timeout = legendlist::PendingMount::Timeout;
    assert(mount.scrollbarTimeout() == Timeout::Retry);
    assert(mount.complete(mount.begin()));
    assert(mount.scrollbarTimeout() == Timeout::Cancel);
    mount = {};
    const auto delayed = mount.begin();
    assert(mount.scrollbarTimeout() == Timeout::WaitForPaint);
    assert(mount.complete(delayed));
    assert(mount.scrollbarTimeout() == Timeout::Cancel);

    // The next drag arrived with the top 24 points of a 716-point viewport unmounted.
    const NSRect viewport = NSMakeRect(0, 50836, 1146, 716);
    std::vector<legendlist::Row> rows{{50860, 50929, 644}, {50929, 51552, 645}};
    assert(legendlist::hasRowCoverage(viewport, rows, true));
    assert(!legendlist::hasRowCoverage(viewport, rows, false));
    rows = {{50836, 51537, 644}};
    assert(legendlist::hasRowCoverage(viewport, rows, true));
    assert(!legendlist::hasRowCoverage(viewport, rows, false));
    rows.push_back({51537, 51552, 645});
    assert(legendlist::hasRowCoverage(viewport, rows, false));
    rows.back().index = 646;
    assert(!legendlist::hasRowCoverage(viewport, rows, false));
    assert(!legendlist::hasRowCoverage(NSZeroRect, rows, true));
    rows.clear();
    assert(!legendlist::hasRowCoverage(viewport, rows, true));
    assert(!legendlist::hasRowCoverage(viewport, rows, false));

    const NSRect tail = NSMakeRect(0, 154435, 462, 644);
    const NSRect shifted = NSOffsetRect(tail, 0, 17);
    legendlist::PreparationSource source{tail, tail, 155079, true};
    assert(source.update(shifted, shifted, 155096));
    assert(source.update(shifted, shifted, 155096));
    assert(!source.update(tail, tail, 155096));
    assert(!source.update(tail, tail, 155100));
    assert(!source.update(tail, shifted, 155079));
    assert(!source.update(NSInsetRect(tail, 1, 0), tail, 155079));
    assert(source.update(tail, tail, 155080));
    const NSRect secondTail = NSMakeRect(0, 154432, 462, 644);
    const NSRect secondShift = NSOffsetRect(secondTail, 0, 159);
    legendlist::PreparationSource second{secondTail, secondTail, 155076, true};
    assert(second.update(secondShift, secondShift, 155236));

    // Measuring rows above a mid-document anchor moves the source and the document bottom together.
    const NSRect middle = NSMakeRect(0, 78579, 1146, 716);
    const NSRect moved = NSOffsetRect(middle, 0, 40);
    legendlist::PreparationSource jump{middle, middle, 105594, true};
    assert(!jump.update(moved, moved, 105594));
    assert(!jump.update(moved, moved, 105620));
    assert(!jump.update(moved, middle, 105634));
    assert(!jump.update(NSOffsetRect(moved, 1, 0), moved, 105634));
    assert(jump.update(moved, moved, 105634));
    assert(jump.update(middle, middle, 105594));

    // During a backward jump, measurements can affect rows on both sides of the anchor.
    legendlist::PreparationSource backward{middle, middle, 105594, true, 10000000};
    const NSRect up = NSOffsetRect(middle, 0, -35);
    assert(backward.update(up, up, 105546, 9999965));
    const NSRect down = NSOffsetRect(up, 0, 48);
    assert(backward.update(down, down, 105606, 10000013));
    assert(backward.update(up, up, 105606, 9999965));

    // Matching document growth alone cannot explain an independent scroll.
    assert(!backward.update(down, down, 105654, 9999965));
    assert(!backward.update(down, down, 105654));
    assert(!backward.update(down, up, 105654, 10000013));
    assert(!backward.update(NSOffsetRect(down, 1, 0), down, 105654, 10000013));
    assert(backward.update(down, down, 105654, 10000013));

    // Net document growth can even have the opposite sign to the anchor correction.
    const NSRect mixed = NSOffsetRect(middle, 0, -18);
    legendlist::PreparationSource measured{middle, middle, 105594, true, 10000106};
    assert(measured.update(mixed, mixed, 105599, 10000088));

    legendlist::PreparationSource wheel{tail, tail, 155079, false};
    // Identical geometry still requires a fresh timer and cancellation policy when input changes.
    legendlist::PreparationSource scrollbar{tail, tail, 155079, true};
    assert(!scrollbar.updateForProposal(wheel));
    assert(!wheel.updateForProposal(scrollbar));
    assert(scrollbar.updateForProposal(scrollbar));
    assert(wheel.updateForProposal(wheel));
    assert(!wheel.update(shifted, shifted, 155096));
    wheel.anchorY = 10000000;
    assert(!wheel.update(shifted, shifted, 155096, 10000017));
}
