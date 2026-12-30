#import <TargetConditionals.h>

#if TARGET_OS_OSX && RCT_NEW_ARCH_ENABLED

#import "PreparationSource.h"
#import <QuartzCore/CABase.h>
#import <QuartzCore/CATransaction.h>
#import <React/RCTScrollViewComponentView.h>
#import <React/UIView+ComponentViewProtocol.h>
#import <objc/runtime.h>

#include <cmath>
#include <vector>
#include <react/renderer/components/LegendListSynchronousScrollSpec/ComponentDescriptors.h>
#include <react/renderer/components/LegendListSynchronousScrollSpec/EventEmitters.h>
#include <react/renderer/components/LegendListSynchronousScrollSpec/Props.h>

using namespace facebook::react;

// The generated Apple component provider registers both views. macOS uses Animated for pinning.
@interface LegendListStickyHeader : RCTViewComponentView
@end

@implementation LegendListStickyHeader
+ (ComponentDescriptorProvider)componentDescriptorProvider {
    return concreteComponentDescriptorProvider<LegendListStickyHeaderComponentDescriptor>();
}
@end

@interface LegendListSynchronousScroll : RCTViewComponentView <RCTMountingTransactionObserving>
- (BOOL)holdScrollToPoint:(NSPoint)point inClip:(NSClipView *)clip;
- (NSEvent *)paceWheel:(NSEvent *)event;
- (void)stopPacing;
- (void)cancelCoast;
@end

namespace {
using legendlist::coverageTolerance;
constexpr NSTimeInterval wheelTimeout = .25;
// Match the lifetime of the rows pinned by SynchronousScroll.tsx.
constexpr NSTimeInterval scrollbarRetryInterval = .5;

using legendlist::Row;

void collectRows(NSView *view, NSView *document, NSRect viewport, std::vector<Row> &rows, NSRect &rowExtent) {
    if (view.hidden || view.alphaValue <= .01 || [view isKindOfClass:NSScrollView.class] ||
        [view isKindOfClass:RCTScrollViewComponentView.class]) return;

    NSRect frame = [document convertRect:view.bounds fromView:view];
    if ([view isKindOfClass:RCTViewComponentView.class]) {
        NSString *nativeId = ((RCTViewComponentView *)view).nativeId;
        if ([nativeId isEqualToString:@"legend-list-sync-row-layer"]) rowExtent = frame;
        NSString *prefix = @"legend-list-sync-row:";
        if ([nativeId hasPrefix:prefix]) {
            NSRect visible = NSIntersectionRect(frame, viewport);
            if (!NSIsEmptyRect(visible)) {
                rows.push_back({NSMinY(visible), NSMaxY(visible), [nativeId substringFromIndex:prefix.length].integerValue});
            }
            return;
        }
    }

    if (view.clipsToBounds) viewport = NSIntersectionRect(viewport, frame);
    if (NSIsEmptyRect(viewport)) return;
    for (NSView *child in view.subviews) collectRows(child, document, viewport, rows, rowExtent);
}

bool coversViewport(NSView *document, NSRect viewport, bool scrollerSource = false) {
    if (NSIsEmptyRect(viewport)) return false;
    std::vector<Row> rows;
    NSRect rowExtent = viewport;
    collectRows(document, document, viewport, rows, rowExtent);
    // Padding and headers outside the virtualized layer have no rows to prepare.
    viewport = NSIntersectionRect(viewport, rowExtent);
    return legendlist::hasRowCoverage(viewport, rows, scrollerSource);
}

#include "WheelPacing.inc"

RCTScrollViewComponentView *findScrollView(NSView *root, NSInteger tag) {
    for (NSView *view = root; view; view = view.superview) {
        if ([view isKindOfClass:RCTScrollViewComponentView.class] &&
            ((RCTScrollViewComponentView *)view).reactTag.integerValue == tag) {
            return (RCTScrollViewComponentView *)view;
        }
    }
    return nil;
}
}

@implementation LegendListSynchronousScroll {
    __weak RCTScrollViewComponentView *_owner;
    __weak RCTUIScrollView *_scroll;
    __weak NSClipView *_clip;
    __weak NSScroller *_scroller;
    SEL _scrollerAction;
    NSInteger _scrollTag;
    double _generation;
    BOOL _mounting;
    BOOL _handlingScrollerAction;
    BOOL _duplicateRelease;
    legendlist::ThumbDrag _thumbDrag;
    legendlist::ScrollerRelease _release;
    BOOL _applyingOffset;
    __weak NSEvent *_lastWheelEvent;
    NSEvent *_forwardedWheel;
    NSMutableArray<NSEvent *> *_queuedWheels;
    NSTimer *_wheelExpiry;
    BOOL _restoreCoalescing;
    NSRect _coastSource;
    CGFloat _coastDelta;
    NSTimeInterval _coastDeadline;
    id _wheelMonitor;
    legendlist::PreparationSource _source;
    legendlist::ScrollbarTarget _scrollbarTarget;
    NSRect _targetBounds;
    NSRect _targetViewport;
    NSTimer *_timer;
    legendlist::PendingMount _mount;
}

