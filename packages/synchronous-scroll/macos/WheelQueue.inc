static constexpr NSTimeInterval gestureTimeout = .125;

- (void)armWheelDeadline {
    // A gesture at the scroll limit may never propose an offset.
    NSEvent *first = _queuedWheels.firstObject;
    int64_t interval = NSEC_PER_SEC / (self.window.screen.maximumFramesPerSecond ?: 60);
    dispatch_after(dispatch_time(DISPATCH_TIME_NOW, interval), dispatch_get_main_queue(), ^{
        if (self->_queuedWheels.firstObject == first) {
            self->_forwardedWheel = nil;
            [self flushWheels];
        }
    });
}

- (void)flushWheels {
    while (_queuedWheels.count) {
        NSEvent *event = _queuedWheels.firstObject;
        if (endsGesture(event)) {
            // AppKit can replace a pending delta with the first momentum step
            // if both the change and the end arrive in the same display tick.
            if (_forwardedWheel) [self armWheelDeadline];
            else [self stopPacing];
            return;
        }
        [_queuedWheels removeObjectAtIndex:0];
        if (event.scrollingDeltaY != 0) _forwardedWheel = event;
        [_scroll scrollWheel:event];
    }
}

- (void)stopPacing {
    if (pacingOwner != self) return;
    pacingOwner = nil;
    [_wheelExpiry invalidate];
    _wheelExpiry = nil;
    [NSNotificationCenter.defaultCenter removeObserver:self name:NSWindowDidResignKeyNotification object:nil];
    if (_restoreCoalescing) NSEvent.mouseCoalescingEnabled = YES;
    NSArray<NSEvent *> *remaining = _queuedWheels;
    _queuedWheels = nil;
    _forwardedWheel = nil;
    if ([self hasAttachedScroll]) {
        for (NSEvent *event in remaining) {
            // A queued cancellation bypasses the normal wheel monitor.
            if (event.phase & NSEventPhaseCancelled) [self finishPreparation:NO];
            [_scroll scrollWheel:event];
        }
    }
}

- (void)windowResigned:(NSNotification *)notification {
    [self stopPacing];
}

- (NSEvent *)paceWheel:(NSEvent *)event {
    const bool ending = endsGesture(event);
    if (event.window != self.window || !event.hasPreciseScrollingDeltas ||
        (!ending && !(event.phase & (NSEventPhaseBegan | NSEventPhaseChanged | NSEventPhaseStationary)))) {
        [self stopPacing];
        return event;
    }
    if (!_queuedWheels) {
        if (ending || ![self hasAttachedScroll] || std::abs(event.scrollingDeltaX) > std::abs(event.scrollingDeltaY) ||
            NSHeight(_scroll.documentView.bounds) <= NSHeight(_clip.bounds)) return event;
        pacingOwner = self;
        _restoreCoalescing = NSEvent.mouseCoalescingEnabled;
        if (_restoreCoalescing) NSEvent.mouseCoalescingEnabled = NO;
        _queuedWheels = [NSMutableArray array];

        [NSNotificationCenter.defaultCenter addObserver:self selector:@selector(windowResigned:)
                                                  name:NSWindowDidResignKeyNotification object:self.window];
        // A device can stop sending deltas without a terminal phase.
        _wheelExpiry = [NSTimer timerWithTimeInterval:gestureTimeout repeats:NO block:^(NSTimer *timer) {
            if (self->_wheelExpiry != timer) return;
            idleOwner = self;
            [self stopPacing];
        }];
        [NSRunLoop.mainRunLoop addTimer:_wheelExpiry forMode:NSRunLoopCommonModes];
    } else if (_queuedWheels.count && event.timestamp - _queuedWheels.firstObject.timestamp > .05) {
        // A hidden or stalled display must not build up a queue of old input.
        [self stopPacing];
        return event;
    }
    _wheelExpiry.fireDate = [NSDate dateWithTimeIntervalSinceNow:gestureTimeout];
    // Keep the first event on the normal responder path. A clip proposal
    // acknowledges it, so well-spaced events need no extra frame of latency.
    if (_queuedWheels.count || (_forwardedWheel && (ending || event.scrollingDeltaY != 0))) {
        [_queuedWheels addObject:event];
        if (_queuedWheels.count == 1) [self armWheelDeadline];
        return nil;
    }
    if (ending) [self stopPacing];
    else if (event.scrollingDeltaY != 0) _forwardedWheel = event;
    return event;
}
