NSMapTable<NSScrollView *, LegendListSynchronousScroll *> *scrollControllers() {
    static auto *controllers = [NSMapTable<NSScrollView *, LegendListSynchronousScroll *> weakToWeakObjectsMapTable];
    return controllers;
}

// Mouse coalescing belongs to the process. At most one gesture can own it.
__weak LegendListSynchronousScroll *pacingOwner;
__weak LegendListSynchronousScroll *idleOwner;
__weak LegendListSynchronousScroll *coastOwner;

bool endsGesture(NSEvent *event) {
    return event.momentumPhase != NSEventPhaseNone || (event.phase & (NSEventPhaseEnded | NSEventPhaseCancelled));
}

bool pacingEnabled() {
    static const bool enabled = ![NSUserDefaults.standardUserDefaults boolForKey:@"LegendListDisablePacing"];
    return enabled;
}

// Only attached lists need synchronous clip proposals. Leave the Fabric class
// and its existing instances alone, including custom and KVO subclasses.
Class listScrollClass() {
    static Class cls = []() -> Class {
        Class base = NSClassFromString(@"RCTEnhancedScrollView");
        SEL move = @selector(scrollClipView:toPoint:);
        SEL responsive = @selector(isCompatibleWithResponsiveScrolling);
        Method method = class_getInstanceMethod(base, move);
        Method policy = class_getClassMethod(base, responsive);
        if (!method || !policy) return Nil;

        Class child = objc_allocateClassPair(base, "LegendListPacedScrollView", 0);
        if (!child) return Nil;
        auto original = reinterpret_cast<void (*)(id, SEL, NSClipView *, NSPoint)>(method_getImplementation(method));
        class_addMethod(child, move, imp_implementationWithBlock(^(NSScrollView *scroll, NSClipView *clip, NSPoint point) {
            if (![[scrollControllers() objectForKey:scroll] holdScrollToPoint:point inClip:clip]) {
                original(scroll, move, clip, point);
            }
        }), method_getTypeEncoding(method));
        if (pacingEnabled()) {
            class_addMethod(object_getClass(child), responsive, imp_implementationWithBlock(^BOOL(id) {
                return NO;
            }), method_getTypeEncoding(policy));
        }
        objc_registerClassPair(child);
        return child;
    }();
    return cls;
}

id listWheelMonitor;

void startWheelMonitor() {
    if (listWheelMonitor || !pacingEnabled()) return;
    listWheelMonitor = [NSEvent addLocalMonitorForEventsMatchingMask:NSEventMaskScrollWheel handler:^NSEvent *(NSEvent *event) {
        [coastOwner cancelCoast];
        LegendListSynchronousScroll *controller = pacingOwner;
        // After a rest, resume only over the same list and in the same gesture.
        LegendListSynchronousScroll *idle = idleOwner;
        idleOwner = nil;
        const bool resume = idle && event.phase == NSEventPhaseChanged && !endsGesture(event);
        if (resume || (event.phase & NSEventPhaseBegan)) {
            [controller stopPacing];
            if (!event.hasPreciseScrollingDeltas || !event.window.isKeyWindow) return event;
            NSView *root = event.window.contentView;
            NSPoint at = [root.superview convertPoint:event.locationInWindow fromView:nil];
            NSView *hit = [root hitTest:at];
            controller = [scrollControllers() objectForKey:hit.enclosingScrollView];
            if (resume && controller != idle) return event;
        }
        return controller ? [controller paceWheel:event] : event;
    }];
}

bool attachListScroll(NSScrollView *scroll, LegendListSynchronousScroll *controller) {
    Class child = listScrollClass();
    if (!child || object_getClass(scroll) != class_getSuperclass(child) ||
        class_getInstanceSize(child) != class_getInstanceSize(object_getClass(scroll)) ||
        [scrollControllers() objectForKey:scroll]) return false;
    object_setClass(scroll, child);
    [scrollControllers() setObject:controller forKey:scroll];
    startWheelMonitor();
    return true;
}

void detachListScroll(NSScrollView *scroll, LegendListSynchronousScroll *controller) {
    if (!scroll || [scrollControllers() objectForKey:scroll] != controller) return;
    [scrollControllers() removeObjectForKey:scroll];
    if (object_getClass(scroll) == listScrollClass()) {
        object_setClass(scroll, class_getSuperclass(listScrollClass()));
    }
    if (listWheelMonitor && !scrollControllers().count) {
        [NSEvent removeMonitor:listWheelMonitor];
        listWheelMonitor = nil;
    }
}
