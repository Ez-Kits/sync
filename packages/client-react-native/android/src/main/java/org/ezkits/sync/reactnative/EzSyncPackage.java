package org.ezkits.sync.reactnative;

import com.facebook.react.BaseReactPackage;
import com.facebook.react.bridge.NativeModule;
import com.facebook.react.bridge.ReactApplicationContext;
import com.facebook.react.module.model.ReactModuleInfo;
import com.facebook.react.module.model.ReactModuleInfoProvider;
import java.util.Map;

/** Gives React Native the module. Autolinking finds this class. */
public final class EzSyncPackage extends BaseReactPackage {
  @Override
  public NativeModule getModule(String name, ReactApplicationContext context) {
    return name.equals(EzSyncModule.NAME) ? new EzSyncModule(context) : null;
  }

  @Override
  public ReactModuleInfoProvider getReactModuleInfoProvider() {
    ReactModuleInfo info =
        new ReactModuleInfo(
            EzSyncModule.NAME, EzSyncModule.class.getName(), false, false, false, true);
    return () -> Map.of(EzSyncModule.NAME, info);
  }
}
