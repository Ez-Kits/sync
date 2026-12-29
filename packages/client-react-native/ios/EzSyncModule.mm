#import <EzSyncSpec/EzSyncSpec.h>
#import <React/RCTInvalidating.h>

#if __has_include(<EzSyncReactNative/EzSyncReactNative-Swift.h>)
#import <EzSyncReactNative/EzSyncReactNative-Swift.h>
#else
#import "EzSyncReactNative-Swift.h"
#endif

/// Carries messages between JavaScript and the engine. `codegenConfig` in package.json names it.
@interface EzSyncModule : NativeEzSyncSpecBase <NativeEzSyncSpec, RCTInvalidating>
@end

@implementation EzSyncModule {
  EzSyncBridge *_bridge;
}

+ (NSString *)moduleName
{
  return @"EzSync";
}

+ (BOOL)requiresMainQueueSetup
{
  return NO;
}

- (instancetype)init
{
  if (self = [super init]) {
    __weak EzSyncModule *weakSelf = self;
    _bridge = [[EzSyncBridge alloc] initOnMessage:^(NSString *message) {
      [weakSelf emitOnMessage:message];
    }];
  }
  return self;
}

- (void)send:(NSString *)message
{
  [_bridge send:message];
}

/// The app reloads its JavaScript, or closes.
- (void)invalidate
{
  [_bridge shutdown];
}

- (std::shared_ptr<facebook::react::TurboModule>)getTurboModule:
    (const facebook::react::ObjCTurboModule::InitParams &)params
{
  return std::make_shared<facebook::react::NativeEzSyncSpecJSI>(params);
}

@end
