#import <AppKit/AppKit.h>
#import <objc/runtime.h>
#include <cassert>
#include <cmath>
// Isolate AppKit's process-wide coalescing setting and record every forwarded wheel.
@interface Input : NSObject
@property NSEventPhase phase, momentumPhase;
@property CGFloat scrollingDeltaX, scrollingDeltaY;
@property BOOL hasPreciseScrollingDeltas;
@property NSTimeInterval timestamp;
@property NSWindow *window;
@property NSPoint locationInWindow;
+ (id)addLocalMonitorForEventsMatchingMask:(NSEventMask)mask handler:(Input *(^)(Input *))handler;
+ (void)removeMonitor:(id)value;
+ (BOOL)mouseCoalescingEnabled;
+ (void)setMouseCoalescingEnabled:(BOOL)value;
@end
static BOOL enabled = YES;
static Input *(^monitor)(Input *);
@implementation Input
+ (void)removeMonitor:(id)value { assert(value == monitor); monitor = nil; }
+ (id)addLocalMonitorForEventsMatchingMask:(NSEventMask)mask handler:(Input *(^)(Input *))handler {
  monitor = handler;
  return handler;
}
+ (BOOL)mouseCoalescingEnabled { return enabled; }
+ (void)setMouseCoalescingEnabled:(BOOL)value { enabled = value; }
@end
@interface FakeWindow : NSObject
@property id contentView;
@property id enclosingScrollView;
@end
@implementation FakeWindow
- (id)superview { return nil; }
- (id)hitTest:(NSPoint)point { return self; }
- (BOOL)isKeyWindow { return YES; }
- (NSScreen *)screen { return nil; }
@end
@interface Base : NSObject
@property NSWindow *window;
@property NSView *documentView;
@property NSClipView *contentView;
@property NSMutableArray *seen;
@end
@implementation Base
+ (BOOL)isCompatibleWithResponsiveScrolling { return YES; }
- (void)scrollWheel:(Input *)event { [_seen addObject:event]; }
- (void)scrollClipView:(NSClipView *)clip toPoint:(NSPoint)point {}
- (void)viewWillMoveToWindow:(NSWindow *)window {}
@end
@interface RCTEnhancedScrollView : Base
@end
@interface CustomScrollView : RCTEnhancedScrollView
@end
@implementation CustomScrollView
@end
@implementation RCTEnhancedScrollView
@end

@interface LegendListSynchronousScroll : NSObject
@property NSWindow *window;
@property RCTEnhancedScrollView *scroll;
@property NSClipView *clip;
@property BOOL held;
- (BOOL)holdScrollToPoint:(NSPoint)point inClip:(NSClipView *)clip;
- (void)cancelCoast;
- (void)stopPacing;
- (Input *)paceWheel:(Input *)event;
@end

