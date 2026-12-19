#import <TargetConditionals.h>

#if RCT_NEW_ARCH_ENABLED

#import <React/RCTScrollViewComponentView.h>
#import <React/RCTEnhancedScrollView.h>
#import <QuartzCore/QuartzCore.h>
#import <UIKit/UIGestureRecognizerSubclass.h>
#import <objc/runtime.h>

#include "CoastTranslation.h"
#include "RowCoverage.h"
#include <algorithm>
#include <cmath>
#include <optional>
#include <vector>
#include <react/renderer/components/LegendListSynchronousScrollSpec/ComponentDescriptors.h>
#include <react/renderer/components/LegendListSynchronousScrollSpec/EventEmitters.h>
#include <react/renderer/components/LegendListSynchronousScrollSpec/Props.h>

using namespace facebook::react;

#if !TARGET_OS_MACCATALYST && !TARGET_OS_TV && !TARGET_OS_VISION

namespace {
using legendlist::coverageTolerance;
using legendlist::Row;
constexpr CFTimeInterval pinRefreshInterval = .4;
constexpr CFTimeInterval coastResizeWait = .12;
constexpr CGFloat minimumCoastVelocity = .01; // Points per millisecond.
constexpr CGFloat motionViewportFraction = .85;

struct Coverage {
    std::vector<Row> rows;
    CGRect rowExtent = CGRectNull;
};

std::optional<Row> rowAtOffset(const Coverage &coverage, CGFloat y) {
    for (const Row &row : coverage.rows) {
        if (row.y <= y && y < row.end) return row;
    }
    return std::nullopt;
}

void collectCoverage(UIView *view, UIScrollView *scroll, CGRect clip, Coverage &coverage) {
    if ([view isKindOfClass:UIScrollView.class] ||
        [view isKindOfClass:RCTScrollViewComponentView.class]) return;

    CGRect frame = [view convertRect:view.bounds toView:scroll];
    NSString *identifier = [view isKindOfClass:RCTViewComponentView.class] ?
        ((RCTViewComponentView *)view).nativeId : nil;
    if ([identifier isEqualToString:@"legend-list-sync-row-layer"] && CGRectGetHeight(frame) > 0) {
        coverage.rowExtent = frame;
    }

    if (view.hidden || view.alpha <= .01) return;
    NSString *prefix = @"legend-list-sync-row:";
    if ([identifier hasPrefix:prefix]) {
        NSString *index = [identifier substringFromIndex:prefix.length];
        const NSRange separator = [index rangeOfString:@":"];
        if (separator.location != NSNotFound) {
            // A pinned header can be far from its inline row.
            // The marker carries the committed position in the row layer.
            const CGRect bounds = view.bounds;
            const CGFloat x = view.layer.position.x - CGRectGetWidth(bounds) * view.layer.anchorPoint.x;
            const CGFloat y = [[index substringFromIndex:NSMaxRange(separator)] doubleValue];
            frame = [view.superview convertRect:CGRectMake(x, y, CGRectGetWidth(bounds), CGRectGetHeight(bounds))
                                         toView:scroll];
        }
        const bool emptyRow = CGRectGetHeight(frame) == 0 && CGRectGetWidth(frame) > 0 &&
            CGRectGetMinY(frame) >= CGRectGetMinY(clip) && CGRectGetMinY(frame) <= CGRectGetMaxY(clip) &&
            CGRectGetMaxX(frame) > CGRectGetMinX(clip) && CGRectGetMinX(frame) < CGRectGetMaxX(clip);
        if (!emptyRow) frame = CGRectIntersection(frame, clip);
        if (emptyRow || !CGRectIsEmpty(frame)) {
            coverage.rows.push_back({CGRectGetMinY(frame), CGRectGetMaxY(frame), index.integerValue, view.tag});
        }
        return;
    }

    if (view.clipsToBounds) clip = CGRectIntersection(clip, frame);
    if (CGRectIsEmpty(clip)) return;
    for (UIView *child in view.subviews) collectCoverage(child, scroll, clip, coverage);
}

Coverage coverageInScrollView(RCTScrollViewComponentView *owner) {
    Coverage coverage;
    collectCoverage(owner.containerView, owner.scrollView, CGRectInfinite, coverage);
    std::sort(coverage.rows.begin(), coverage.rows.end(), [](const Row &a, const Row &b) {
        return a.y < b.y || (a.y == b.y && a.index < b.index);
    });
    return coverage;
}

CGFloat clampOffset(UIScrollView *scroll, CGFloat y) {
    UIEdgeInsets insets = scroll.adjustedContentInset;
    CGFloat maximum = MAX(-insets.top, scroll.contentSize.height + insets.bottom - CGRectGetHeight(scroll.bounds));
    return std::clamp(y, -insets.top, maximum);
}

bool sameOffsetPixel(UIScrollView *scroll, CGFloat a, CGFloat b) {
    // UIKit rounds offsets to pixels, while Fabric content sizes can be fractional.
    const CGFloat scale = scroll.window.screen.scale;
    return round(a * scale) == round(b * scale);
}

bool isWithinScrollBounds(UIScrollView *scroll, CGFloat y) {
    return sameOffsetPixel(scroll, y, clampOffset(scroll, y));
}

bool isAnimatedScroll(UIScrollView *scroll) {
    if (@available(iOS 17.4, *)) return scroll.scrollAnimating && !scroll.dragging && !scroll.decelerating;
    return false;
}

bool hasSnapTarget(RCTEnhancedScrollView *scroll) {
    return scroll.snapToInterval != 0 || scroll.snapToOffsets.count > 0;
}

bool usesNativeSnapMotion(UIScrollView *scroll) {
    if (@available(iOS 17.4, *)) return false;
    return hasSnapTarget((RCTEnhancedScrollView *)scroll);
}

bool coversRange(const Coverage &coverage, UIScrollView *scroll, CGFloat start, CGFloat finish,
                 CGFloat scale = 0, bool exactEdges = false) {
    CGFloat position = MAX(start, 0);
    CGFloat end = MIN(finish, scroll.contentSize.height);
    if (position >= end) {
        const CGFloat height = CGRectGetHeight(scroll.bounds);
        const UIEdgeInsets insets = scroll.adjustedContentInset;
        return height > 0 && ((start < 0 && start >= -insets.top && finish <= 0) ||
            (start >= scroll.contentSize.height && finish <= scroll.contentSize.height + insets.bottom));
    }

    // Headers, footers and content padding sit outside the virtualized row layer.
    if (!CGRectIsNull(coverage.rowExtent)) {
        position = MAX(position, CGRectGetMinY(coverage.rowExtent));
        end = MIN(end, CGRectGetMaxY(coverage.rowExtent));
        if (position >= end) return true;
    }

    return legendlist::coversRows(coverage.rows, position, end, scale, exactEdges);
}

bool coversViewport(const Coverage &coverage, UIScrollView *scroll, CGFloat y) {
    return coversRange(coverage, scroll, y, y + CGRectGetHeight(scroll.bounds));
}

std::optional<CGFloat> coveredCoastOffset(const Coverage &coverage, UIScrollView *scroll, CGFloat source, CGFloat target) {
    const CGFloat height = CGRectGetHeight(scroll.bounds);
    const CGFloat scale = scroll.window.screen.scale;
    const CGFloat rounded = clampOffset(scroll, round(target * scale) / scale);
    if (coversRange(coverage, scroll, rounded, rounded + height, 0, true)) return rounded;

    // A target can round into an existing seam between measured rows.
    const CGFloat inset = legendlist::insetCoastTarget(rounded, source, scale);
    if ((inset - source) * (target - source) > 0 &&
        coversRange(coverage, scroll, inset, inset + height, 0, true)) return inset;
    return std::nullopt;
}

CGFloat farthestCoveredOffset(const Coverage &coverage, UIScrollView *scroll, CGFloat source, CGFloat target) {
    const CGFloat height = CGRectGetHeight(scroll.bounds);
    const CGFloat scale = scroll.window.screen.scale;
    // Check the swept range so a gap cannot be skipped as it leaves the viewport.
    const auto coveredThrough = [&](CGFloat y) {
        return coversRange(coverage, scroll, MIN(source, y), MAX(source, y) + height, scale);
    };
    CGFloat covered = source;
    CGFloat missing = target;
    while (fabs(missing - covered) >= 1) {
        const CGFloat candidate = (covered + missing) / 2;
        if (coveredThrough(candidate)) covered = candidate;
        else missing = candidate;
    }
    // Keep a physical pixel inside the covered range after UIKit rounds the offset.
    const CGFloat partial = target > source ? MAX(source, (floor(covered * scale) - 1) / scale) :
        MIN(source, (ceil(covered * scale) + 1) / scale);
    // A shrinking list can leave even that step beyond the new end.
    const CGFloat bound = clampOffset(scroll, partial);
    if (bound == partial) return partial;
    const CGFloat edge = round(bound * scale) / scale;
    return coveredThrough(edge) ? edge : source;
}

bool hasPresentedOffset(UIScrollView *scroll, CGFloat y) {
    CALayer *presentation = scroll.layer.presentationLayer;
    return !presentation || sameOffsetPixel(scroll, presentation.bounds.origin.y, y);
}

bool canAdvanceRetargetedCoast(UIScrollView *scroll, CGFloat oldY, const Row &oldRow, const Row &row) {
    CALayer *viewport = scroll.layer.presentationLayer;
    if (!viewport || !CGSizeEqualToSize(viewport.bounds.size, scroll.bounds.size)) return false;
    const CGFloat scale = scroll.window.screen.scale;
    if (fabs((row.end - row.y) - (oldRow.end - oldRow.y)) * scale >= .5) return false;
    const auto pixels = [scale](CGFloat y) { return round(y * scale); };
    const CGFloat presentedY = pixels(viewport.bounds.origin.y);
    const CGFloat correctedY = pixels(scroll.contentOffset.y);
    const Row *shownRow = &row;
    if (presentedY != correctedY) {
        const CGFloat shift = correctedY - pixels(oldY);
        if (presentedY != pixels(oldY) || pixels(row.y) - pixels(oldRow.y) != shift ||
            pixels(row.end) - pixels(oldRow.end) != shift) return false;
        shownRow = &oldRow;
    }
    CALayer *layer = [scroll viewWithTag:shownRow->tag].layer.presentationLayer;
    if (!layer) return false;
    const CGRect frame = [layer convertRect:layer.bounds toLayer:viewport];
    return pixels(CGRectGetMinY(frame)) == pixels(shownRow->y) &&
        pixels(CGRectGetMaxY(frame)) == pixels(shownRow->end);
}


}