+ (ComponentDescriptorProvider)componentDescriptorProvider {
    return concreteComponentDescriptorProvider<LegendListSynchronousScrollComponentDescriptor>();
}

- (instancetype)initWithFrame:(NSRect)frame {
    if (self = [super initWithFrame:frame]) {
        static const auto defaults = std::make_shared<const LegendListSynchronousScrollProps>();
        _props = defaults;
    }
    return self;
}

- (void)emitPrepareScroll:(BOOL)active landed:(BOOL)landed {
    if (!_eventEmitter) return;
    auto &emitter = static_cast<const LegendListSynchronousScrollEventEmitter &>(*_eventEmitter);
    emitter.onPrepareScroll({
        .active = active,
        .landed = landed,
        .offset = NSMinY(_targetViewport),
        .currentOffset = _scroll.contentOffset.y,
    });
}

- (void)dealloc {
    if (_wheelMonitor) [NSEvent removeMonitor:_wheelMonitor];
}

- (void)finishPreparation:(BOOL)landed {
    if (!_timer) return;
    _release.queued.reset();
    [_timer invalidate];
    _timer = nil;
    if (_wheelMonitor) {
        [NSEvent removeMonitor:_wheelMonitor];
        _wheelMonitor = nil;
    }
    if (_source.scroller) _release.landed = landed;
    if (coastOwner == self) coastOwner = nil;
    [self emitPrepareScroll:NO landed:landed];

    // Submit after mounting unwinds. A newer landing supersedes any pending flush.
    if (landed && _source.scroller && _thumbDrag.active) {
        const NSUInteger revision = ++_thumbDrag.revision;
        const double deadline = CACurrentMediaTime() + 1.0 / (self.window.screen.maximumFramesPerSecond ?: 60);
        dispatch_async(dispatch_get_main_queue(), ^{
            if (self->_thumbDrag.revision != revision || CACurrentMediaTime() >= deadline || !self.window) return;
            [CATransaction flush];
        });
    }
}

- (BOOL)hasAttachedScroll {
    return self.window && _owner.window == self.window && _owner.reactTag.integerValue == _scrollTag &&
        [self isDescendantOf:_owner] && _owner.scrollView == _scroll && _scroll.contentView == _clip &&
        _scroll.documentView == _owner.containerView && [scrollControllers() objectForKey:_scroll] == self;
}

- (void)setDraggingThumb:(BOOL)dragging {
    if (!dragging) _release.queued.reset();
    if (!_thumbDrag.setActive(dragging)) return;
    if (!_eventEmitter) return;
    auto &emitter = static_cast<const LegendListSynchronousScrollEventEmitter &>(*_eventEmitter);
    emitter.onScrollbarDrag({.dragging = dragging == YES});
}

- (void)restoreScroller {
    [self setDraggingThumb:NO];
    NSScroller *scroller = _scroller;
    if (scroller.target == self && scroller.action == @selector(handleScroller:)) {
        scroller.target = _scroll;
        scroller.action = _scrollerAction;
    }
    _release = {};
    _scroller = nil;
    _scrollerAction = nullptr;
}

#include "WheelQueue.inc"

- (void)prepareCoastFrom:(NSClipView *)clip delta:(CGFloat)delta {
    // A queued terminal phase can combine the final delta and first coast step.
    // Refill the normal window now. Only hold the proposal if mounting falls behind.
    coastOwner = self;
    _coastSource = clip.bounds;
    _coastDelta = delta;
    _coastDeadline = CACurrentMediaTime() + .05;
    if (!_eventEmitter) return;
    auto &emitter = static_cast<const LegendListSynchronousScrollEventEmitter &>(*_eventEmitter);
    CGFloat offset = _scroll.contentOffset.y;
    emitter.onPrepareScroll({
        .content = NSHeight(_scroll.documentView.bounds),
        .viewport = NSHeight(clip.bounds),
        .epoch = _generation,
        .offset = offset,
        .currentOffset = offset,
    });
}

- (void)cancelCoast {
    if (coastOwner != self) return;
    coastOwner = nil;
    [self finishPreparation:NO];
}

