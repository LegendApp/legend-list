#import <TargetConditionals.h>

#if RCT_NEW_ARCH_ENABLED

#import <React/RCTScrollViewComponentView.h>
#import <React/RCTEnhancedScrollView.h>
#import <QuartzCore/QuartzCore.h>
#import <UIKit/UIGestureRecognizerSubclass.h>
#import <objc/runtime.h>

#import <React/RCTBridgeModule.h>
#include <mutex>
#include <unordered_map>
#include "CoastPacing.h"
#include "InitialPlacement.h"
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

namespace {
// JS must never wait on the main queue or touch a UIView. Only publish values
// copied on the UI thread, keyed by the Fabric scroll host and data generation.
struct ScrollSample { double generation, height, offset; };
std::mutex sampleLock;
std::unordered_map<NSInteger, ScrollSample> samples;
}

@interface LegendListScrollPosition : NSObject <RCTBridgeModule>
@end

@implementation LegendListScrollPosition
RCT_EXPORT_MODULE()
+ (BOOL)requiresMainQueueSetup { return NO; }
RCT_EXPORT_BLOCKING_SYNCHRONOUS_METHOD(read:(double)tag generation:(double)generation height:(double)height) {
    std::lock_guard<std::mutex> guard(sampleLock);
    auto it = samples.find((NSInteger)tag);
    if (it == samples.end() || it->second.generation != generation || fabs(it->second.height - height) >= 1) return nil;
    return @(it->second.offset);
}
@end

#if !TARGET_OS_MACCATALYST && !TARGET_OS_TV && !TARGET_OS_VISION

