#import <UIKit/UIKit.h>
#import <React/RCTDefaultReactNativeFactoryDelegate.h>
#import <React/RCTReactNativeFactory.h>

@interface FixtureDelegate : RCTDefaultReactNativeFactoryDelegate
@property(nonatomic, strong) UIWindow *window;
@property(nonatomic, strong) RCTReactNativeFactory *factory;
@end

@implementation FixtureDelegate
- (NSURL *)bundleURL {
    return [NSBundle.mainBundle URLForResource:@"main" withExtension:@"jsbundle"];
}

- (NSDictionary *)thirdPartyFabricComponents {
    Class controller = NSClassFromString(@"LegendListSynchronousScroll");
    Class sticky = NSClassFromString(@"LegendListStickyHeader");
    if (!controller || !sticky) return @{};
    return @{@"LegendListSynchronousScroll": controller, @"LegendListStickyHeader": sticky, @"LegendListRowBlock": NSClassFromString(@"LegendListRowBlock")};
}

- (BOOL)application:(UIApplication *)application didFinishLaunchingWithOptions:(NSDictionary *)options {
    self.window = [[UIWindow alloc] initWithFrame:UIScreen.mainScreen.bounds];
    self.factory = [[RCTReactNativeFactory alloc] initWithDelegate:self];
    [self.factory startReactNativeWithModuleName:@"Fixture" inWindow:self.window launchOptions:options];
    return YES;
}
@end

int main(int argc, char *argv[]) {
    @autoreleasepool {
        return UIApplicationMain(argc, argv, nil, NSStringFromClass(FixtureDelegate.class));
    }
}