#define NSEvent Input
#include "../../packages/synchronous-scroll/macos/WheelPacing.inc"
@implementation LegendListSynchronousScroll {
  Input *_forwardedWheel;
  NSMutableArray<Input *> *_queuedWheels;
  NSTimer *_wheelExpiry;
  BOOL _restoreCoalescing;
}
- (BOOL)hasAttachedScroll { return _scroll != nil; }
- (BOOL)holdScrollToPoint:(NSPoint)point inClip:(NSClipView *)clip {
  _held = YES;
  return YES;
}
- (void)finishPreparation:(BOOL)landed {}
- (void)cancelCoast {}
#include "../../packages/synchronous-scroll/macos/WheelQueue.inc"
@end
#undef NSEvent
int main() {
 @autoreleasepool {
  RCTEnhancedScrollView *view = [RCTEnhancedScrollView new];
  FakeWindow *window = [FakeWindow new];
  window.contentView = window;
  view.window = (id)window;
  view.documentView = [[NSView alloc] initWithFrame:NSMakeRect(0,0,100,800)];
  view.contentView = (id)[[NSView alloc] initWithFrame:NSMakeRect(0,0,100,100)];
  view.seen = [NSMutableArray array];
  LegendListSynchronousScroll *controller = [LegendListSynchronousScroll new];
  controller.window = view.window;
  controller.scroll = view;
  controller.clip = view.contentView;
  SEL move = @selector(scrollClipView:toPoint:);
  IMP before = class_getMethodImplementation(view.class, move);
  Class child = listScrollClass();
  assert(child && class_getSuperclass(child) == RCTEnhancedScrollView.class);
  assert(class_getInstanceSize(child) == class_getInstanceSize(view.class));
  assert(class_getMethodImplementation(view.class, move) == before);
  assert(class_getMethodImplementation(CustomScrollView.class, move) == before);
  assert([view.class isCompatibleWithResponsiveScrolling] && ![child isCompatibleWithResponsiveScrolling]);
  assert(!attachListScroll((id)[CustomScrollView new], controller) && !monitor);
  assert(attachListScroll((id)view, controller) && monitor);
  assert(!attachListScroll((id)view, controller));
  RCTEnhancedScrollView *other = [RCTEnhancedScrollView new];
  LegendListSynchronousScroll *second = [LegendListSynchronousScroll new];
  assert(attachListScroll((id)other, second));
  detachListScroll((id)other, controller);
  assert(object_getClass(other) == child);
  detachListScroll((id)other, second);
  assert(object_getClass(other) == RCTEnhancedScrollView.class && monitor);
  assert(object_getClass(view) == child);
  [view scrollClipView:view.contentView toPoint:NSZeroPoint];
  assert(controller.held);
  auto send = [&](NSEventPhase phase, CGFloat x = 0) {
    Input *event = [Input new];
    event.window = view.window;
    event.phase = phase;
    event.hasPreciseScrollingDeltas = YES;
    event.scrollingDeltaY = 5;
    event.scrollingDeltaX = x;
    if (monitor(event)) [view scrollWheel:event];
    return event;
  };
  auto wait = [](double seconds) { [NSRunLoop.mainRunLoop runUntilDate:[NSDate dateWithTimeIntervalSinceNow:seconds]]; };
  window.enclosingScrollView = [RCTEnhancedScrollView new];
  send(NSEventPhaseBegan);
  assert(!pacingOwner && enabled);
  window.enclosingScrollView = view;
  send(NSEventPhaseBegan, 12);
  assert(enabled && !pacingOwner);
  [view.seen removeAllObjects];
  Input *a = send(NSEventPhaseBegan), *b = send(NSEventPhaseChanged), *c = send(NSEventPhaseEnded);
  assert(!enabled && view.seen.count == 1);
  wait(.08);
  assert((enabled && [view.seen isEqual:@[a,b,c]]));
  [view.seen removeAllObjects];
  send(NSEventPhaseBegan);
  send(NSEventPhaseChanged);
  send(NSEventPhaseCancelled);
  wait(.08);
  assert(enabled && view.seen.count == 3);
  send(NSEventPhaseBegan);
  wait(.18);
  assert(enabled && !pacingOwner);
  send(NSEventPhaseBegan);
  send(NSEventPhaseChanged);
  [NSNotificationCenter.defaultCenter postNotificationName:NSWindowDidResignKeyNotification object:view.window];
  assert(enabled && view.seen.count == 6);
  // Detaching must preserve an existing process policy.
  enabled = NO;
  send(NSEventPhaseBegan);
  send(NSEventPhaseChanged);
  [controller stopPacing];
  detachListScroll((id)view, controller);
  assert(!monitor && object_getClass(view) == RCTEnhancedScrollView.class);
  assert(class_getMethodImplementation(view.class, move) == before);
  window.contentView = nil;
  window.enclosingScrollView = nil;
  wait(.06);
  assert(!enabled && !pacingOwner && view.seen.count == 8);
  puts("Wheel pacing passed");
 }
}