namespace {
using legendlist::coverageTolerance;
using legendlist::Row;
constexpr CFTimeInterval pinRefreshInterval = .4;
constexpr CFTimeInterval coastResizeWait = .12;
constexpr CGFloat motionViewportFraction = .85;

struct Coverage {
    std::vector<Row> rows;
    CGRect rowExtent = CGRectNull;
    __weak UIView *layer = nil;
};

std::optional<Row> rowAtOffset(const Coverage &coverage, CGFloat y) {
    for (const Row &row : coverage.rows) {
        if (row.y <= y && y < row.end) return row;
    }
    return std::nullopt;
}

// Share one coordinate conversion across ordinary rows. Transformed layers use UIKit per row.
std::optional<CGPoint> rowLayerOrigin(UIView *layer, UIScrollView *scroll, CGRect frame) {
    for (UIView *view = layer; view != scroll; view = view.superview) {
        if (!view || !CATransform3DIsIdentity(view.layer.transform) ||
            !CATransform3DIsIdentity(view.layer.sublayerTransform)) return std::nullopt;
    }
    const CGPoint origin = layer.bounds.origin;
    return CGPointMake(frame.origin.x - origin.x, frame.origin.y - origin.y);
}

void collectCoverage(UIView *view, UIScrollView *scroll, CGRect clip, Coverage &coverage,
                     std::optional<CGPoint> origin = std::nullopt) {
    if ([view isKindOfClass:UIScrollView.class] ||
        [view isKindOfClass:RCTScrollViewComponentView.class]) return;

    NSString *identifier = [view isKindOfClass:RCTViewComponentView.class] ?
        ((RCTViewComponentView *)view).nativeId : nil;
    const bool layer = [identifier isEqualToString:@"legend-list-sync-row-layer"];
    CGRect frame = CGRectNull;
    if (layer) {
        coverage.layer = view;
        frame = [view convertRect:view.bounds toView:scroll];
        if (CGRectGetHeight(frame) > 0) coverage.rowExtent = frame;
    }
    if (view.hidden || view.alpha <= .01) return;

    NSString *prefix = @"legend-list-sync-row:";
    if ([identifier hasPrefix:prefix]) {
        char *suffix;
        const long index = std::strtol(identifier.UTF8String + prefix.length, &suffix, 10);
        if (*suffix == ':') {
            // The marker carries a pinned header's inline position in the row layer.
            const CGRect bounds = view.bounds;
            const CGFloat x = view.layer.position.x - CGRectGetWidth(bounds) * view.layer.anchorPoint.x;
            const CGFloat y = std::strtod(suffix + 1, nullptr);
            frame = [view.superview convertRect:CGRectMake(x, y, CGRectGetWidth(bounds), CGRectGetHeight(bounds))
                                         toView:scroll];
        } else if (origin && CATransform3DIsIdentity(view.layer.transform)) {
            frame = CGRectOffset(view.frame, origin->x, origin->y);
        } else {
            frame = [view convertRect:view.bounds toView:scroll];
        }
        const bool emptyRow = CGRectGetHeight(frame) == 0 && CGRectGetWidth(frame) > 0 &&
            CGRectGetMinY(frame) >= CGRectGetMinY(clip) && CGRectGetMinY(frame) <= CGRectGetMaxY(clip) &&
            CGRectGetMaxX(frame) > CGRectGetMinX(clip) && CGRectGetMinX(frame) < CGRectGetMaxX(clip);
        if (!emptyRow) frame = CGRectIntersection(frame, clip);
        if (emptyRow || !CGRectIsEmpty(frame)) {
            coverage.rows.push_back({CGRectGetMinY(frame), CGRectGetMaxY(frame), index, view.tag});
        }
        return;
    }

    if (view.clipsToBounds) {
        if (!layer) frame = [view convertRect:view.bounds toView:scroll];
        clip = CGRectIntersection(clip, frame);
    }
    if (CGRectIsEmpty(clip)) return;
    const auto childOrigin = layer ? rowLayerOrigin(view, scroll, frame) : std::nullopt;
    for (UIView *child in view.subviews) collectCoverage(child, scroll, clip, coverage, childOrigin);
}

Coverage coverageInScrollView(RCTScrollViewComponentView *owner) {
    Coverage coverage;
    collectCoverage(owner.containerView, owner.scrollView, CGRectInfinite, coverage);
    legendlist::orderRows(coverage.rows);
    return coverage;
}

// Scrolling changes the bounds origin, but leaves the layer in content coordinates.
// UIKit can change the clip or transform above the rows between Fabric transactions.
bool canReuseLayer(const Coverage &coverage, UIScrollView *scroll) {
    UIView *layer = coverage.layer;
    for (UIView *v = layer; v != scroll; v = v.superview) {
        if (!v || v.hidden || v.alpha <= .01 || v.clipsToBounds ||
            !CATransform3DIsIdentity(v.layer.transform) || !CATransform3DIsIdentity(v.layer.sublayerTransform) ||
            v.layer.animationKeys.count) return false;
    }
    return layer && CGRectEqualToRect(coverage.rowExtent, [layer convertRect:layer.bounds toView:scroll]);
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

CGFloat farthestCoveredOffset(const Coverage &coverage, UIScrollView *scroll, CGFloat source, CGFloat target) {
    const CGFloat height = CGRectGetHeight(scroll.bounds);
    const CGFloat scale = scroll.window.screen.scale;
    // Check the swept range so a gap cannot be skipped as it leaves the viewport.
    const auto coveredThrough = [&](CGFloat y) {
        return coversRange(coverage, scroll, MIN(source, y), MAX(source, y) + height, 0, true);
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
    CFTimeInterval _placementUntil;
    BOOL _confirmedPlacement;
    NSMapTable<UIView *, NSArray *> *_preview;
    __weak UIView *_revealedLayer;
    Coverage _cache;
    bool _valid;
    CGSize _boundsSize, _contentSize;
    BOOL _applyingOffset;
    BOOL _limitCoastStep;
    BOOL _hasCoveredViewport;
    LegendListScrollTouchObserver *_touchObserver;
    legendlist::CoastPacing _coast;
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
    _sourceAnchor.reset();
    _coastMountedSinceStep = NO;
    _coastResizeDeadline = 0;
    [self emitPrepareScroll:NO landed:landed];
}

- (void)cancelMotion {
    _pendingWindow = NO;
    _samples = 0;
    [self finishPreparation:NO];
    _coast = {};
    _limitCoastStep = NO;
}

- (void)detachScroll {
    _valid = false;
    [self cancelMotion];
    UIScrollView *scroll = _scroll;
    if (scroll && controllerForScroll(scroll) == self) {
        {
            std::lock_guard<std::mutex> guard(sampleLock);
            samples.erase(_owner.tag);
        }
        [scrollControllers() removeObjectForKey:scroll];
        Class restored = scrollClassPreservingKeyboard(
            object_getClass(scroll), _gatedClass, class_getSuperclass(_gatedClass));
        if (restored) object_setClass(scroll, restored);
    }
    if (_touchObserver) [scroll removeGestureRecognizer:_touchObserver];
    _touchObserver = nil;
    RCTGenericDelegateSplitter *splitter = _owner.scrollViewDelegateSplitter;
    [splitter removeDelegate:self];
    _owner = nil;
    _scroll = nil;
    _limitCoastStep = NO;
    _hasCoveredViewport = NO;
}

- (RCTScrollViewComponentView *)scrollOwner {
    UIView *candidate = self.superview;
    while (candidate && (_scrollTag ? candidate.tag != _scrollTag :
                         ![candidate isKindOfClass:RCTScrollViewComponentView.class])) candidate = candidate.superview;
    return [candidate isKindOfClass:RCTScrollViewComponentView.class] ? (RCTScrollViewComponentView *)candidate : nil;
}

- (void)resolveScroll {
    if (self.window && _owner && _owner.tag == _scrollTag && _owner.window == self.window &&
        [self isDescendantOfView:_owner]) return;

    [self detachScroll];
    if (!self.window || !_scrollTag) return;

    RCTScrollViewComponentView *owner = [self scrollOwner];
    if (!owner) return;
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
    [self scrollViewDidScroll:scroll];
    [splitter addDelegate:self];
    _touchObserver = [LegendListScrollTouchObserver new];
    _touchObserver.cancelsTouchesInView = NO;
    __weak LegendListSynchronousScroll *weakSelf = self;
    _touchObserver.onTouch = ^{
        LegendListSynchronousScroll *controller = weakSelf;
        if (controller) controller->_placementUntil = 0;
        [controller cancelMotion];
    };
    [scroll addGestureRecognizer:_touchObserver];
}

- (void)didMoveToWindow {
    [super didMoveToWindow];
    [self resolveScroll];
    [self checkInitialPlacement:YES];
}

- (void)prepareForRecycle {
    [self clearInitialPreview];
    [self detachScroll];
    _placementUntil = 0;
    _revealedLayer = nil;
    _scrollTag = 0;
    _generation = 0;
    _mounting = NO;
    [super prepareForRecycle];
}

- (void)updateProps:(const Props::Shared &)props oldProps:(const Props::Shared &)oldProps {
    const auto &previous = static_cast<const LegendListSynchronousScrollProps &>(*_props);
    const auto &next = static_cast<const LegendListSynchronousScrollProps &>(*props);
    if (previous.initialPlacement.offset != next.initialPlacement.offset ||
        previous.initialPlacement.height != next.initialPlacement.height ||
        previous.initialPlacement.content != next.initialPlacement.content || _generation != next.generation) {
        if (next.initialPlacement.pending) _revealedLayer.alpha = 0;
        _confirmedPlacement = NO;
    }
    if (!previous.initialEnd.count && next.initialEnd.count) _placementUntil = CACurrentMediaTime() + .45;
    [super updateProps:props oldProps:oldProps];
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
        _generation = next.generation;
    }
    if (!next.initialPlacement.pending) _revealedLayer = nil;
    if (_scrollTag != next.scrollTag) {
        _confirmedPlacement = NO;
        _placementUntil = next.initialPlacement.height > 0 ? CACurrentMediaTime() + .45 : 0;
        [self detachScroll];
        _scrollTag = next.scrollTag;
        [self resolveScroll];
    }
}

- (void)mountingTransactionWillMount:(const MountingTransaction &)transaction
                withSurfaceTelemetry:(const SurfaceTelemetry &)telemetry {
    _mounting = YES;
    [self clearInitialPreview];
    if (_valid) {
        // A recycled view can change identity without changing its size or the number of children.
        auto relevant = [](const ShadowView &v) {
            return v.props && v.props->nativeId.starts_with("legend-list-sync-row");
        };
        for (const auto &m : transaction.getMutations()) {
            if (relevant(m.oldChildShadowView) || relevant(m.newChildShadowView)) {
                _valid = false;
                break;
            }
        }
    }
    if (_sourceAnchor) _coastMountedSinceStep = YES;
}

- (void)mountingTransactionDidMount:(const MountingTransaction &)transaction
               withSurfaceTelemetry:(const SurfaceTelemetry &)telemetry {
    _mounting = NO;
    [self resolveScroll];
    [self checkInitialPlacement:YES];
    if (_scroll) [self scrollViewDidScroll:_scroll];
    [self scheduleAdvance];
}

// Only change presentation between Fabric transactions. Restore the exact
// previous values before Fabric measures, recycles or repositions any row.
- (void)clearInitialPreview {
    for (UIView *view in _preview) {
        NSArray *original = [_preview objectForKey:view];
        view.center = [original[0] CGPointValue];
        view.alpha = [original[1] doubleValue];
    }
    _preview = nil;
}

- (void)previewView:(UIView *)view at:(CGFloat)y {
    [_preview setObject:@[[NSValue valueWithCGPoint:view.center], @(view.alpha)] forKey:view];
    view.center = CGPointMake(view.center.x, y + view.bounds.size.height * .5);
    view.alpha = 1;
}

- (void)previewInitialEnd:(RCTScrollViewComponentView *)owner {
    const auto &props = static_cast<const LegendListSynchronousScrollProps &>(*_props);
    const auto &seed = props.initialEnd;
    if (!seed.count || _preview) return;
    UIScrollView *scroll = owner.scrollView;
    UIView *layer = coverageInScrollView(owner).layer;
    const CGFloat height = scroll.bounds.size.height;
    const CGFloat content = scroll.contentSize.height;
    if (!layer || layer.alpha != 0 || !UIEdgeInsetsEqualToEdgeInsets(scroll.adjustedContentInset, UIEdgeInsetsZero) ||
        !legendlist::atInitialTarget(layer.bounds.size.height, content) ||
        !rowLayerOrigin(layer, scroll, [layer convertRect:layer.bounds toView:scroll]) ||
        !legendlist::atInitialTarget([layer convertPoint:CGPointZero toView:scroll].y, 0)) return;

    NSMutableDictionary<NSNumber *, UIView *> *rows = [NSMutableDictionary dictionary];
    NSMutableIndexSet *sticky = [NSMutableIndexSet indexSet];
    UIView *header = nil;
    UIView *footer = nil;
    for (UIView *view in layer.subviews) {
        if (![view isKindOfClass:RCTViewComponentView.class] || view.hidden || view.bounds.size.width <= 0) return;
        NSString *name = ((RCTViewComponentView *)view).nativeId;
        if (!CGAffineTransformIsIdentity(view.transform) &&
            ![view isKindOfClass:NSClassFromString(@"LegendListStickyHeader")]) return;
        if ([name isEqualToString:@"ll-header"]) header = view;
        else if ([name isEqualToString:@"ll-footer"]) footer = view;
        else if ([name hasPrefix:@"legend-list-sync-row:"]) {
            NSArray<NSString *> *parts = [name componentsSeparatedByString:@":"];
            NSNumber *key = @(parts[1].integerValue);
            if (rows[key] || key.integerValue < 0 || key.integerValue >= seed.count) return;
            if (parts.count == 3) [sticky addIndex:key.unsignedIntegerValue];
            rows[key] = view;
        } else return;
    }
    if (seed.header != (header != nil) || seed.footer != (footer != nil)) return;
    // A pinned date can be mounted far before the measured suffix. It belongs
    // to the sticky controller and contributes no inline height here.
    int first = seed.count;
    while (first && rows[@(first - 1)]) --first;
    for (NSNumber *index in rows)
        if (index.integerValue < first && ![sticky containsIndex:index.unsignedIntegerValue]) return;
    std::vector<double> sizes;
    for (int i = first; i < seed.count; ++i) {
        UIView *row = rows[@(i)];
        if (!row || row.bounds.size.width < scroll.bounds.size.width - 1) return;
        sizes.push_back(row.bounds.size.height);
    }
    const CGFloat edge = footer.bounds.size.height;
    const auto top = legendlist::initialSuffixTop(height, content, seed.bottom,
        header ? CGRectGetMaxY(header.frame) : 0, edge, seed.count, sizes);
    if (!top) return;
    const CGFloat target = content - height;
    // Fabric may coalesce JS measurements into the first mount. In that case
    // leave row positions to Fabric and confirm only a matching end request.
    if (props.initialPlacement.pending) {
        const auto &placement = props.initialPlacement;
        auto issued = legendlist::initialTarget(placement.offset, placement.height, placement.content,
                                                height, content, placement.follow);
        if (!issued || !legendlist::atInitialTarget(*issued, target)) return;
    }
    if (!legendlist::atInitialTarget(scroll.contentOffset.y, target))
        [scroll setContentOffset:CGPointMake(scroll.contentOffset.x, target) animated:NO];
    if (props.initialPlacement.pending || !legendlist::atInitialTarget(scroll.contentOffset.y, target)) return;
    _preview = [NSMapTable weakToStrongObjectsMapTable];
    CGFloat y = *top;
    for (int i = first; i < seed.count; ++i) {
        UIView *row = rows[@(i)];
        const CGFloat pinned = [sticky containsIndex:i] ? std::max(y, target) : y;
        [self previewView:row at:pinned - row.transform.ty];
        y += row.bounds.size.height;
    }
    if (footer) [self previewView:footer at:y];
    [self previewView:layer at:layer.frame.origin.y];
}

// Fabric can attach the controller after the viewport has already resized.
- (void)checkInitialPlacement:(BOOL)resize {
    if (!_placementUntil || _mounting || !_eventEmitter) return;
    if (CACurrentMediaTime() >= _placementUntil) {
        _placementUntil = 0;
        return;
    }
    // Rows can already be laid out before the scroll delegate attaches to the window.
    RCTScrollViewComponentView *owner = _owner ?: [self scrollOwner];
    UIScrollView *scroll = owner.scrollView;
    if (!scroll) return;
    if (scroll.tracking || scroll.decelerating || isAnimatedScroll(scroll)) {
        _placementUntil = 0;
        return;
    }
    const auto &placement = static_cast<const LegendListSynchronousScrollProps &>(*_props).initialPlacement;
    const CGFloat height = scroll.bounds.size.height;
    if (resize && !_confirmedPlacement) [self previewInitialEnd:owner];
    const auto goal = legendlist::initialTarget(placement.offset, placement.height, placement.content, height,
                                               scroll.contentSize.height,
                                               placement.follow && scroll.adjustedContentInset.bottom == 0);
    if (!goal) return;
    const CGFloat target = *goal;
    if (resize && target != placement.offset && legendlist::atInitialTarget(scroll.contentOffset.y, placement.offset)) {
        [scroll setContentOffset:CGPointMake(scroll.contentOffset.x, target) animated:NO];
    }
    if (!placement.pending || _confirmedPlacement || !legendlist::atInitialTarget(scroll.contentOffset.y, target)) return;
    UIView *layer = coverageInScrollView(owner).layer;
    if (!layer) return;
    // Reveal in the confirmed mount. React takes over opacity on acknowledgement.
    layer.alpha = 1;
    _revealedLayer = layer;
    _confirmedPlacement = YES;
    static_cast<const LegendListSynchronousScrollEventEmitter &>(*_eventEmitter).onInitialPlacement({
        .generation = _generation, .offset = placement.offset, .height = height, .content = placement.content,
    });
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

- (void)scrollViewDidScroll:(UIScrollView *)scroll {
    if (scroll != _scroll || !_scrollTag) return;
    if (_placementUntil && !_confirmedPlacement) [self checkInitialPlacement:NO];
    const ScrollSample sample{_generation, scroll.bounds.size.height, scroll.contentOffset.y};
    std::lock_guard<std::mutex> guard(sampleLock);
    samples[_scrollTag] = sample;
}

- (void)scrollViewWillBeginDragging:(UIScrollView *)scrollView {
    [self cancelMotion];
    _hasCoveredViewport = NO;
}

- (void)scrollViewDidEndDragging:(UIScrollView *)scroll willDecelerate:(BOOL)decelerate {
    if (!decelerate || scroll.pagingEnabled || hasSnapTarget((RCTEnhancedScrollView *)scroll)) {
        [self finishPreparation:NO];
    } else {
        _coast.begin(scroll.contentOffset.y, scroll.window.screen.maximumFramesPerSecond);
    }
}

- (void)scrollViewDidEndDecelerating:(UIScrollView *)scroll {
    // A held page or snap follows the final UIKit proposal, even on a late mount.
    if (!scroll.pagingEnabled && !hasSnapTarget((RCTEnhancedScrollView *)scroll)) [self finishPreparation:NO];
    _coast = {};
    _limitCoastStep = NO;
}

- (void)applyProgrammaticOffset:(void (^)(void))apply {
    if (!_applyingOffset && (!_mounting || _sourceAnchor)) [self cancelMotion];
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

- (CGFloat)coastBudget:(const Coverage &)coverage scroll:(UIScrollView *)scroll target:(CGFloat)target {
    const CGFloat y = scroll.contentOffset.y;
    const CGFloat end = y + copysign(2 * scroll.bounds.size.height, target - y);
    const CGFloat edge = farthestCoveredOffset(coverage, scroll, y, end);
    return _coast.budget(y, target, edge, CACurrentMediaTime());
}

- (void)advanceCoveredPrefix:(const Coverage &)coverage scroll:(UIScrollView *)scroll limit:(CGFloat)limit {
    NSTimer *timer = _prepareTimer;
    const CGFloat y = scroll.contentOffset.y;
    const CGFloat partial = farthestCoveredOffset(coverage, scroll, y, limit);
    if (fabs(partial - y) < 1) return;
    const BOOL landed = [self applyCoveredOffset:partial];
    if (_prepareTimer != timer) return;
    if (!landed) {
        [self cancelMotion];
        return;
    }
    _sourceOffset = scroll.contentOffset;
    _sourceAnchor = rowAtOffset(coverage, _sourceOffset.y);
    _sourceContentHeight = scroll.contentSize.height;
    _unroundedMountY.reset();
    _awaitingSourcePresentation = YES;
}

- (const Coverage &)rows {
    UIScrollView *scroll = _scroll;
    const CGSize bounds = scroll.bounds.size, content = scroll.contentSize;
    const bool ordinary = [self.nativeId isEqualToString:@"legend-list-sync-cache"] &&
        scroll.minimumZoomScale == 1 && scroll.maximumZoomScale == 1;
    if (_valid && !canReuseLayer(_cache, scroll)) _valid = false;
    if (!_valid || !CGSizeEqualToSize(bounds, _boundsSize) || !CGSizeEqualToSize(content, _contentSize) || !ordinary) {
        _cache = coverageInScrollView(_owner);
        _boundsSize = bounds;
        _contentSize = content;
        _valid = ordinary && !_mounting && canReuseLayer(_cache, scroll);
    }
    return _cache;
}

- (std::optional<Row>)mountedCoastAnchor:(CGPoint)offset scroll:(UIScrollView *)scroll {
    if (!_sourceAnchor || offset.x != _sourceOffset.x || !CGSizeEqualToSize(_viewportSize, scroll.bounds.size) ||
        !UIEdgeInsetsEqualToEdgeInsets(_insets, scroll.adjustedContentInset)) return std::nullopt;

    const CGFloat delta = offset.y - _sourceOffset.y;
    const CGFloat target = _target + delta;
    if (!isWithinScrollBounds(scroll, offset.y) || (_prepareTimer && target != clampOffset(scroll, target))) return std::nullopt;
    if (!scroll.decelerating || scroll.tracking || scroll.panGestureRecognizer.numberOfTouches) return std::nullopt;
    const auto &coverage = [self rows];
    if (!coversViewport(coverage, scroll, offset.y)) return std::nullopt;
    const CGFloat scale = scroll.window.screen.scale;
    const CGFloat pixel = 1 / scale;
    for (const Row &row : coverage.rows) {
        if (row.tag != _sourceAnchor->tag || row.index != _sourceAnchor->index ||
            row.y > offset.y || row.end <= offset.y) continue;
        const BOOL translated = fabs(row.y - _sourceAnchor->y - delta) < pixel / 2 &&
            fabs(row.end - _sourceAnchor->end - delta) < pixel / 2;
        // Fabric can grow the row and adjust the offset between two display ticks.
        const BOOL resized = row.end > _sourceAnchor->end + pixel && delta > 0 &&
            fabs(row.y - _sourceAnchor->y) < pixel / 2 &&
            fabs(row.end - _sourceAnchor->end - delta) <= pixel * (1 + 1.0 / 1024);
        if (translated || resized) return row;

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
    _coast.translate(delta);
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
    if (!scroll.decelerating || (![self hasOriginalGeometry:scroll] && !mountCorrection) ||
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

    if (_awaitingSourcePresentation) {
        if (!hasPresentedOffset(scroll, _sourceOffset.y)) return;
        _awaitingSourcePresentation = NO;
    }

    const auto &coverage = [self rows];
    if ([self waitForCoastResize:coverage scroll:scroll]) return;
    if (!coversViewport(coverage, scroll, _sourceOffset.y)) {
        if (_sourceAnchor) [self awaitCoastLayout];
        return;
    }
    _coastResizeDeadline = 0;
    if (_coast.frame && scroll.decelerating && !scroll.tracking && !scroll.panGestureRecognizer.numberOfTouches) {
        const CGFloat y = scroll.contentOffset.y;
        if (!hasPresentedOffset(scroll, y)) return;
        const CGFloat budget = [self coastBudget:coverage scroll:scroll target:_target];
        if (fabs(_target - y) > budget || !coversViewport(coverage, scroll, _target)) {
            [self advanceCoveredPrefix:coverage scroll:scroll limit:std::clamp(_target, y - budget, y + budget)];
            return;
        }
    } else if (!coversViewport(coverage, scroll, _target)) {
        return;
    }
    const BOOL landed = [self applyCoveredOffset:_target];
    if (_prepareTimer == timer) [self finishPreparation:landed];
}

- (void)applyInteractiveOffset:(CGPoint)offset withSetter:(void (^)(void))setter {
    UIScrollView *scroll = _scroll;
    if (_applyingOffset || _mounting || usesNativeSnapMotion(scroll) ||
        (!scroll.dragging && !scroll.decelerating && !isAnimatedScroll(scroll)) ||
        !std::isfinite(offset.y) || offset.x != scroll.contentOffset.x || ![self hasCurrentScroll:scroll]) {
        NSTimer *timer = _prepareTimer;
        const BOOL mounted = _sourceAnchor && !_applyingOffset &&
            _coastMountedSinceStep && offset.y != _sourceOffset.y;
        const CGPoint before = scroll.contentOffset;
        const auto previousMounted = _mountedOffset;
        const auto previousUnroundedY = _unroundedMountY;
        setter();
        if (mounted && _prepareTimer == timer) {
            const CGPoint actual = scroll.contentOffset;
            if (CGPointEqualToPoint(before, actual)) return;
            auto unroundedBefore = previousUnroundedY;
            if (CGPointEqualToPoint(before, _sourceOffset)) {
                unroundedBefore = before.y;
            } else if (!previousMounted || !CGPointEqualToPoint(before, *previousMounted)) {
                unroundedBefore.reset();
            }
            const CGFloat scale = scroll.window.screen.scale;
            if (unroundedBefore && before.x == actual.x && offset.x == actual.x &&
                fabs(offset.y - actual.y) * scale > 1.0 / 1024 && actual.y == round(offset.y * scale) / scale) {
                _unroundedMountY = *unroundedBefore + (offset.y - before.y);
            } else {
                _unroundedMountY.reset();
            }
            _mountedOffset = actual;
        }
        return;
    }

    // UIKit can start an animation without calling setContentOffset:animated:.
    // Release any held fling before accepting the first animation frame.
    if ((_prepareTimer && !_animationProposal) && isAnimatedScroll(scroll)) [self cancelMotion];

    const CGFloat y = scroll.contentOffset.y;
    // Dragging may remain true throughout deceleration. Finger contact ends pacing.
    const BOOL coast = scroll.decelerating && !scroll.pagingEnabled && !hasSnapTarget((RCTEnhancedScrollView *)scroll) &&
        !scroll.tracking && !scroll.panGestureRecognizer.numberOfTouches;
    if (coast && _sourceAnchor && _coastMountedSinceStep &&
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
        if (scroll.dragging && !scroll.decelerating) [self finishPreparation:NO];
        setter();
        return;
    }
    if (_prepareTimer && (![self hasOriginalGeometry:scroll] || _target != clampOffset(scroll, _target))) {
        [self finishPreparation:NO];
    }
    if (coast) {
        if (!_coast.frame) _coast.begin(y, scroll.window.screen.maximumFramesPerSecond);
        _coast.propose(y, offset.y, CACurrentMediaTime());
        if (_prepareTimer) {
            [self scheduleAdvance];
            _limitCoastStep = YES;
            return;
        }
    }

    const auto &coverage = [self rows];
    const CGFloat stride = CGRectGetHeight(scroll.bounds) * motionViewportFraction;
    const CGFloat proposed = _limitCoastStep && coast && _coast.behind ?
        std::clamp(offset.y, y - stride, y + stride) : offset.y;
    const BOOL covered = coversViewport(coverage, scroll, proposed);
    if (coast) {
        const CGFloat budget = [self coastBudget:coverage scroll:scroll target:proposed];
        if (covered && _coast.behind && fabs(proposed - y) > budget) {
            if (!hasPresentedOffset(scroll, y)) return;
            const CGFloat step = y + copysign(budget, proposed - y);
            if (coversRange(coverage, scroll, MIN(y, step), MAX(y, step) + scroll.bounds.size.height, 0, true)) {
                if (_distance > 0) [self requestWindow:coverage scroll:scroll offset:proposed];
                [self applyCoveredOffset:step];
                return;
            }
        }
    }
    if (covered) {
        if (_distance > 0 && !_prepareTimer && (scroll.dragging || coast)) {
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
        const CGFloat target = coast ? std::clamp(proposed, y - stride, y + stride) : proposed;
        if (coast && isWithinScrollBounds(scroll, y)) {
            _sourceAnchor = rowAtOffset(coverage, y);
            _sourceContentHeight = scroll.contentSize.height;
        }
        if (isAnimatedScroll(scroll)) _animationProposal = proposed;
        [self beginPreparation:clampOffset(scroll, target)];
        if (coast) {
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