@interface LegendListScrollTouchObserver : UIGestureRecognizer
@property (nonatomic, copy) void (^onTouch)(void);
@end

@implementation LegendListScrollTouchObserver
- (void)touchesBegan:(NSSet<UITouch *> *)touches withEvent:(UIEvent *)event {
    self.onTouch();
    self.state = UIGestureRecognizerStateFailed;
}
@end

@interface LegendListSynchronousScroll : RCTViewComponentView <RCTMountingTransactionObserving, UIScrollViewDelegate>
- (void)applyInteractiveOffset:(CGPoint)offset withSetter:(void (^)(void))setter;
- (void)applyProgrammaticOffset:(void (^)(void))apply;
- (void)recordDragEnd:(CGPoint)velocity target:(CGFloat)target;
- (BOOL)deferMomentumEnd;
@end

namespace {
NSMapTable<UIScrollView *, LegendListSynchronousScroll *> *scrollControllers() {
    static NSMapTable *controllers = [NSMapTable weakToWeakObjectsMapTable];
    return controllers;
}

LegendListSynchronousScroll *controllerForScroll(UIScrollView *scroll) {
    return NSThread.isMainThread ? [scrollControllers() objectForKey:scroll] : nil;
}

Class gatedScrollClass(Class base) {
    static Class subclass = Nil;
    static dispatch_once_t once;
    dispatch_once(&once, ^{
        subclass = objc_allocateClassPair(base, "LegendListGatedScrollView", 0);
        if (!subclass) return;

        SEL boundsSelector = @selector(setBounds:);
        Method boundsMethod = class_getInstanceMethod(base, boundsSelector);
        auto setBounds = reinterpret_cast<void (*)(id, SEL, CGRect)>(method_getImplementation(boundsMethod));
        class_addMethod(subclass, boundsSelector, imp_implementationWithBlock(^(UIScrollView *scroll, CGRect bounds) {
            LegendListSynchronousScroll *controller = controllerForScroll(scroll);
            if (!controller || !CGSizeEqualToSize(bounds.size, scroll.bounds.size)) {
                setBounds(scroll, boundsSelector, bounds);
            } else {
                [controller applyInteractiveOffset:bounds.origin withSetter:^{ setBounds(scroll, boundsSelector, bounds); }];
            }
        }), method_getTypeEncoding(boundsMethod));

        SEL offsetSelector = @selector(setContentOffset:);
        Method offsetMethod = class_getInstanceMethod(base, offsetSelector);
        auto setOffset = reinterpret_cast<void (*)(id, SEL, CGPoint)>(method_getImplementation(offsetMethod));
        class_addMethod(subclass, offsetSelector, imp_implementationWithBlock(^(UIScrollView *scroll, CGPoint offset) {
            LegendListSynchronousScroll *controller = controllerForScroll(scroll);
            if (!controller) {
                setOffset(scroll, offsetSelector, offset);
            } else {
                [controller applyInteractiveOffset:offset withSetter:^{ setOffset(scroll, offsetSelector, offset); }];
            }
        }), method_getTypeEncoding(offsetMethod));

        SEL animatedSelector = @selector(setContentOffset:animated:);
        Method animatedMethod = class_getInstanceMethod(base, animatedSelector);
        auto setAnimated = reinterpret_cast<void (*)(id, SEL, CGPoint, BOOL)>(method_getImplementation(animatedMethod));
        class_addMethod(subclass, animatedSelector,
            imp_implementationWithBlock(^(UIScrollView *scroll, CGPoint offset, BOOL animated) {
                LegendListSynchronousScroll *controller = controllerForScroll(scroll);
                if (controller) {
                    [controller applyProgrammaticOffset:^{ setAnimated(scroll, animatedSelector, offset, animated); }];
                } else {
                    setAnimated(scroll, animatedSelector, offset, animated);
                }
            }), method_getTypeEncoding(animatedMethod));

        objc_registerClassPair(subclass);
    });
    return subclass;
}

// Keyboard Controller peels its top subclass on recycle. Keep it above the gate
// in either attachment order, moving only its scrollRectToVisible override.
Class scrollClassPreservingKeyboard(Class current, Class from, Class to) {
    if (current == from) return to;
    NSString *prefix = @"KC_NoScrollRect_";
    if (class_getSuperclass(current) != from ||
        current != NSClassFromString([prefix stringByAppendingString:NSStringFromClass(from)])) return Nil;

    NSString *name = [prefix stringByAppendingString:NSStringFromClass(to)];
    Class decorated = NSClassFromString(name);
    if (decorated) return class_getSuperclass(decorated) == to ? decorated : Nil;

    SEL selector = @selector(scrollRectToVisible:animated:);
    Method method = class_getInstanceMethod(current, selector);
    decorated = objc_allocateClassPair(to, name.UTF8String, 0);
    if (!decorated) return Nil;
    class_addMethod(decorated, selector, method_getImplementation(method), method_getTypeEncoding(method));
    objc_registerClassPair(decorated);
    return decorated;
}
}

