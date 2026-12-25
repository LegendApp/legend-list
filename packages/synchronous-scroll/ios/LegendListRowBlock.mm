#if RCT_NEW_ARCH_ENABLED

#import <React/RCTViewComponentView.h>
#include <react/renderer/components/LegendListSynchronousScrollSpec/ComponentDescriptors.h>

using namespace facebook::react;

// The Apple component registry is shared. iOS uses a layer translation instead.
@interface LegendListRowBlock : RCTViewComponentView
@end

@implementation LegendListRowBlock
+ (ComponentDescriptorProvider)componentDescriptorProvider {
    return concreteComponentDescriptorProvider<LegendListRowBlockComponentDescriptor>();
}
@end

#endif