- (void)detachScroll {
    if (coastOwner == self) coastOwner = nil;
    if (idleOwner == self) idleOwner = nil;
    [self stopPacing];
    [self finishPreparation:NO];
    [self restoreScroller];
    detachListScroll(_scroll, self);
    _owner = nil;
    _scroll = nil;
    _clip = nil;
    _lastWheelEvent = nil;
}

- (void)resolveScroll {
    if (![self hasAttachedScroll]) {
        [self detachScroll];
        if (!self.window || !_scrollTag) return;

        RCTScrollViewComponentView *owner = findScrollView(self.superview, _scrollTag);
        RCTUIScrollView *scroll = owner.scrollView;
        if (scroll.documentView != owner.containerView || !attachListScroll(scroll, self)) return;
        _owner = owner;
        _scroll = scroll;
        _clip = scroll.contentView;
    }

    NSScroller *scroller = _scroll.verticalScroller;
    if (_scroller == scroller && scroller.target == self && scroller.action == @selector(handleScroller:)) return;
    [self restoreScroller];
    if (scroller.target == _scroll && scroller.action) {
        _scroller = scroller;
        _scrollerAction = scroller.action;
        scroller.action = @selector(handleScroller:);
        scroller.target = self;
    }
}

- (void)viewDidMoveToWindow {
    [super viewDidMoveToWindow];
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
    if (_generation != next.generation || _scrollTag != next.scrollTag) {
        [self setDraggingThumb:NO];
        [self finishPreparation:NO];
    }
    _generation = next.generation;
    if (_scrollTag != next.scrollTag) {
        _scrollTag = next.scrollTag;
        [self resolveScroll];
    }
}

- (void)mountingTransactionWillMount:(const MountingTransaction &)transaction
                withSurfaceTelemetry:(const SurfaceTelemetry &)telemetry {
    _mounting = YES;
}

- (void)mountingTransactionDidMount:(const MountingTransaction &)transaction
               withSurfaceTelemetry:(const SurfaceTelemetry &)telemetry {
    _mounting = NO;
    [self resolveScroll];
    if (!_timer) return;

    // Several Fabric mounts can share one request. An older completion can see
    // the latest row geometry before those layers have committed.
    NSTimer *request = _timer;
    NSUInteger revision = _source.scroller ? _mount.begin() : 0;
    [CATransaction begin];
    [CATransaction setCompletionBlock:^{
        if (self->_timer != request) return;
        if (!self->_source.scroller || self->_mount.complete(revision)) [self advancePreparation:NO];
    }];
    [CATransaction commit];
}

- (void)handleScroller:(NSScroller *)sender {
    NSScrollView *target = _scroll;
    SEL action = _scrollerAction;
    if (sender != _scroller || !target || !action) return;

    NSEvent *event = NSApp.currentEvent;
    BOOL wasDuplicate = _duplicateRelease;
    _duplicateRelease = _release.action(event.type, event.locationInWindow, sender.doubleValue);
    BOOL wasHandling = _handlingScrollerAction;
    _handlingScrollerAction = YES;
    @try {
        [NSApp sendAction:action to:target from:sender];
    } @finally {
        if (event.type != NSEventTypeLeftMouseDragged) [self setDraggingThumb:NO];
        _handlingScrollerAction = wasHandling;
        _duplicateRelease = wasDuplicate;
    }
}

- (CGFloat)scrollAnchorY {
    // ScrollAdjust is the first content child, positioned beyond the viewport for RN anchoring.
    NSView *anchor = _owner.containerView.subviews.lastObject.subviews.firstObject;
    if (!anchor || !NSEqualSizes(anchor.frame.size, NSZeroSize) || NSMinY(anchor.frame) <= NSMaxY(_clip.bounds)) return NAN;
    return NSMinY(anchor.frame);
}

