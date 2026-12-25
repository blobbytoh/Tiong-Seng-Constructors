#pragma once

#include "HybridDocumentTrackerSpec.hpp"
#include <memory>

namespace margelo::nitro::tiongseng::documenttracker {

/**
 * Native OpenCV document detector and tracker for iOS (C++).
 *
 * Phase 2: Y plane -> Gaussian blur -> adaptive Canny -> morphology close ->
 * contours -> polygon approximation -> convex quad -> ordered corners,
 * orientation and perspective metrics.
 *
 * Phase 3: Lucas-Kanade optical flow with a forward-backward check, RANSAC
 * homography on tracked inliers, periodic re-detection and feature refill.
 * Kalman smoothing and the SEARCHING / TRACKING / REACQUIRING / LOST state
 * machine live in TypeScript so both platforms share the same behaviour.
 */
class HybridDocumentTracker final : public HybridDocumentTrackerSpec {
public:
  HybridDocumentTracker();
  ~HybridDocumentTracker() override;

  DocumentFrameResult processFrame(
      const std::shared_ptr<ArrayBuffer>& luma,
      double width,
      double height,
      double bytesPerRow,
      double timestampMs) override;

  void reset() override;

  std::shared_ptr<Promise<RectifyResult>> rectifyDocument(
      const std::string& inputPath,
      const std::string& outputPath,
      const std::string& enhancedPath) override;

private:
  struct Impl;
  std::unique_ptr<Impl> impl_;
};

} // namespace margelo::nitro::tiongseng::documenttracker
