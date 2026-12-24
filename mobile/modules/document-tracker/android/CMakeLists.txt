project(DocumentTracker)
cmake_minimum_required(VERSION 3.9.0)

set (PACKAGE_NAME DocumentTracker)
set (CMAKE_VERBOSE_MAKEFILE ON)
set (CMAKE_CXX_STANDARD 20)

# The OpenCV work is in Kotlin for Android. This library only contains the
# Nitro bindings and the JNI bridge for the DocumentTracker HybridObject.
add_library(${PACKAGE_NAME} SHARED
        src/main/cpp/cpp-adapter.cpp
)

# Enable React Native's official C++ flags.
if(DEFINED REACT_ANDROID_DIR AND EXISTS "${REACT_ANDROID_DIR}/../ReactCommon/cmake-utils/react-native-flags.cmake")
        set(REACT_COMMON_DIR ${REACT_ANDROID_DIR}/../ReactCommon)
        include(${REACT_COMMON_DIR}/cmake-utils/react-native-flags.cmake)
        target_compile_reactnative_options(${PACKAGE_NAME} PRIVATE)
else()
        target_compile_definitions(${PACKAGE_NAME} PRIVATE RN_SERIALIZABLE_STATE)
endif()

# Generated Nitro bindings (adds the OnLoad source and C++ specs).
include(${CMAKE_SOURCE_DIR}/../nitrogen/generated/android/DocumentTracker+autolinking.cmake)

include_directories(
        "src/main/cpp"
)

find_library(LOG_LIB log)

target_link_libraries(
        ${PACKAGE_NAME}
        ${LOG_LIB}
        android
)