// RN forwards to a weak hash table, so a child delegate's BOOL return can be overwritten.
@interface LegendListScrollDelegateSplitter : RCTGenericDelegateSplitter <UIScrollViewDelegate>
@end

@implementation LegendListScrollDelegateSplitter

- (void)scrollViewWillEndDragging:(UIScrollView *)scroll
                    withVelocity:(CGPoint)velocity
             targetContentOffset:(inout CGPoint *)target {
    NSInvocation *invocation = [NSInvocation invocationWithMethodSignature:[self methodSignatureForSelector:_cmd]];
    invocation.selector = _cmd;
    [invocation setArgument:&scroll atIndex:2];
    [invocation setArgument:&velocity atIndex:3];
    [invocation setArgument:&target atIndex:4];
    [super forwardInvocation:invocation];
    [controllerForScroll(scroll) recordDragEnd:velocity target:target->y];
}

- (void)scrollViewDidEndDecelerating:(UIScrollView *)scroll {
    if ([controllerForScroll(scroll) deferMomentumEnd]) return;
    NSInvocation *invocation = [NSInvocation invocationWithMethodSignature:[self methodSignatureForSelector:_cmd]];
    invocation.selector = _cmd;
    [invocation setArgument:&scroll atIndex:2];
    [super forwardInvocation:invocation];
}

@end

@implementation LegendListSynchronousScroll {
    __weak RCTScrollViewComponentView *_owner;
    __weak UIScrollView *_scroll;
    Class _gatedClass;
    NSInteger _scrollTag;
    double _generation;
    double _distance, _estimatedSize, _times[5], _positions[5];
    int _samples, _windowDirection;
    BOOL _pendingWindow;
    CGFloat _low, _high, _windowContent;
    CGSize _windowSize;
    UIEdgeInsets _windowInsets;
    BOOL _mounting;
    BOOL _applyingOffset;
    BOOL _takingOverCoast;
    BOOL _deferredMomentumEnd;
    BOOL _limitCoastStep;
    BOOL _hasCoveredViewport;
    LegendListScrollTouchObserver *_touchObserver;
    CADisplayLink *_motionLink;
    CGFloat _velocity;
    CGFloat _stepVelocity;
    CGFloat _coastEnd;
    BOOL _coastMustReachEnd;
    NSTimer *_prepareTimer;
    std::optional<CGFloat> _animationProposal;
    BOOL _awaitingSourcePresentation;
    BOOL _coastMountedSinceStep;
    CFTimeInterval _coastResizeDeadline;
    std::optional<Row> _sourceAnchor;
    std::optional<CGPoint> _mountedOffset;
    std::optional<CGFloat> _unroundedMountY;
    NSTimer *_scheduledAdvanceTimer;
    CGPoint _sourceOffset;
    CGFloat _sourceContentHeight;
    CGSize _viewportSize;
    UIEdgeInsets _insets;
    CGFloat _target;
}

+ (ComponentDescriptorProvider)componentDescriptorProvider {
    return concreteComponentDescriptorProvider<LegendListSynchronousScrollComponentDescriptor>();
}

- (instancetype)initWithFrame:(CGRect)frame {
    if (self = [super initWithFrame:frame]) {
        static const auto defaults = std::make_shared<const LegendListSynchronousScrollProps>();
        _props = defaults;
        self.userInteractionEnabled = NO;
    }
    return self;
}

- (void)emitPrepareScroll:(BOOL)active landed:(BOOL)landed {
    if (!_eventEmitter) return;
    auto &emitter = static_cast<const LegendListSynchronousScrollEventEmitter &>(*_eventEmitter);
    emitter.onPrepareScroll({
        .epoch = _generation,
        .active = active,
        .landed = landed,
        .offset = _target,
        .currentOffset = _scroll.contentOffset.y,
        .animated = _animationProposal.has_value(),
    });
}