- (void)advancePreparation:(BOOL)timedOut {
    if (_mounting || _handlingScrollerAction || _applyingOffset) return;
    NSClipView *clip = _clip;
    RCTUIScrollView *scroll = _scroll;
    NSView *document = _owner.containerView;
    if (![self hasAttachedScroll] || (coastOwner == self && !self.window.isKeyWindow) ||
        !_source.update(clip.bounds, scroll.documentVisibleRect, NSMaxY(document.bounds), [self scrollAnchorY])) {
        [self finishPreparation:NO];
        return;
    }

    if (_source.scroller && _release.fraction == 1) {
        if (_release.retargetEnd(clip, _targetBounds)) {
            _targetViewport = [document convertRect:_targetBounds fromView:clip];
            [self emitPrepareScroll:YES landed:NO];
            return;
        }
    } else {
        const CGFloat delta = _scrollbarTarget.adjustment(_targetViewport, NSMaxY(document.bounds));
        if (delta != 0) {
            _targetBounds = NSOffsetRect(_targetBounds, 0, delta);
            _targetViewport = NSOffsetRect(_targetViewport, 0, delta);
        }
    }
    if (!NSEqualRects(_targetBounds, [clip constrainBoundsRect:_targetBounds]) ||
        !NSEqualRects(_targetViewport, [document convertRect:_targetBounds fromView:clip])) {
        [self finishPreparation:NO];
        return;
    }

    if (timedOut && _source.scroller) {
        // Only the latest mount completion can release a scrollbar jump. Preserve
        // its timer identity across the retry so a late paint can still land.
        using Timeout = legendlist::PendingMount::Timeout;
        switch (_mount.scrollbarTimeout()) {
            case Timeout::Retry:
                [self emitPrepareScroll:YES landed:NO];
                break;
            case Timeout::WaitForPaint:
                break;
            case Timeout::Cancel:
                [self finishPreparation:NO];
                break;
        }
        return;
    }

    if (timedOut) {
        NSTimer *timer = _timer;
        _applyingOffset = YES;
        [scroll scrollClipView:clip toPoint:_targetBounds.origin];
        _applyingOffset = NO;
        // Report the applied offset even if the scroll sample arrives later.
        if (_timer == timer) [self finishPreparation:YES];
        return;
    }

    if (coversViewport(document, _source.viewport, _source.scroller) && coversViewport(document, _targetViewport)) {
        NSTimer *timer = _timer;
        _applyingOffset = YES;
        [clip scrollToPoint:_targetBounds.origin];
        [scroll reflectScrolledClipView:clip];
        _applyingOffset = NO;
        if (_timer == timer) {
            const BOOL landed = std::abs(scroll.contentOffset.y - NSMinY(_targetViewport)) <= coverageTolerance;
            const auto queued = _release.queued;
            [self finishPreparation:landed];
            if (landed && queued && _thumbDrag.active && !_timer && [self hasAttachedScroll]) {
                NSRect next = clip.bounds;
                next.origin = *queued;
                _release.landed = false;
                _handlingScrollerAction = YES;
                @try {
                    [scroll scrollClipView:clip toPoint:[clip constrainBoundsRect:next].origin];
                    [scroll reflectScrolledClipView:clip];
                } @finally {
                    _handlingScrollerAction = NO;
                }
            }
        }
    }
}

