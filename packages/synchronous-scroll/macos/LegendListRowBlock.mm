#import <TargetConditionals.h>

#if TARGET_OS_OSX && RCT_NEW_ARCH_ENABLED

#import <React/RCTViewComponentView.h>
#include <react/renderer/components/LegendListSynchronousScrollSpec/ComponentDescriptors.h>
#include <react/renderer/components/LegendListSynchronousScrollSpec/Props.h>

using namespace facebook::react;

@interface LegendListRowBlock : RCTViewComponentView
@end

@implementation LegendListRowBlock

+ (ComponentDescriptorProvider)componentDescriptorProvider {
    return concreteComponentDescriptorProvider<LegendListRowBlockComponentDescriptor>();
}

- (instancetype)initWithFrame:(CGRect)frame {
    if (self = [super initWithFrame:frame]) {
        static const auto defaults = std::make_shared<const LegendListRowBlockProps>();
        _props = defaults;
    }
    return self;
}

// Keep Yoga's subtree near zero. AppKit uses doubles for both hit testing and accessibility.
- (void)finalizeUpdates:(RNComponentViewUpdateMask)updateMask {
    [super finalizeUpdates:updateMask];
    const auto &props = static_cast<const LegendListRowBlockProps &>(*_props);
    NSPoint origin = NSMakePoint(_layoutMetrics.frame.origin.x, _layoutMetrics.frame.origin.y + props.blockOffset);
    if (!NSEqualPoints(self.frame.origin, origin)) [self setFrameOrigin:origin];
}

@end
#endif