- (void)requestWindow:(const Coverage &)coverage scroll:(UIScrollView *)scroll offset:(CGFloat)y {
    if (!_eventEmitter || coverage.rows.empty()) return;
    const CGFloat height = scroll.bounds.size.height;
    const CGFloat content = scroll.contentSize.height;
    const int direction = y > scroll.contentOffset.y ? 1 : -1;
    const double now = CACurrentMediaTime() * 1000;
    const auto &rows = coverage.rows;
    size_t first = 0;
    while (first < rows.size() && rows[first].end <= y) first++;
    if (first == rows.size()) return;
    size_t last = first;
    auto adjacent = [&](size_t i) {
        return rows[i + 1].index == rows[i].index + 1 && legendlist::withinRowRounding(rows[i].end, rows[i + 1].y - rows[i].end);
    };
    while (first && adjacent(first - 1)) first--;
    while (last + 1 < rows.size() && adjacent(last)) last++;
    const CGFloat low = rows[first].y;
    const CGFloat high = rows[last].end;

    if (_windowDirection != direction || now - _times[0] > 1000) _samples = 0;
    _samples = std::min(5, _samples + 1);
    for (int i = _samples - 1; i > 0; --i) {
        _times[i] = _times[i - 1];
        _positions[i] = _positions[i - 1];
    }
    _times[0] = now;
    _positions[0] = y;
    double sum = 0, weights = 0;
    for (int i = 1; i < _samples; i++) {
        const double dt = _times[i - 1] - _times[i];
        const double delta = _positions[i - 1] - _positions[i];
        if (delta * direction < 0 || now - _times[i] > 1000) break;
        if (dt <= 0 || !delta) continue;
        const double weight = std::exp((_times[i - 1] - now) / 200);
        sum += weight * delta / dt;
        weights += weight;
    }
    const double speed = weights ? sum / weights : 0;
    const double before = _distance * ((direction > 0 ? .5 : 1.5) - .5 * std::clamp(speed / 4, -1., 1.));
    double after = 2 * _distance - before;
    if (y < before) after = MAX(after, 2 * _distance + _estimatedSize - y);
    const bool needed = (low > coverageTolerance && y - before <= low) ||
        (high < content - coverageTolerance && y + height + after >= high);
    const bool changed = _windowDirection != direction || _low != low || _high != high ||
        !CGSizeEqualToSize(_windowSize, scroll.bounds.size) || _windowContent != content ||
        !UIEdgeInsetsEqualToEdgeInsets(_windowInsets, scroll.adjustedContentInset);
    _windowDirection = direction;
    if (!needed) {
        _pendingWindow = NO;
        return;
    }
    if (_pendingWindow && !changed) return;
    _pendingWindow = YES;
    _low = low;
    _high = high;
    _windowSize = scroll.bounds.size;
    _windowContent = content;
    _windowInsets = scroll.adjustedContentInset;
    static_cast<const LegendListSynchronousScrollEventEmitter &>(*_eventEmitter).onPrepareScroll({
        .before = before, .after = after, .speed = speed, .content = content, .viewport = height,
        .epoch = _generation, .active = true, .landed = false, .offset = y, .currentOffset = scroll.contentOffset.y,
    });
}

- (void)finishPreparation:(BOOL)landed {
    if (!_prepareTimer) return;
    [_prepareTimer invalidate];
    _prepareTimer = nil;
    _animationProposal.reset();
    _awaitingSourcePresentation = NO;
    _mountedOffset.reset();
    _unroundedMountY.reset();
    if (!_motionLink) {
        _sourceAnchor.reset();
        _coastMountedSinceStep = NO;
    }
    [self emitPrepareScroll:NO landed:landed];
}

- (void)cancelMotion {
    _pendingWindow = NO;
    _samples = 0;
    [self finishPreparation:NO];
    [_motionLink invalidate];
    _motionLink = nil;
    _coastMountedSinceStep = NO;
    _coastResizeDeadline = 0;
    _sourceAnchor.reset();
    _mountedOffset.reset();
    _unroundedMountY.reset();
    if (_deferredMomentumEnd) {
        _deferredMomentumEnd = NO;
        UIScrollView *scroll = _scroll;
        id<UIScrollViewDelegate> delegate = (id<UIScrollViewDelegate>)_owner.scrollViewDelegateSplitter;
        [delegate scrollViewDidEndDecelerating:scroll];
    }
}

- (void)detachScroll {
    [self cancelMotion];
    UIScrollView *scroll = _scroll;
    if (scroll && controllerForScroll(scroll) == self) {
        [scrollControllers() removeObjectForKey:scroll];
        Class restored = scrollClassPreservingKeyboard(
            object_getClass(scroll), _gatedClass, class_getSuperclass(_gatedClass));
        if (restored) object_setClass(scroll, restored);
    }
    if (_touchObserver) [scroll removeGestureRecognizer:_touchObserver];
    _touchObserver = nil;
    RCTGenericDelegateSplitter *splitter = _owner.scrollViewDelegateSplitter;
    if (object_getClass(splitter) == LegendListScrollDelegateSplitter.class) {
        object_setClass(splitter, RCTGenericDelegateSplitter.class);
    }
    [splitter removeDelegate:self];
    _owner = nil;
    _scroll = nil;
    _limitCoastStep = NO;
    _hasCoveredViewport = NO;
}

- (void)resolveScroll {
    UIView *parent = self.superview;
    if (self.window && _owner && _owner.tag == _scrollTag && _owner.window == self.window &&
        [self isDescendantOfView:_owner]) return;

    [self detachScroll];
    if (!self.window || !_scrollTag) return;

    UIView *candidate = parent;
    while (candidate && candidate.tag != _scrollTag) candidate = candidate.superview;
    if (![candidate isKindOfClass:RCTScrollViewComponentView.class]) return;

    RCTScrollViewComponentView *owner = (RCTScrollViewComponentView *)candidate;
    UIScrollView *scroll = owner.scrollView;
    Class base = NSClassFromString(@"RCTEnhancedScrollView");
    RCTGenericDelegateSplitter *splitter = owner.scrollViewDelegateSplitter;
    if (!base || !scroll || controllerForScroll(scroll) ||
        object_getClass(splitter) != RCTGenericDelegateSplitter.class) return;
    Class gated = gatedScrollClass(base);
    if (!gated) return;
    Class attached = scrollClassPreservingKeyboard(object_getClass(scroll), base, gated);
    if (!attached) return;

    _owner = owner;
    _scroll = scroll;
    _gatedClass = gated;
    [scrollControllers() setObject:self forKey:scroll];
    object_setClass(scroll, attached);
    object_setClass(splitter, LegendListScrollDelegateSplitter.class);
    [splitter addDelegate:self];
    _touchObserver = [LegendListScrollTouchObserver new];
    _touchObserver.cancelsTouchesInView = NO;
    __weak LegendListSynchronousScroll *weakSelf = self;
    _touchObserver.onTouch = ^{ [weakSelf cancelMotion]; };
    [scroll addGestureRecognizer:_touchObserver];
}

- (void)didMoveToWindow {
    [super didMoveToWindow];
    [self resolveScroll];
}

- (void)prepareForRecycle {
    [self detachScroll];
    _scrollTag = 0;
    _generation = 0;
    _mounting = NO;
    [super prepareForRecycle];
}

- (void)updateProps:(const Props::Shared &)props oldProps:(const Props::Shared &)oldProps {
    [super updateProps:props oldProps:oldProps];
    const auto &next = static_cast<const LegendListSynchronousScrollProps &>(*props);
    if (_distance != next.windowDistance || _estimatedSize != next.estimatedSize) {
        _pendingWindow = NO;
        _samples = 0;
        _distance = next.windowDistance;
        _estimatedSize = next.estimatedSize;
    }
    if (_generation != next.generation) {
        _pendingWindow = NO;
        _samples = 0;
        [self cancelMotion];
        _velocity = 0;
        _generation = next.generation;
    }
    if (_scrollTag != next.scrollTag) {
        _scrollTag = next.scrollTag;
        [self resolveScroll];
    }
}

- (void)mountingTransactionWillMount:(const MountingTransaction &)transaction
                withSurfaceTelemetry:(const SurfaceTelemetry &)telemetry {
    _mounting = YES;
    if (_sourceAnchor) _coastMountedSinceStep = YES;
}

- (void)mountingTransactionDidMount:(const MountingTransaction &)transaction
               withSurfaceTelemetry:(const SurfaceTelemetry &)telemetry {
    _mounting = NO;
    [self resolveScroll];
    [self scheduleAdvance];
}