- (BOOL)holdScrollToPoint:(NSPoint)point inClip:(NSClipView *)clip {
    if (clip != _clip || _mounting || _applyingOffset || ![self hasAttachedScroll]) return NO;
    // AppKit can advance the clip on a display tick without a current wheel event.
    bool coasting = false;
    if (coastOwner == self) {
        NSEvent *event = NSApp.currentEvent;
        coasting = !_handlingScrollerAction && self.window.isKeyWindow && CACurrentMediaTime() < _coastDeadline &&
            (!event || (event.type == NSEventTypeScrollWheel && endsGesture(event))) &&
            NSEqualRects(clip.bounds, _coastSource) && _coastDelta * (point.y - NSMinY(clip.bounds)) < 0;
        if (!coasting) [self cancelCoast];
    }
    if (!_handlingScrollerAction && !coasting) {
        // NSApp.currentEvent may already be the next, still queued delta.
        NSEvent *event = _queuedWheels ? _forwardedWheel : NSApp.currentEvent;
        if (_forwardedWheel && _queuedWheels.count) {
            // Let AppKit finish moving this clip before it receives more input.
            NSEvent *first = _queuedWheels.firstObject;
            const CGFloat delta = event.scrollingDeltaY;
            dispatch_async(dispatch_get_main_queue(), ^{
                if (self->_queuedWheels.firstObject != first) return;
                if ((first.phase & (NSEventPhaseEnded | NSEventPhaseCancelled)) && self->_queuedWheels.count == 1 &&
                    !self->_timer && self.window.isKeyWindow && NSEqualPoints(clip.bounds.origin, point)) {
                    [self prepareCoastFrom:clip delta:delta];
                }
                [self flushWheels];
            });
        }
        _forwardedWheel = nil;
        if (event.type != NSEventTypeScrollWheel || event == _lastWheelEvent ||
            (event.window && event.window != self.window)) return NO;

        if (event.window && event.momentumPhase == NSEventPhaseNone &&
            !NSPointInRect([clip convertPoint:event.locationInWindow fromView:nil], clip.bounds)) return NO;

        // A later programmatic scroll can still see the last wheel event as current.
        _lastWheelEvent = event;
        [self setDraggingThumb:NO];
        if (event.phase & NSEventPhaseCancelled) {
            [self finishPreparation:NO];
            return NO;
        }
        if (!legendlist::isWheelProposal(NSProcessInfo.processInfo.systemUptime - event.timestamp,
                                        event.scrollingDeltaY, point.y - NSMinY(clip.bounds))) return NO;
    }

    NSRect source = clip.bounds;
    if (point.x != NSMinX(source) || point.y == NSMinY(source) || !std::isfinite(point.y)) {
        [self finishPreparation:NO];
        return NO;
    }
    // Keep the active mount and its paint wait. Only the newest drag point
    // needs another preparation once this viewport lands.
    if (_timer && _source.scroller && _handlingScrollerAction && _release.tracking) {
        _release.queue(point, _targetBounds.origin);
        return YES;
    }
    // Let AppKit finish tracking, but preserve the anchored viewport.
    if (_duplicateRelease && !_timer) return YES;
    NSView *document = _owner.containerView;
    NSRect target = NSMakeRect(point.x, point.y, NSWidth(source), NSHeight(source));
    NSRect sourceViewport = _scroll.documentVisibleRect;
    NSRect targetViewport = [document convertRect:target fromView:clip];
    CGFloat bottom = NSMaxY(document.bounds);
    if (_timer && !_source.updateForProposal(
            {source, sourceViewport, bottom, _handlingScrollerAction == YES, [self scrollAnchorY]})) {
        [self finishPreparation:NO];
    }
    if (!NSEqualRects(target, [clip constrainBoundsRect:target]) ||
        !NSEqualRects(sourceViewport, [document convertRect:source fromView:clip])) {
        [self finishPreparation:NO];
        return NO;
    }

    if (coversViewport(document, targetViewport)) {
        if (coasting) coastOwner = nil;
        // Mouse-up can refine the target while its rows are still waiting to paint.
        if (_timer && _handlingScrollerAction && _source.scroller && _mount.pending) {
            _scrollbarTarget.reset(targetViewport, bottom, true);
            _targetBounds = target;
            _targetViewport = targetViewport;
            return YES;
        }
        [self finishPreparation:NO];
        return NO;
    }

    if (!coversViewport(document, sourceViewport, _handlingScrollerAction)) {
        [self finishPreparation:NO];
        return NO;
    }
    if (_timer && NSEqualRects(_targetBounds, target) && NSEqualRects(_targetViewport, targetViewport)) return YES;

    if (!_timer) _source = {source, sourceViewport, bottom, _handlingScrollerAction == YES, [self scrollAnchorY]};
    _scrollbarTarget.reset(targetViewport, bottom, _source.scroller);
    _targetBounds = target;
    _targetViewport = targetViewport;

    [_timer invalidate];
    _mount = {};
    __weak LegendListSynchronousScroll *weakSelf = self;
    // A cancelled gesture can end without another clip movement.
    if (!_source.scroller && !_wheelMonitor && _lastWheelEvent.phase != NSEventPhaseNone) {
        _wheelMonitor = [NSEvent addLocalMonitorForEventsMatchingMask:NSEventMaskScrollWheel handler:^NSEvent *(NSEvent *event) {
            LegendListSynchronousScroll *controller = weakSelf;
            if ((event.phase & NSEventPhaseCancelled) && (!event.window || event.window == controller.window)) {
                [controller finishPreparation:NO];
            }
            return event;
        }];
    }
    NSTimeInterval interval = _source.scroller ? scrollbarRetryInterval : wheelTimeout;
    if (coasting) interval = MAX(.001, _coastDeadline - CACurrentMediaTime());
    _timer = [NSTimer timerWithTimeInterval:interval repeats:_source.scroller block:^(NSTimer *timer) {
        LegendListSynchronousScroll *controller = weakSelf;
        if (controller && controller->_timer == timer) [controller advancePreparation:YES];
        else [timer invalidate];
    }];
    [NSRunLoop.mainRunLoop addTimer:_timer forMode:NSRunLoopCommonModes];
    if (_handlingScrollerAction && _release.tracking && !_thumbDrag.active) {
        [self setDraggingThumb:YES];
        // A canceled tracking loop may exit without delivering a mouse-up.
        if ([NSRunLoop.currentRunLoop.currentMode isEqualToString:NSEventTrackingRunLoopMode]) {
            [NSRunLoop.mainRunLoop performInModes:@[ NSDefaultRunLoopMode ] block:^{
                [weakSelf setDraggingThumb:NO];
            }];
        }
    }
    [self emitPrepareScroll:YES landed:NO];
    return YES;
}

@end

#endif
