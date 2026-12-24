package com.margelo.nitro.tiongseng.documenttracker

import com.facebook.react.BaseReactPackage
import com.facebook.react.bridge.NativeModule
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.module.model.ReactModuleInfoProvider

/**
 * Registers the Nitro C++ library. The DocumentTracker HybridObject itself is
 * created from JS with NitroModules.createHybridObject("DocumentTracker").
 */
class DocumentTrackerPackage : BaseReactPackage() {
  override fun getModule(
    name: String,
    reactContext: ReactApplicationContext,
  ): NativeModule? = null

  override fun getReactModuleInfoProvider(): ReactModuleInfoProvider =
    ReactModuleInfoProvider { HashMap() }

  companion object {
    init {
      DocumentTrackerOnLoad.initializeNative()
    }
  }
}