- (void)scheduleAdvance {
    NSTimer *timer = _prepareTimer;
    if (!timer || _scheduledAdvanceTimer == timer) return;
    _scheduledAdvanceTimer = timer;
    __weak LegendListSynchronousScroll *weakSelf = self;
    dispatch_async(dispatch_get_main_queue(), ^{
        LegendListSynchronousScroll *controller = weakSelf;
        if (!controller || controller->_scheduledAdvanceTimer != timer) return;
        controller->_scheduledAdvanceTimer = nil;
        if (!controller->_mounting && controller->_prepareTimer == timer) [controller advancePreparation];
    });
}

- (void)scrollViewWillBeginDragging:(UIScrollView *)scrollView {
    [self cancelMotion];
    _limitCoastStep = NO;
    _hasCoveredViewport = NO;
    _velocity = 0;
    _coastMustReachEnd = NO;
}

- (void)recordDragEnd:(CGPoint)velocity target:(CGFloat)target {
    _velocity = velocity.y;
    _coastEnd = clampOffset(_scroll, target);
    RCTEnhancedScrollView *scroll = (RCTEnhancedScrollView *)_scroll;
    _coastMustReachEnd = hasSnapTarget(scroll);
    if (scroll.pagingEnabled) {
        // After release, follow UIKit's page proposals instead of a held drag offset.
        [self finishPreparation:NO];
    } else if (_prepareTimer && _coastMustReachEnd) {
        const CGFloat remaining = _coastEnd - scroll.contentOffset.y;
        if ((_target - scroll.contentOffset.y) * remaining <= 0) {
            [self finishPreparation:NO];
        } else if ((_target - _coastEnd) * remaining > 0) {
            [self retargetPreparation:_coastEnd];
        }
    }
}

- (void)scrollViewDidEndDragging:(UIScrollView *)scrollView willDecelerate:(BOOL)decelerate {
    if (!decelerate) [self finishPreparation:NO];
}

- (BOOL)deferMomentumEnd {
    if (!_takingOverCoast && !_motionLink) return NO;
    _deferredMomentumEnd = YES;
    return YES;
}

- (void)scrollViewDidEndDecelerating:(UIScrollView *)scrollView {
    [self finishPreparation:NO];
    _limitCoastStep = NO;
}

- (void)applyProgrammaticOffset:(void (^)(void))apply {
    if (!_applyingOffset && !_takingOverCoast && (!_mounting || _sourceAnchor)) [self cancelMotion];
    BOOL wasApplying = _applyingOffset;
    _applyingOffset = YES;
    apply();
    _applyingOffset = wasApplying;
}

- (BOOL)hasOriginalGeometry:(UIScrollView *)scroll {
    return CGPointEqualToPoint(_sourceOffset, scroll.contentOffset) &&
        CGSizeEqualToSize(_viewportSize, scroll.bounds.size) &&
        UIEdgeInsetsEqualToEdgeInsets(_insets, scroll.adjustedContentInset);
}

- (BOOL)hasCurrentScroll:(UIScrollView *)scroll {
    return scroll && self.window && _owner.window == self.window && _owner.tag == _scrollTag;
}

- (void)captureGeometry:(UIScrollView *)scroll {
    _sourceOffset = scroll.contentOffset;
    _viewportSize = scroll.bounds.size;
    _insets = scroll.adjustedContentInset;
}

- (void)beginPreparation:(CGFloat)target {
    _pendingWindow = NO;
    [self captureGeometry:_scroll];
    _target = target;
    __weak LegendListSynchronousScroll *weakSelf = self;
    _prepareTimer = [NSTimer timerWithTimeInterval:pinRefreshInterval repeats:YES block:^(NSTimer *timer) {
        LegendListSynchronousScroll *controller = weakSelf;
        if (!controller) {
            [timer invalidate];
        } else if (!controller->_mounting) {
            [controller advancePreparation];
            // The JS pin has a watchdog. Refresh it only while the same step is still held.
            if (controller->_prepareTimer == timer) [controller emitPrepareScroll:YES landed:NO];
        }
    }];
    [NSRunLoop.mainRunLoop addTimer:_prepareTimer forMode:NSRunLoopCommonModes];
    [self emitPrepareScroll:YES landed:NO];
}

- (void)retargetPreparation:(CGFloat)target {
    if (_target == target) return;
    _target = target;
    [self emitPrepareScroll:YES landed:NO];
}

- (BOOL)applyCoveredOffset:(CGFloat)y {
    UIScrollView *scroll = _scroll;
    BOOL wasApplying = _applyingOffset;
    _applyingOffset = YES;
    scroll.contentOffset = CGPointMake(scroll.contentOffset.x, y);
    _applyingOffset = wasApplying;
    return fabs(scroll.contentOffset.y - y) <= coverageTolerance;
}

- (void)startCoast {
    UIScrollView *scroll = _scroll;
    [self captureGeometry:scroll];
    _motionLink = [CADisplayLink displayLinkWithTarget:self selector:@selector(stepMotion:)];
    [_motionLink addToRunLoop:NSRunLoop.mainRunLoop forMode:NSRunLoopCommonModes];
}

- (void)finishMotionStep:(BOOL)landed {
    if (!_motionLink) return;
    if (!landed) {
        [self cancelMotion];
        return;
    }
    UIScrollView *scroll = _scroll;
    _sourceOffset = scroll.contentOffset;
    _velocity = _stepVelocity;
    if ((!_coastMustReachEnd && fabs(_velocity) <= minimumCoastVelocity) ||
        sameOffsetPixel(scroll, scroll.contentOffset.y, _coastEnd)) {
        [self cancelMotion];
    }
}

- (void)captureCoastAnchor:(const Coverage &)coverage scroll:(UIScrollView *)scroll {
    _sourceAnchor = _motionLink && !_coastMustReachEnd && !scroll.pagingEnabled
        ? rowAtOffset(coverage, scroll.contentOffset.y) : std::nullopt;
    _sourceContentHeight = scroll.contentSize.height;
    _unroundedMountY.reset();
}

- (std::optional<CGFloat>)coveredLanding:(const Coverage &)coverage scroll:(UIScrollView *)scroll target:(CGFloat)target {
    if (_motionLink && !_coastMustReachEnd && !scroll.pagingEnabled) {
        return coveredCoastOffset(coverage, scroll, scroll.contentOffset.y, target);
    }
    if (coversViewport(coverage, scroll, target)) return target;
    return std::nullopt;
}

