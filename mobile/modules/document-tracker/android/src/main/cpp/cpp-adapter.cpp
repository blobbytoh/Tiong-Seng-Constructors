#include <jni.h>
#include <fbjni/fbjni.h>
#include "DocumentTrackerOnLoad.hpp"

JNIEXPORT jint JNICALL JNI_OnLoad(JavaVM* vm, void*) {
  return facebook::jni::initialize(vm, []() {
    margelo::nitro::tiongseng::documenttracker::registerAllNatives();
  });
}
