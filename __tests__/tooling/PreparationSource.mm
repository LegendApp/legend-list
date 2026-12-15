#import "../../packages/synchronous-scroll/macos/PreparationSource.h"
#include <cassert>

int main() {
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

    legendlist::PreparationSource wheel{tail, tail, 155079, false};
    assert(!wheel.update(shifted, shifted, 155096));
}