- (void)advanceCoveredCoastPrefix:(const Coverage &)coverage scroll:(UIScrollView *)scroll first:(BOOL)first {
    NSTimer *timer = _prepareTimer;
    if (!timer || !_motionLink || _coastMustReachEnd || scroll.pagingEnabled ||
        ![self hasOriginalGeometry:scroll]) return;
    const CGFloat y = scroll.contentOffset.y;
    // Leave room for one more frame of motion if the rows still have not mounted.
    const CGFloat limit = first ? (y + _target) / 2 : _target;
    const CGFloat partial = hasPresentedOffset(scroll, y) ? farthestCoveredOffset(coverage, scroll, y, limit) : y;
    if (fabs(partial - y) >= 1) {
        const BOOL landed = [self applyCoveredOffset:partial];
        if (_prepareTimer != timer) return;
        if (!landed) {
            [self cancelMotion];
            return;
        }
        const CGFloat spent = fabs(scroll.contentOffset.y - y);
        const CGFloat decay = -log(scroll.decelerationRate);
        _velocity = copysign(MAX(0, fabs(_velocity) - spent * decay), _velocity);
        _sourceOffset = scroll.contentOffset;
        _awaitingSourcePresentation = YES;
    }
    [self captureCoastAnchor:coverage scroll:scroll];
}

- (std::optional<Row>)mountedCoastAnchor:(CGPoint)offset scroll:(UIScrollView *)scroll {
    if (!_sourceAnchor || offset.x != _sourceOffset.x || !CGSizeEqualToSize(_viewportSize, scroll.bounds.size) ||
        !UIEdgeInsetsEqualToEdgeInsets(_insets, scroll.adjustedContentInset)) return std::nullopt;

    const CGFloat delta = offset.y - _sourceOffset.y;
    const CGFloat target = _target + delta;
    if (!isWithinScrollBounds(scroll, offset.y) || (_prepareTimer && target != clampOffset(scroll, target))) return std::nullopt;
    const CGFloat end = clampOffset(scroll, _coastEnd + delta);
    if ((end - offset.y) * _velocity <= 0) return std::nullopt;

    const BOOL pendingTakeover = !_motionLink;
    if (pendingTakeover && (!scroll.decelerating || scroll.tracking || scroll.panGestureRecognizer.numberOfTouches)) {
        return std::nullopt;
    }
    auto coverage = coverageInScrollView(_owner);
    if (pendingTakeover && !coversViewport(coverage, scroll, offset.y)) return std::nullopt;
    const CGFloat scale = scroll.window.screen.scale;
    const CGFloat pixel = 1 / scale;
    for (const Row &row : coverage.rows) {
        if (row.tag != _sourceAnchor->tag || row.index != _sourceAnchor->index ||
            row.y > offset.y || row.end <= offset.y) continue;
        const BOOL translated = fabs(row.y - _sourceAnchor->y - delta) < pixel / 2 &&
            (!pendingTakeover || fabs(row.end - _sourceAnchor->end - delta) < pixel / 2);
        // Fabric can grow the row and adjust the offset between two display ticks.
        const BOOL resized = !pendingTakeover && row.end > _sourceAnchor->end + pixel && delta > 0 &&
            fabs(row.y - _sourceAnchor->y) < pixel / 2 &&
            fabs(row.end - _sourceAnchor->end - delta) <= pixel * (1 + 1.0 / 1024);
        if (translated || resized) return row;

        if (!_motionLink) continue;
        std::optional<double> unroundedDelta;
        if (_unroundedMountY) unroundedDelta = *_unroundedMountY - _sourceOffset.y;
        if (legendlist::matchesCoastTranslation(_sourceAnchor->y, _sourceAnchor->end, row.y, row.end, delta,
                                                scroll.contentSize.height - _sourceContentHeight, unroundedDelta, scale) &&
            coversViewport(coverage, scroll, offset.y)) return row;
    }
    return std::nullopt;
}

- (BOOL)retargetMountedCoast:(UIScrollView *)scroll {
    const CGPoint offset = scroll.contentOffset;
    if (!_mountedOffset || !CGPointEqualToPoint(offset, *_mountedOffset)) return NO;
    const auto anchor = [self mountedCoastAnchor:offset scroll:scroll];
    if (!anchor) return NO;

    // Fabric shifted the same visible row. This offset change spends no momentum.
    const CGFloat delta = offset.y - _sourceOffset.y;
    _sourceAnchor = anchor;
    _mountedOffset.reset();
    _unroundedMountY.reset();
    // A translated anchor alone does not establish coverage of the whole viewport.
    _sourceOffset = offset;
    _sourceContentHeight = scroll.contentSize.height;
    _coastEnd = clampOffset(scroll, _coastEnd + delta);
    if (_prepareTimer) {
        _awaitingSourcePresentation = YES;
        [self retargetPreparation:_target + delta];
    }
    return YES;
}

// Fabric can commit the offset, row positions and row sizes in separate mounts.
// Keep the same step until coverage returns, without extending the deadline on each mount.
- (void)awaitCoastLayout {
    UIScrollView *scroll = _scroll;
    const BOOL mountCorrection = _mountedOffset && CGPointEqualToPoint(*_mountedOffset, scroll.contentOffset) &&
        _sourceOffset.x == scroll.contentOffset.x && CGSizeEqualToSize(_viewportSize, scroll.bounds.size) &&
        UIEdgeInsetsEqualToEdgeInsets(_insets, scroll.adjustedContentInset);
    if (!_motionLink || _coastMustReachEnd || (![self hasOriginalGeometry:scroll] && !mountCorrection) ||
        !legendlist::waitForCoastLayout(_coastResizeDeadline, CACurrentMediaTime(), coastResizeWait)) {
        [self cancelMotion];
    }
}

- (BOOL)waitForCoastResize:(const Coverage &)coverage scroll:(UIScrollView *)scroll {
    if (!_sourceAnchor || (!_coastMountedSinceStep && !_coastResizeDeadline)) return NO;
    const CGFloat pixel = 1 / scroll.window.screen.scale;
    const Row *anchor = nullptr;
    for (const Row &row : coverage.rows) {
        if (row.tag == _sourceAnchor->tag && row.index == _sourceAnchor->index &&
            fabs(row.y - _sourceAnchor->y) < pixel / 2 && row.end > _sourceAnchor->end + pixel) {
            anchor = &row;
        } else if (anchor && row.index == anchor->index + 1 && fabs(row.y - _sourceAnchor->end) < pixel / 2) {
            // The anchor grew, but Fabric has yet to reposition its successor.
            [self awaitCoastLayout];
            return YES;
        }
    }
    return NO;
}

// Preparation can also advance from a mount or timer between display ticks.
- (BOOL)coastLayoutExpired {
    return _coastResizeDeadline && CACurrentMediaTime() >= _coastResizeDeadline;
}

