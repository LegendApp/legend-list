#if RCT_NEW_ARCH_ENABLED

#import <React/RCTScrollViewComponentView.h>
#include <algorithm>
#include <react/renderer/components/LegendListSynchronousScrollSpec/ComponentDescriptors.h>
#include <react/renderer/components/LegendListSynchronousScrollSpec/Props.h>

using namespace facebook::react;

@interface LegendListStickyHeader : RCTViewComponentView <UIScrollViewDelegate>
@end

@implementation LegendListStickyHeader {
    __weak RCTScrollViewComponentView *_owner;
}

+ (ComponentDescriptorProvider)componentDescriptorProvider {
    return concreteComponentDescriptorProvider<LegendListStickyHeaderComponentDescriptor>();
}

- (instancetype)initWithFrame:(CGRect)frame {
    if (self = [super initWithFrame:frame]) {
        static const auto defaults = std::make_shared<const LegendListStickyHeaderProps>();
        _props = defaults;
    }
    return self;
}

// Keep the row in layout. Only the distance it has pinned belongs to the transform.
- (void)updatePin {
    const auto &props = static_cast<const LegendListStickyHeaderProps &>(*_props);
    CGFloat pin = _owner ? std::min(props.stickyLimit, std::max(0., _owner.scrollView.contentOffset.y - props.stickyStart)) : 0;
    if (self.transform.ty != pin) self.transform = CGAffineTransformMakeTranslation(0, pin);
}

- (void)didMoveToWindow {
    [super didMoveToWindow];
    [_owner.scrollViewDelegateSplitter removeDelegate:self];
    _owner = self.window ? [RCTScrollViewComponentView findScrollViewComponentViewForView:self] : nil;
    [_owner.scrollViewDelegateSplitter addDelegate:self];
    [self updatePin];
}

- (void)scrollViewDidScroll:(UIScrollView *)scrollView {
    [self updatePin];
}

- (void)finalizeUpdates:(RNComponentViewUpdateMask)updateMask {
    [super finalizeUpdates:updateMask];
    [self updatePin];
}

- (void)prepareForRecycle {
    [_owner.scrollViewDelegateSplitter removeDelegate:self];
    _owner = nil;
    self.transform = CGAffineTransformIdentity;
    [super prepareForRecycle];
}

@end
#endif
