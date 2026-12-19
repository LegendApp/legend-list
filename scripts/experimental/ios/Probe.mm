#import <React/RCTBridgeModule.h>
#import <UIKit/UIKit.h>
#import <QuartzCore/QuartzCore.h>

static NSString *NativeIdOf(UIView *v) {
  static SEL sel = NSSelectorFromString(@"nativeId");
  if (![v respondsToSelector:sel]) return nil;
  id x = ((id (*)(id, SEL))[v methodForSelector:sel])(v, sel);
  return [x isKindOfClass:NSString.class] ? x : nil;
}

static UIView *FindNativeId(UIView *root, NSString *target) {
  if ([NativeIdOf(root) isEqualToString:target]) return root;
  for (UIView *s in root.subviews) {
    UIView *f = FindNativeId(s, target);
    if (f) return f;
  }
  return nil;
}

static UIScrollView *FirstScroll(UIView *root) {
  NSMutableArray<UIView *> *queue = [NSMutableArray arrayWithObject:root];
  while (queue.count) {
    UIView *v = queue.firstObject;
    [queue removeObjectAtIndex:0];
    if ([v isKindOfClass:UIScrollView.class]) return (UIScrollView *)v;
    [queue addObjectsFromArray:v.subviews];
  }
  return nil;
}

static BOOL Shown(UIView *v, UIView *upTo) {
  for (UIView *p = v; p && p != upTo; p = p.superview)
    if (p.hidden || p.alpha < 0.01 || p.layer.opacity < 0.01) return NO;
  return v.window != nil;
}

// Observe UIKit independently of JS scroll events. A scroll write and its new
// rows can commit separately before the same refresh. Keep both timestamps.
@interface ViewportProbe : NSObject<RCTBridgeModule>
@end

@implementation ViewportProbe {
  UIScrollView *_scroll;
  CFRunLoopObserverRef _observer;
  CADisplayLink *_link;
  NSMutableArray *_samples;
  NSMutableArray *_ticks;
}
RCT_EXPORT_MODULE(ViewportProbe)
+ (BOOL)requiresMainQueueSetup { return NO; }
- (dispatch_queue_t)methodQueue { return dispatch_get_main_queue(); }

- (void)record {
  CGRect b = _scroll.bounds;
  NSMutableArray *rows = [NSMutableArray array];
  NSMutableArray<UIView *> *stack = [NSMutableArray arrayWithArray:_scroll.subviews];
  while (stack.count) {
    UIView *v = stack.lastObject;
    [stack removeLastObject];
    NSString *name = NativeIdOf(v);
    if (![name hasPrefix:@"bench/o"]) {
      [stack addObjectsFromArray:v.subviews];
      continue;
    }
    if (!Shown(v, _scroll)) continue;
    CGRect r = [v convertRect:v.bounds toView:_scroll];
    if (CGRectIntersectsRect(b, r)) {
      [rows addObject:@[@([[name substringFromIndex:7] integerValue]), @(CGRectGetMinY(r)), @(CGRectGetMaxY(r))]];
    }
  }
  [_samples addObject:@{@"t": @(CACurrentMediaTime()), @"y": @(b.origin.y), @"height": @(b.size.height), @"rows": rows}];
}

- (void)tick:(CADisplayLink *)link {
  [_ticks addObject:@(link.timestamp)];
}

RCT_EXPORT_METHOD(save:(NSString *)json resolve:(RCTPromiseResolveBlock)resolve reject:(RCTPromiseRejectBlock)reject) {
  NSURL *dir = [NSFileManager.defaultManager URLsForDirectory:NSDocumentDirectory inDomains:NSUserDomainMask].firstObject;
  NSError *error;
  if ([json writeToURL:[dir URLByAppendingPathComponent:@"jumps.json"] atomically:YES encoding:NSUTF8StringEncoding error:&error])
    resolve(@YES);
  else
    reject(@"trace", @"Could not save jump trace", error);
}

RCT_EXPORT_METHOD(start:(RCTPromiseResolveBlock)resolve reject:(RCTPromiseRejectBlock)reject) {
  UIWindow *window = nil;
  for (UIScene *scene in UIApplication.sharedApplication.connectedScenes) {
    if (![scene isKindOfClass:UIWindowScene.class]) continue;
    for (UIWindow *w in ((UIWindowScene *)scene).windows) if (w.isKeyWindow) window = w;
  }
  UIView *host = FindNativeId(window, @"bench");
  _scroll = host ? FirstScroll(host) : nil;
  if (!_scroll || _link) {
    reject(@"probe", @"Expected a mounted list and no active probe", nil);
    return;
  }
  _samples = [NSMutableArray array];
  _ticks = [NSMutableArray array];
  __weak ViewportProbe *weakSelf = self;
  _observer = CFRunLoopObserverCreateWithHandler(kCFAllocatorDefault, kCFRunLoopBeforeWaiting | kCFRunLoopExit,
      true, 2000001, ^(CFRunLoopObserverRef, CFRunLoopActivity) { [weakSelf record]; });
  CFRunLoopAddObserver(CFRunLoopGetMain(), _observer, kCFRunLoopCommonModes);
  _link = [CADisplayLink displayLinkWithTarget:self selector:@selector(tick:)];
  [_link addToRunLoop:NSRunLoop.mainRunLoop forMode:NSRunLoopCommonModes];
  [self record];
  resolve(@YES);
}

RCT_EXPORT_METHOD(stop:(RCTPromiseResolveBlock)resolve reject:(RCTPromiseRejectBlock)reject) {
  if (!_link) {
    reject(@"probe", @"No active probe", nil);
    return;
  }
  [self record];
  CFRunLoopRemoveObserver(CFRunLoopGetMain(), _observer, kCFRunLoopCommonModes);
  CFRelease(_observer);
  _observer = nullptr;
  [_link invalidate];
  _link = nil;
  _scroll = nil;
  resolve(@{@"samples": _samples, @"ticks": _ticks});
  _samples = nil;
  _ticks = nil;
}
@end