- (void)stepMotion:(CADisplayLink *)link {
    if (_mounting || _motionLink != link) return;
    UIScrollView *scroll = _scroll;
    if (![self hasCurrentScroll:scroll] || scroll.tracking || scroll.panGestureRecognizer.numberOfTouches) {
        [self cancelMotion];
        return;
    }
    // Back-to-back retargets can return before the coverage checks below.
    if ([self coastLayoutExpired]) {
        [self cancelMotion];
        return;
    }
    if (_prepareTimer) {
        if (_awaitingSourcePresentation || _coastResizeDeadline || ![self hasOriginalGeometry:scroll]) {
            [self advancePreparation];
        }
        _coastMountedSinceStep = NO;
        return;
    }
    const BOOL retargeted = ![self hasOriginalGeometry:scroll];
    if (retargeted) {
        const auto oldAnchor = _sourceAnchor;
        const CGFloat oldY = _sourceOffset.y;
        if (![self retargetMountedCoast:scroll]) {
            [self awaitCoastLayout];
            return;
        }
        // A matching translation preserves the presented row's position in the viewport.
        if (!canAdvanceRetargetedCoast(scroll, oldY, *oldAnchor, *_sourceAnchor)) {
            _coastMountedSinceStep = NO;
            return;
        }
    }
    CGFloat y = scroll.contentOffset.y;
    if (!retargeted) {
        CALayer *presentation = scroll.layer.presentationLayer;
        // A second write can otherwise replace a ready step before Core Animation presents it.
        if (presentation && fabs(presentation.bounds.origin.y - y) > coverageTolerance) return;
    }

    CGFloat stride = CGRectGetHeight(scroll.bounds) * motionViewportFraction;
    const CGFloat decay = -log(scroll.decelerationRate);
    const CGFloat milliseconds = 1000 * (link.targetTimestamp - link.timestamp);
    // Only a landed step spends momentum time. A slower mount cannot enlarge the next step.
    const CGFloat remaining = _coastEnd - y;
    const CGFloat distance = MIN(stride, fabs(_velocity) * -expm1(-decay * milliseconds) / decay);
    const CGFloat step = MIN(fabs(remaining), _coastMustReachEnd ? MAX(distance, 24) : distance);
    _stepVelocity = copysign(MAX(0, fabs(_velocity) - step * decay), remaining);
    const CGFloat target = clampOffset(scroll, y + copysign(step, remaining));
    if (_coastMustReachEnd ? sameOffsetPixel(scroll, target, y) : fabs(target - y) < .01) {
        [self cancelMotion];
        return;
    }

    auto coverage = coverageInScrollView(_owner);
    const BOOL waiting = [self waitForCoastResize:coverage scroll:scroll];
    _coastMountedSinceStep = NO;
    if (waiting) return;
    if (retargeted && !coversRange(coverage, scroll, y, y + CGRectGetHeight(scroll.bounds), 0, true)) return;
    if (auto offset = [self coveredLanding:coverage scroll:scroll target:target]) {
        _coastResizeDeadline = 0;
        BOOL landed = [self applyCoveredOffset:*offset];
        if (_motionLink == link) {
            if (landed) [self captureCoastAnchor:coverage scroll:scroll];
            [self finishMotionStep:landed];
        }
    } else if (retargeted) {
        // The source is covered again. Only the next landing needs to wait a tick.
        _coastResizeDeadline = 0;
        return;
    } else if (coversViewport(coverage, scroll, y)) {
        _coastResizeDeadline = 0;
        [self beginPreparation:target];
        if (_motionLink == link) [self advanceCoveredCoastPrefix:coverage scroll:scroll first:YES];
    } else {
        [self awaitCoastLayout];
    }
}

- (void)takeOverCoast:(UIScrollView *)scroll {
    if (@available(iOS 17.4, *)) {
        const CGFloat y = scroll.contentOffset.y;
        const CGFloat remaining = _coastEnd - y;
        const CGFloat preparedDistance = _target - y;
        const BOOL canContinue = _coastMustReachEnd ?
            preparedDistance * remaining > 0 && fabs(preparedDistance) <= fabs(remaining) :
            fabs(_velocity) > minimumCoastVelocity && preparedDistance * _velocity > 0 &&
                (_coastEnd - _target) * _velocity > 0;
        if (!_motionLink && scroll.decelerating && !scroll.tracking && !scroll.pagingEnabled &&
            canContinue && (_coastMustReachEnd ? y == clampOffset(scroll, y) : isWithinScrollBounds(scroll, y))) {
            // A mount can temporarily uncover the held position. Stopping UIKit here would
            // cancel both coasts before the next mount can restore coverage.
            if (!_coastMustReachEnd && !coversViewport(coverageInScrollView(_owner), scroll, y)) return;

            // Resume from the speed at the held offset after UIKit's native clock stops.
            NSTimer *timer = _prepareTimer;
            _takingOverCoast = YES;
            [scroll stopScrollingAndZooming];
            _takingOverCoast = NO;
            if (_prepareTimer != timer) return;
            if (!scroll.decelerating && scroll.contentOffset.y == y) {
                const CGFloat decay = -log(scroll.decelerationRate);
                _velocity = legendlist::coastTakeoverVelocity(_velocity, remaining, decay, _coastMustReachEnd);
                _stepVelocity = copysign(MAX(0, fabs(_velocity) - fabs(preparedDistance) * decay), remaining);
                _deferredMomentumEnd = YES;
                [self startCoast];
            } else if (_deferredMomentumEnd) {
                [self cancelMotion];
            }
        }
    }
}

- (void)advancePreparation {
    UIScrollView *scroll = _scroll;
    NSTimer *timer = _prepareTimer;
    if (_mounting || _applyingOffset || !timer) return;
    if ([self coastLayoutExpired] || ![self hasCurrentScroll:scroll] || (scroll.tracking && !scroll.dragging) ||
        scroll.panGestureRecognizer.state == UIGestureRecognizerStateCancelled) {
        [self cancelMotion];
        return;
    }
    if (![self hasOriginalGeometry:scroll]) {
        if (![self retargetMountedCoast:scroll]) {
            [self awaitCoastLayout];
            return;
        }
        if (_motionLink) return;
    }
    // UIKit may finish between mounts. A late commit must land the last proposal,
    // never a skipped frame from the middle of the animation.
    if (_animationProposal && !isAnimatedScroll(scroll)) {
        [self retargetPreparation:clampOffset(scroll, *_animationProposal)];
    }
    if (_target != clampOffset(scroll, _target)) {
        [self cancelMotion];
        return;
    }

    const BOOL couldTakeOver = !_motionLink;
    [self takeOverCoast:scroll];
    if (_prepareTimer != timer || ![self hasOriginalGeometry:scroll]) return;

    if (_awaitingSourcePresentation) {
        if (!hasPresentedOffset(scroll, _sourceOffset.y)) return;
        _awaitingSourcePresentation = NO;
    }

    auto coverage = coverageInScrollView(_owner);
    if ([self waitForCoastResize:coverage scroll:scroll]) return;
    if (!coversViewport(coverage, scroll, _sourceOffset.y)) {
        if (_motionLink) [self awaitCoastLayout];
        return;
    }
    _coastResizeDeadline = 0;
    if (auto offset = [self coveredLanding:coverage scroll:scroll target:_target]) {
        CADisplayLink *link = _motionLink;
        BOOL landed = [self applyCoveredOffset:*offset];
        if (_prepareTimer != timer) return;
        if (landed && _motionLink && !_coastMustReachEnd) {
            const CGFloat spent = fabs(scroll.contentOffset.y - _sourceOffset.y);
            _stepVelocity = copysign(MAX(0, fabs(_velocity) + spent * log(scroll.decelerationRate)), _velocity);
        }
        if (landed) [self captureCoastAnchor:coverage scroll:scroll];
        [self finishPreparation:landed];
        if (_motionLink == link) [self finishMotionStep:landed];
    } else {
        [self advanceCoveredCoastPrefix:coverage scroll:scroll first:couldTakeOver];
    }
}

- (void)applyInteractiveOffset:(CGPoint)offset withSetter:(void (^)(void))setter {
    UIScrollView *scroll = _scroll;
    if (_applyingOffset || _mounting || _takingOverCoast || usesNativeSnapMotion(scroll) ||
        (!scroll.dragging && !scroll.decelerating && !isAnimatedScroll(scroll)) ||
        !std::isfinite(offset.y) || offset.x != scroll.contentOffset.x || ![self hasCurrentScroll:scroll]) {
        NSTimer *timer = _prepareTimer;
        CADisplayLink *link = _motionLink;
        const BOOL mounted = _sourceAnchor && !_applyingOffset && !_takingOverCoast &&
            _coastMountedSinceStep && offset.y != _sourceOffset.y;
        const CGPoint before = scroll.contentOffset;
        const auto previousMounted = _mountedOffset;
        const auto previousUnroundedY = _unroundedMountY;
        setter();
        if (mounted && _motionLink == link && _prepareTimer == timer) {
            const CGPoint actual = scroll.contentOffset;
            if (_motionLink) {
                if (CGPointEqualToPoint(before, actual)) return;
                // The outer setter can wrap a bounds write. Continue from the evidence before it ran.
                auto unroundedBefore = previousUnroundedY;
                if (CGPointEqualToPoint(before, _sourceOffset)) {
                    unroundedBefore = before.y;
                } else if (!previousMounted || !CGPointEqualToPoint(before, *previousMounted)) {
                    unroundedBefore.reset();
                }
                const CGFloat scale = scroll.window.screen.scale;
                if (unroundedBefore && before.x == actual.x && offset.x == actual.x &&
                    fabs(offset.y - actual.y) * scale > 1.0 / 1024 &&
                    actual.y == round(offset.y * scale) / scale) {
                    _unroundedMountY = *unroundedBefore + (offset.y - before.y);
                } else {
                    _unroundedMountY.reset();
                }
            }
            _mountedOffset = actual;
        }
        return;
    }

    // UIKit can start an animation without calling setContentOffset:animated:.
    // Release any held fling before accepting the first animation frame.
    if ((_motionLink || (_prepareTimer && !_animationProposal)) && isAnimatedScroll(scroll)) [self cancelMotion];

    const CGFloat y = scroll.contentOffset.y;
    const BOOL decelerating = scroll.decelerating;
    const BOOL pagingCoast = decelerating && scroll.pagingEnabled;
    const BOOL customCoast = decelerating && !pagingCoast;
    if (customCoast && !_motionLink && _sourceAnchor && _coastMountedSinceStep &&
        _prepareTimer && _scheduledAdvanceTimer == _prepareTimer &&
        !scroll.tracking && !scroll.panGestureRecognizer.numberOfTouches) {
        // RN's scroll observer may run after ours. Keep this hold until queued advance
        // can rebase it, including when UIKit proposes another momentum offset.
        const CGFloat scale = scroll.window.screen.scale;
        const CGPoint corrected = CGPointMake(offset.x, round(offset.y * scale) / scale);
        if (!_mountedOffset && CGPointEqualToPoint(scroll.contentOffset, _sourceOffset) &&
            corrected.y != y && [self mountedCoastAnchor:corrected scroll:scroll]) {
            NSTimer *timer = _prepareTimer;
            _applyingOffset = YES;
            setter();
            _applyingOffset = NO;
            if (_prepareTimer == timer && scroll.contentOffset.y != y) _mountedOffset = scroll.contentOffset;
        }
        return;
    }
    if (fabs(offset.y - y) < .01) {
        if (scroll.dragging && !pagingCoast) [self finishPreparation:NO];
        setter();
        return;
    }
    if (_prepareTimer && (![self hasOriginalGeometry:scroll] || _target != clampOffset(scroll, _target))) {
        [self finishPreparation:NO];
    }
    if (_prepareTimer && customCoast && !scroll.dragging) {
        // Keep the first still-current target while UIKit advances its clock.
        if (!_limitCoastStep) [self scheduleAdvance];
        _limitCoastStep = YES;
        return;
    }

    auto coverage = coverageInScrollView(_owner);
    const CGFloat stride = CGRectGetHeight(scroll.bounds) * motionViewportFraction;
    const CGFloat proposed = _limitCoastStep && customCoast ? std::clamp(offset.y, y - stride, y + stride) : offset.y;
    const BOOL covered = coversViewport(coverage, scroll, proposed);
    if (covered) {
        if (_distance > 0 && !_prepareTimer && !_motionLink && (scroll.dragging || customCoast)) {
            [self requestWindow:coverage scroll:scroll offset:proposed];
        }
        _hasCoveredViewport = YES;
        if (proposed == offset.y) {
            _applyingOffset = YES;
            setter();
            _applyingOffset = NO;
        } else {
            [self applyCoveredOffset:proposed];
        }
        [self finishPreparation:fabs(scroll.contentOffset.y - proposed) <= coverageTolerance];
    } else if (_prepareTimer) {
        // Keep one frame pinned while UIKit advances its clock. Retargeting
        // on every tick can starve a render that takes longer than one frame.
        if (_animationProposal && isAnimatedScroll(scroll)) {
            _animationProposal = proposed;
        } else {
            [self retargetPreparation:clampOffset(scroll, proposed)];
        }
    } else {
        if (!_hasCoveredViewport && !coversViewport(coverage, scroll, y)) {
            setter();
            return;
        }
        _hasCoveredViewport = YES;
        CGFloat target = customCoast ? std::clamp(proposed, y - stride, y + stride) : proposed;
        if (customCoast && _coastMustReachEnd) {
            target = std::clamp(target, MIN(y, _coastEnd), MAX(y, _coastEnd));
            if (target == y) return;
        }
        if (@available(iOS 17.4, *)) {
            // Fabric can correct the offset before the first takeover.
            if (customCoast && !_motionLink && !_coastMustReachEnd &&
                fabs(_velocity) > minimumCoastVelocity && isWithinScrollBounds(scroll, y)) {
                _sourceAnchor = rowAtOffset(coverage, y);
            }
        }
        if (isAnimatedScroll(scroll)) _animationProposal = proposed;
        [self beginPreparation:clampOffset(scroll, target)];
        if (customCoast) {
            _limitCoastStep = YES;
            [self scheduleAdvance];
        }
    }
}

@end

#else

@interface LegendListSynchronousScroll : RCTViewComponentView
@end

@implementation LegendListSynchronousScroll

+ (ComponentDescriptorProvider)componentDescriptorProvider {
    return concreteComponentDescriptorProvider<LegendListSynchronousScrollComponentDescriptor>();
}

@end

#endif
#endif
