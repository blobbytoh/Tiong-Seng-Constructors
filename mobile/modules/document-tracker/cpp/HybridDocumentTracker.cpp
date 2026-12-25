#include "HybridDocumentTracker.hpp"

#include <opencv2/opencv.hpp>

#include <algorithm>
#include <array>
#include <chrono>
#include <cmath>
#include <cstdint>
#include <memory>
#include <mutex>
#include <stdexcept>
#include <string>
#include <vector>

namespace margelo::nitro::tiongseng::documenttracker {

namespace {

// Keep these constants aligned with the Kotlin implementation.
constexpr double kMaxAnalysisSide = 1024.0;
constexpr double kMinAreaRatio = 0.06;
constexpr double kMaxAreaRatio = 0.985;
constexpr double kMinQuadFill = 0.58;
constexpr double kMinEdgeSupport = 0.10;
constexpr double kMinCornerAngleDeg = 35.0;
constexpr double kMaxAspectRatio = 6.0;
constexpr double kMinContrast = 6.0;
constexpr size_t kMaxContoursPerMask = 8;
constexpr double kMinDetectionConfidence = 0.45;
constexpr int64_t kRedetectIntervalMs = 900;
constexpr size_t kMinFeaturesToTrack = 8;
constexpr double kMinHomographyInliers = 8.0;
constexpr double kMinInlierRatio = 0.35;
constexpr size_t kRefillFeaturesBelow = 50;

struct DetectionResult {
  // Corners in downscaled analysis pixels, clockwise from top-left.
  std::vector<cv::Point2f> corners;
  double confidence = 0.0;
  // Tracked inlier points in the current frame, for optical flow.
  std::vector<cv::Point2f> inlierPoints;
};

struct QuadMetrics {
  double rotationDeg = 0.0;
  double aspectRatio = 0.0;
  double perspectiveSkew = 0.0;
};

double elapsedMs(const std::chrono::steady_clock::time_point& started) {
  const auto elapsed = std::chrono::steady_clock::now() - started;
  return std::chrono::duration<double, std::milli>(elapsed).count();
}

bool isFinitePoint(const cv::Point2f& point) {
  return std::isfinite(point.x) && std::isfinite(point.y);
}

double pointDistance(const cv::Point2f& a, const cv::Point2f& b) {
  return std::hypot(
      static_cast<double>(a.x) - static_cast<double>(b.x),
      static_cast<double>(a.y) - static_cast<double>(b.y));
}

double polygonArea(const std::vector<cv::Point2f>& corners) {
  double sum = 0.0;
  for (size_t index = 0; index < corners.size(); ++index) {
    const auto& a = corners[index];
    const auto& b = corners[(index + 1) % corners.size()];
    sum += static_cast<double>(a.x) * b.y - static_cast<double>(b.x) * a.y;
  }
  return std::abs(sum) / 2.0;
}

/**
 * Order four points clockwise, starting at the top-most (then left-most)
 * corner. Returns false for a non-convex or degenerate quad.
 */
bool orderQuad(const std::vector<cv::Point2f>& points, std::vector<cv::Point2f>& ordered) {
  if (points.size() != 4) {
    return false;
  }
  for (const auto& point : points) {
    if (!isFinitePoint(point)) {
      return false;
    }
  }

  double cx = 0.0;
  double cy = 0.0;
  for (const auto& point : points) {
    cx += point.x;
    cy += point.y;
  }
  cx /= 4.0;
  cy /= 4.0;

  std::vector<cv::Point2f> sorted = points;
  std::sort(sorted.begin(), sorted.end(), [cx, cy](const auto& a, const auto& b) {
    return std::atan2(static_cast<double>(a.y) - cy, static_cast<double>(a.x) - cx) <
           std::atan2(static_cast<double>(b.y) - cy, static_cast<double>(b.x) - cx);
  });

  size_t start = 0;
  for (size_t index = 1; index < 4; ++index) {
    if (sorted[index].y < sorted[start].y - 0.001f ||
        (std::abs(sorted[index].y - sorted[start].y) <= 0.001f &&
         sorted[index].x < sorted[start].x)) {
      start = index;
    }
  }

  ordered.assign(4, {});
  for (size_t index = 0; index < 4; ++index) {
    ordered[index] = sorted[(start + index) % 4];
  }

  // In image coordinates (y down), a clockwise convex polygon has a positive
  // cross product at every corner.
  for (size_t index = 0; index < 4; ++index) {
    const auto& a = ordered[index];
    const auto& b = ordered[(index + 1) % 4];
    const auto& c = ordered[(index + 2) % 4];
    const double cross =
        static_cast<double>(b.x - a.x) * (c.y - b.y) -
        static_cast<double>(b.y - a.y) * (c.x - b.x);
    if (cross <= 1e-4) {
      return false;
    }
  }
  return true;
}

std::vector<cv::Point2f> shrinkQuad(const std::vector<cv::Point2f>& corners, double factor) {
  double cx = 0.0;
  double cy = 0.0;
  for (const auto& corner : corners) {
    cx += corner.x;
    cy += corner.y;
  }
  cx /= 4.0;
  cy /= 4.0;

  std::vector<cv::Point2f> shrunk;
  shrunk.reserve(4);
  for (const auto& corner : corners) {
    shrunk.emplace_back(
        static_cast<float>(corner.x + (cx - corner.x) * factor),
        static_cast<float>(corner.y + (cy - corner.y) * factor));
  }
  return shrunk;
}

bool isInsideFrame(const std::vector<cv::Point2f>& corners, double width, double height) {
  const double marginX = 0.10 * width;
  const double marginY = 0.10 * height;
  for (const auto& corner : corners) {
    if (corner.x < -marginX || corner.x > width + marginX ||
        corner.y < -marginY || corner.y > height + marginY) {
      return false;
    }
  }
  return true;
}

bool applyHomography(const cv::Matx33d& h, const cv::Point2f& point, cv::Point2f& out) {
  const double denominator = h(2, 0) * point.x + h(2, 1) * point.y + h(2, 2);
  if (std::abs(denominator) < 1e-9) {
    return false;
  }
  const double x = (h(0, 0) * point.x + h(0, 1) * point.y + h(0, 2)) / denominator;
  const double y = (h(1, 0) * point.x + h(1, 1) * point.y + h(1, 2)) / denominator;
  if (!std::isfinite(x) || !std::isfinite(y)) {
    return false;
  }
  out = cv::Point2f(static_cast<float>(x), static_cast<float>(y));
  return true;
}

QuadMetrics measureQuad(const std::vector<cv::Point2f>& corners) {
  const double top = pointDistance(corners[1], corners[0]);
  const double right = pointDistance(corners[2], corners[1]);
  const double bottom = pointDistance(corners[2], corners[3]);
  const double left = pointDistance(corners[3], corners[0]);
  const double averageWidth = (top + bottom) / 2.0;
  const double averageHeight = (left + right) / 2.0;
  const double longSide = std::max(averageWidth, averageHeight);
  const double shortSide = std::max(1.0, std::min(averageWidth, averageHeight));

  double angle = std::atan2(
                     static_cast<double>(corners[1].y) - corners[0].y,
                     static_cast<double>(corners[1].x) - corners[0].x) *
                 180.0 / 3.14159265358979323846;
  // Put the angle in [-90, 90) so a horizontal edge reads near 0 degrees.
  angle = std::fmod(angle + 90.0, 180.0);
  if (angle < 0.0) {
    angle += 180.0;
  }
  angle -= 90.0;

  const double skewTopBottom =
      std::abs(top - bottom) / std::max(1.0, std::max(top, bottom));
  const double skewLeftRight =
      std::abs(left - right) / std::max(1.0, std::max(left, right));

  QuadMetrics metrics;
  metrics.rotationDeg = angle;
  metrics.aspectRatio = shortSide <= 0.0 ? 0.0 : longSide / shortSide;
  metrics.perspectiveSkew =
      std::clamp((skewTopBottom + skewLeftRight) / 2.0, 0.0, 1.0);
  return metrics;
}

DocumentFrameResult emptyResult(
    double frameWidth,
    double frameHeight,
    double processingMs,
    bool redetected = false) {
  return DocumentFrameResult(
      false,
      "none",
      {},
      frameWidth,
      frameHeight,
      0.0,
      0.0,
      0.0,
      0.0,
      processingMs,
      redetected);
}

/**
 * Finds corners inside the document. The mask is pulled slightly inward so
 * features sit on document content instead of the page edge.
 */
bool findFeatures(
    const cv::Mat& gray,
    const std::vector<cv::Point2f>& corners,
    std::vector<cv::Point2f>& out) {
  cv::Mat mask = cv::Mat::zeros(gray.rows, gray.cols, CV_8UC1);
  const auto shrunk = shrinkQuad(corners, 0.08);
  std::vector<cv::Point> polygon;
  polygon.reserve(4);
  for (const auto& point : shrunk) {
    polygon.emplace_back(
        static_cast<int>(std::lround(point.x)),
        static_cast<int>(std::lround(point.y)));
  }
  cv::fillConvexPoly(mask, polygon, cv::Scalar(255));

  std::vector<cv::Point2f> points;
  cv::goodFeaturesToTrack(gray, points, 120, 0.01, 8.0, mask, 3, false, 0.04);
  if (points.size() < kMinFeaturesToTrack) {
    points.clear();
    cv::goodFeaturesToTrack(gray, points, 180, 0.003, 6.0, mask, 3, false, 0.04);
  }
  if (points.size() < kMinFeaturesToTrack) {
    return false;
  }
  out = std::move(points);
  return true;
}

double sampleEdgeSupport(
    const std::vector<cv::Point2f>& corners,
    const cv::Mat& edgeBand) {
  constexpr int kSamplesPerEdge = 15;
  const int width = edgeBand.cols;
  const int height = edgeBand.rows;
  int hits = 0;
  int total = 0;

  for (int edge = 0; edge < 4; ++edge) {
    const auto& a = corners[edge];
    const auto& b = corners[(edge + 1) % 4];
    for (int sample = 1; sample <= kSamplesPerEdge; ++sample) {
      const double t = static_cast<double>(sample) /
                       static_cast<double>(kSamplesPerEdge + 1);
      const int x = std::clamp(
          static_cast<int>(std::lround(a.x + (b.x - a.x) * t)), 0, width - 1);
      const int y = std::clamp(
          static_cast<int>(std::lround(a.y + (b.y - a.y) * t)), 0, height - 1);
      if (edgeBand.at<uchar>(y, x) != 0) {
        ++hits;
      }
      ++total;
    }
  }
  return total == 0 ? 0.0 : static_cast<double>(hits) / static_cast<double>(total);
}

double minCornerAngleDeg(const std::vector<cv::Point2f>& corners) {
  double smallest = 180.0;
  for (int index = 0; index < 4; ++index) {
    const auto& previous = corners[(index + 3) % 4];
    const auto& current = corners[index];
    const auto& next = corners[(index + 1) % 4];
    const double ax = static_cast<double>(previous.x) - current.x;
    const double ay = static_cast<double>(previous.y) - current.y;
    const double bx = static_cast<double>(next.x) - current.x;
    const double by = static_cast<double>(next.y) - current.y;
    const double lengthA = std::hypot(ax, ay);
    const double lengthB = std::hypot(bx, by);
    if (lengthA < 1e-6 || lengthB < 1e-6) {
      return 0.0;
    }
    const double cosine = std::clamp((ax * bx + ay * by) / (lengthA * lengthB), -1.0, 1.0);
    const double angle = std::acos(cosine) * 180.0 / 3.14159265358979323846;
    if (angle < smallest) {
      smallest = angle;
    }
  }
  return smallest;
}

double quadAspect(const std::vector<cv::Point2f>& corners) {
  const double top = pointDistance(corners[1], corners[0]);
  const double right = pointDistance(corners[2], corners[1]);
  const double bottom = pointDistance(corners[2], corners[3]);
  const double left = pointDistance(corners[3], corners[0]);
  const double averageWidth = (top + bottom) / 2.0;
  const double averageHeight = (left + right) / 2.0;
  const double longSide = std::max(averageWidth, averageHeight);
  const double shortSide = std::max(1.0, std::min(averageWidth, averageHeight));
  return longSide / shortSide;
}

double medianOf(std::vector<int>& values) {
  if (values.empty()) {
    return 0.0;
  }
  const size_t middle = values.size() / 2;
  std::nth_element(values.begin(), values.begin() + middle, values.end());
  const int upper = values[middle];
  if (values.size() % 2 == 1) {
    return static_cast<double>(upper);
  }
  const int lower = *std::max_element(values.begin(), values.begin() + middle);
  return (static_cast<double>(lower) + static_cast<double>(upper)) / 2.0;
}

double sampleInsideOutsideContrast(
    const std::vector<cv::Point2f>& corners,
    const cv::Mat& gray) {
  const int width = gray.cols;
  const int height = gray.rows;
  auto sample = [&](double px, double py, int& value) -> bool {
    const int x = static_cast<int>(std::lround(px));
    const int y = static_cast<int>(std::lround(py));
    if (x < 0 || x >= width || y < 0 || y >= height) {
      return false;
    }
    value = gray.at<uchar>(y, x);
    return true;
  };

  // Use medians so printed text and table lines inside the page do not lower
  // its brightness, and a printed box does not look like a separate page.
  std::vector<int> insideValues;
  insideValues.reserve(25);
  for (int ui = 1; ui <= 5; ++ui) {
    const double u = ui / 6.0;
    for (int vi = 1; vi <= 5; ++vi) {
      const double v = vi / 6.0;
      const double px = (1 - u) * (1 - v) * corners[0].x +
                        u * (1 - v) * corners[1].x + u * v * corners[2].x +
                        (1 - u) * v * corners[3].x;
      const double py = (1 - u) * (1 - v) * corners[0].y +
                        u * (1 - v) * corners[1].y + u * v * corners[2].y +
                        (1 - u) * v * corners[3].y;
      int value = 0;
      if (sample(px, py, value)) {
        insideValues.push_back(value);
      }
    }
  }
  if (insideValues.empty()) {
    return 0.0;
  }

  const double diagonal =
      std::max(pointDistance(corners[0], corners[2]), pointDistance(corners[1], corners[3]));
  const double baseOffset = std::max(3.0, diagonal * 0.025);
  const double fractions[] = {0.2, 0.35, 0.5, 0.65, 0.8};
  const double scales[] = {1.0, 0.5, 0.25};
  std::vector<int> outsideValues;
  outsideValues.reserve(20);
  // A page that fills the frame has few or no outside pixels. Try a closer
  // ring before giving up.
  for (const double scale : scales) {
    const double offset = std::max(2.0, baseOffset * scale);
    outsideValues.clear();
    for (int edge = 0; edge < 4; ++edge) {
      const auto& a = corners[edge];
      const auto& b = corners[(edge + 1) % 4];
      const double dx = static_cast<double>(b.x) - a.x;
      const double dy = static_cast<double>(b.y) - a.y;
      const double length = std::hypot(dx, dy);
      if (length < 1e-6) {
        continue;
      }
      // Clockwise quad in image coordinates: the outward normal is (dy, -dx).
      const double nx = dy / length;
      const double ny = -dx / length;
      for (const double fraction : fractions) {
        int value = 0;
        if (sample(a.x + dx * fraction + nx * offset, a.y + dy * fraction + ny * offset, value)) {
          outsideValues.push_back(value);
        }
      }
    }
    if (outsideValues.size() >= 4) {
      break;
    }
  }
  if (outsideValues.empty()) {
    return -1.0;
  }
  return std::abs(medianOf(insideValues) - medianOf(outsideValues));
}

double scoreQuad(
    const std::vector<cv::Point2f>& corners,
    double contourArea,
    double frameArea,
    const cv::Mat& edgeBand,
    const cv::Mat& blurred) {
  const double quadArea = polygonArea(corners);
  if (quadArea <= 0.0) {
    return -1.0;
  }
  const double areaRatio = quadArea / frameArea;
  if (areaRatio < kMinAreaRatio || areaRatio > kMaxAreaRatio) {
    return -1.0;
  }

  // A real page outline fills most of the polygon that wraps it.
  const double quadFill = std::clamp(contourArea / quadArea, 0.0, 1.0);
  if (quadFill < kMinQuadFill) {
    return -1.0;
  }
  const double minAngle = minCornerAngleDeg(corners);
  if (minAngle < kMinCornerAngleDeg) {
    return -1.0;
  }
  const double aspect = quadAspect(corners);
  if (aspect > kMaxAspectRatio) {
    return -1.0;
  }

  // Fraction of sampled edge points that sit on a Canny edge.
  const double edgeSupport = sampleEdgeSupport(corners, edgeBand);
  if (edgeSupport < kMinEdgeSupport) {
    return -1.0;
  }

  // A page usually differs in brightness from the surface around it. The
  // contrast term rejects rectangles that only share a few edge pixels.
  // A negative result means the page fills the frame and has no outside
  // pixels; use a neutral score instead of rejecting a full-frame page.
  const double contrast = sampleInsideOutsideContrast(corners, blurred);
  if (contrast >= 0.0 && contrast < kMinContrast) {
    return -1.0;
  }

  const double fillScore = std::clamp((quadFill - 0.55) / 0.40, 0.0, 1.0);
  const double areaScore = std::clamp((areaRatio - kMinAreaRatio) / 0.45, 0.0, 1.0);
  const double contrastScore =
      contrast < 0.0 ? 0.5 : std::clamp(contrast / 64.0, 0.0, 1.0);
  const double angleScore = std::clamp((minAngle - kMinCornerAngleDeg) / 40.0, 0.0, 1.0);
  double aspectScore;
  if (aspect < 1.05) {
    aspectScore = std::clamp((aspect - 0.90) / 0.15, 0.0, 1.0);
  } else if (aspect <= 3.6) {
    aspectScore = 1.0;
  } else {
    aspectScore = std::clamp((kMaxAspectRatio - aspect) / (kMaxAspectRatio - 3.6), 0.0, 1.0);
  }

  return std::clamp(0.20 * fillScore + 0.15 * areaScore + 0.30 * edgeSupport +
                        0.20 * contrastScore + 0.05 * angleScore + 0.10 * aspectScore,
                    0.0, 1.0);
}

struct LineFit {
  double px = 0.0;
  double py = 0.0;
  double dx = 0.0;
  double dy = 0.0;
};

bool fitLine(const std::vector<cv::Point2d>& points, LineFit& out) {
  if (points.size() < 2) {
    return false;
  }
  double meanX = 0.0;
  double meanY = 0.0;
  for (const auto& point : points) {
    meanX += point.x;
    meanY += point.y;
  }
  meanX /= static_cast<double>(points.size());
  meanY /= static_cast<double>(points.size());
  double sxx = 0.0;
  double sxy = 0.0;
  double syy = 0.0;
  for (const auto& point : points) {
    const double dx = point.x - meanX;
    const double dy = point.y - meanY;
    sxx += dx * dx;
    sxy += dx * dy;
    syy += dy * dy;
  }
  if (sxx + syy < 1e-6) {
    return false;
  }
  const double theta = 0.5 * std::atan2(2.0 * sxy, sxx - syy);
  out.px = meanX;
  out.py = meanY;
  out.dx = std::cos(theta);
  out.dy = std::sin(theta);
  double residual = 0.0;
  for (const auto& point : points) {
    const double distance = (point.x - meanX) * out.dy - (point.y - meanY) * out.dx;
    residual += distance * distance;
  }
  return residual / static_cast<double>(points.size()) <= 4.0;
}

bool fitLineRobust(const std::vector<cv::Point2d>& points, LineFit& out) {
  if (points.size() < 12) {
    return false;
  }
  LineFit first;
  if (!fitLine(points, first)) {
    return false;
  }
  std::vector<cv::Point2d> trimmed;
  trimmed.reserve(points.size());
  for (const auto& point : points) {
    const double distance =
        std::abs((point.x - first.px) * first.dy - (point.y - first.py) * first.dx);
    if (distance <= 1.8) {
      trimmed.push_back(point);
    }
  }
  if (trimmed.size() < 8) {
    return false;
  }
  return fitLine(trimmed, out);
}

bool intersectLines(const LineFit& first, const LineFit& second, cv::Point2f& out) {
  const double cross = first.dx * second.dy - first.dy * second.dx;
  if (std::abs(cross) < 1e-6) {
    return false;
  }
  const double deltaX = second.px - first.px;
  const double deltaY = second.py - first.py;
  const double t = (deltaX * second.dy - deltaY * second.dx) / cross;
  const double x = first.px + t * first.dx;
  const double y = first.py + t * first.dy;
  if (!std::isfinite(x) || !std::isfinite(y)) {
    return false;
  }
  out = cv::Point2f(static_cast<float>(x), static_cast<float>(y));
  return true;
}

/**
 * Fit one line to Canny edge pixels near each side and intersect the lines.
 * This removes pixel stair-steps from the approximated contour and makes the
 * boundary corners sit on the real page edge.
 */
std::vector<cv::Point2f> refineCorners(
    const std::vector<cv::Point2f>& corners,
    const cv::Mat& edges) {
  const int width = edges.cols;
  const int height = edges.rows;
  const int band = std::max(3, static_cast<int>(std::lround(std::min(width, height) * 0.006)));
  std::array<LineFit, 4> lines;
  std::array<bool, 4> hasLine = {false, false, false, false};
  for (int edge = 0; edge < 4; ++edge) {
    const auto& a = corners[edge];
    const auto& b = corners[(edge + 1) % 4];
    const double dx = static_cast<double>(b.x) - a.x;
    const double dy = static_cast<double>(b.y) - a.y;
    const double length = std::hypot(dx, dy);
    if (length < 12.0) {
      return corners;
    }
    const double tx = dx / length;
    const double ty = dy / length;
    const double nx = -ty;
    const double ny = tx;
    std::vector<cv::Point2d> samples;
    const double step = std::max(2.0, length / 80.0);
    for (double distance = length * 0.10; distance <= length * 0.90; distance += step) {
      const double cx = a.x + tx * distance;
      const double cy = a.y + ty * distance;
      bool found = false;
      for (int offset = 0; offset <= band && !found; ++offset) {
        int signs[2] = {0, 0};
        int signCount = 0;
        if (offset == 0) {
          signs[0] = 0;
          signCount = 1;
        } else {
          signs[0] = offset;
          signs[1] = -offset;
          signCount = 2;
        }
        for (int s = 0; s < signCount; ++s) {
          const int px = static_cast<int>(std::lround(cx + nx * signs[s]));
          const int py = static_cast<int>(std::lround(cy + ny * signs[s]));
          if (px >= 1 && px < width - 1 && py >= 1 && py < height - 1 &&
              edges.at<uchar>(py, px) != 0) {
            samples.emplace_back(static_cast<double>(px), static_cast<double>(py));
            found = true;
            break;
          }
        }
      }
    }
    hasLine[edge] = fitLineRobust(samples, lines[edge]);
  }
  for (int edge = 0; edge < 4; ++edge) {
    if (!hasLine[edge]) {
      return corners;
    }
  }

  std::vector<cv::Point2f> refined;
  refined.reserve(4);
  for (int index = 0; index < 4; ++index) {
    cv::Point2f corner;
    if (!intersectLines(lines[(index + 3) % 4], lines[index], corner)) {
      return corners;
    }
    refined.push_back(corner);
  }

  const double maxShift = std::max(10.0, std::min(width, height) * 0.04);
  for (int index = 0; index < 4; ++index) {
    const double moved = pointDistance(refined[index], corners[index]);
    if (!std::isfinite(moved) || moved > maxShift) {
      return corners;
    }
  }
  const double originalArea = polygonArea(corners);
  const double refinedArea = polygonArea(refined);
  if (originalArea <= 0.0 || refinedArea < originalArea * 0.70 ||
      refinedArea > originalArea * 1.30) {
    return corners;
  }
  std::vector<cv::Point2f> ordered;
  if (!orderQuad(refined, ordered)) {
    return corners;
  }
  return ordered;
}

/**
 * Phase 2 detection pipeline. Gray is the luma plane (already grayscale).
 */
bool detectDocument(const cv::Mat& gray, DetectionResult& best) {
  const int analysisW = gray.cols;
  const int analysisH = gray.rows;
  const double frameArea = static_cast<double>(analysisW) * static_cast<double>(analysisH);
  if (frameArea <= 0.0) {
    return false;
  }

  cv::Mat blurred;
  cv::Mat enhanced;
  cv::Mat enhancedBlur;
  cv::Mat edgesA;
  cv::Mat edgesB;
  cv::Mat softBlur;
  cv::Mat softEdges;
  cv::Mat edges;
  cv::Mat segBlur;
  cv::Mat edgeBand;
  cv::Mat closedEdges;
  cv::Mat otsu;
  cv::Mat otsuInv;
  cv::Mat otsuClosed;
  cv::Mat otsuInvClosed;
  cv::Mat adaptive;
  cv::Mat adaptiveClosed;
  cv::Mat hierarchy;
  const cv::Mat closeKernel = cv::getStructuringElement(cv::MORPH_RECT, cv::Size(5, 5));
  const cv::Mat openKernel = cv::getStructuringElement(cv::MORPH_RECT, cv::Size(5, 5));
  const cv::Mat bandKernel = cv::getStructuringElement(cv::MORPH_RECT, cv::Size(7, 7));

  // 1. Grayscale is already provided by the Y plane.
  // 2. Blur for noise control and CLAHE for uneven lighting.
  cv::GaussianBlur(gray, blurred, cv::Size(5, 5), 0.0);
  auto clahe = cv::createCLAHE(2.0, cv::Size(8, 8));
  clahe->apply(gray, enhanced);
  cv::GaussianBlur(enhanced, enhancedBlur, cv::Size(5, 5), 0.0);

  // 3. Two Canny passes: a balanced pass on the original blur, and a
  //    lower-threshold pass on the CLAHE image to catch weak page borders.
  const double meanBlur = cv::mean(blurred)[0];
  const double lowBlur = std::max(12.0, meanBlur * 0.55);
  const double highBlur = std::min(240.0, std::max(lowBlur * 1.8, meanBlur * 1.15));
  cv::Canny(blurred, edgesA, lowBlur, highBlur, 3, false);

  const double meanEnhanced = cv::mean(enhancedBlur)[0];
  const double lowEnhanced = std::max(10.0, meanEnhanced * 0.45);
  const double highEnhanced = std::min(235.0, std::max(lowEnhanced * 1.8, meanEnhanced));
  cv::Canny(enhancedBlur, edgesB, lowEnhanced, highEnhanced, 3, false);

  cv::bitwise_or(edgesA, edgesB, edges);

  // A soft pass on a heavily blurred image catches faint page borders on
  // low-contrast surfaces without adding much background texture.
  cv::GaussianBlur(gray, softBlur, cv::Size(9, 9), 2.0);
  cv::Canny(softBlur, softEdges, 8.0, 24.0, 3, false);
  cv::bitwise_or(edges, softEdges, edges);
  cv::dilate(edges, edgeBand, bandKernel);
  cv::morphologyEx(edges, closedEdges, cv::MORPH_CLOSE, closeKernel);

  // 4. Otsu segmentation in both polarities finds a bright page on a dark
  //    desk and a dark page on a bright desk even when Canny is weak. Use a
  //    large blur of the raw gray image so ink and print do not skew the
  //    split between page and desk.
  cv::GaussianBlur(gray, segBlur, cv::Size(21, 21), 0.0);
  cv::threshold(segBlur, otsu, 0.0, 255.0, cv::THRESH_BINARY + cv::THRESH_OTSU);
  cv::bitwise_not(otsu, otsuInv);
  cv::morphologyEx(otsu, otsuClosed, cv::MORPH_OPEN, openKernel);
  cv::morphologyEx(otsuClosed, otsuClosed, cv::MORPH_CLOSE, closeKernel);
  cv::morphologyEx(otsuInv, otsuInvClosed, cv::MORPH_OPEN, openKernel);
  cv::morphologyEx(otsuInvClosed, otsuInvClosed, cv::MORPH_CLOSE, closeKernel);

  // 5. A local adaptive threshold adds a candidate mask for shadows and
  //    gradient lighting across the page.
  cv::adaptiveThreshold(enhancedBlur, adaptive, 255.0, cv::ADAPTIVE_THRESH_GAUSSIAN_C,
                        cv::THRESH_BINARY, 51, 2.0);
  cv::morphologyEx(adaptive, adaptiveClosed, cv::MORPH_CLOSE, closeKernel);
  cv::morphologyEx(adaptiveClosed, adaptiveClosed, cv::MORPH_OPEN, openKernel);

  std::vector<cv::Mat> masks = {closedEdges, otsuClosed, otsuInvClosed, adaptiveClosed};
  const double epsilons[] = {0.012, 0.02, 0.03, 0.04, 0.055, 0.075};
  bool found = false;
  double bestScore = -1.0;

  for (auto& mask : masks) {
    std::vector<std::vector<cv::Point>> contours;
    cv::findContours(mask, contours, hierarchy, cv::RETR_LIST, cv::CHAIN_APPROX_SIMPLE);
    std::sort(contours.begin(), contours.end(), [](const auto& a, const auto& b) {
      return cv::contourArea(a) > cv::contourArea(b);
    });

    const size_t inspectCount = std::min<size_t>(contours.size(), kMaxContoursPerMask);
    for (size_t index = 0; index < inspectCount; ++index) {
      const auto& contour = contours[index];
      const double contourArea = cv::contourArea(contour);
      if (contourArea <= 0.0 || contour.size() < 4) {
        continue;
      }
      if (contourArea / frameArea < kMinAreaRatio * 0.75) {
        continue;
      }

      std::vector<cv::Point2f> contour2f;
      contour2f.reserve(contour.size());
      for (const auto& point : contour) {
        contour2f.emplace_back(static_cast<float>(point.x), static_cast<float>(point.y));
      }
      const double perimeter = cv::arcLength(contour2f, true);
      if (perimeter <= 1.0) {
        continue;
      }

      for (const double epsilon : epsilons) {
        std::vector<cv::Point2f> approx;
        cv::approxPolyDP(contour2f, approx, epsilon * perimeter, true);
        if (approx.size() < 4) {
          break;
        }
        if (approx.size() != 4) {
          continue;
        }

        std::vector<cv::Point2f> ordered;
        if (!orderQuad(approx, ordered)) {
          continue;
        }
        const double score = scoreQuad(ordered, contourArea, frameArea, edgeBand, blurred);
        if (score > bestScore) {
          bestScore = score;
          best.corners = ordered;
          best.confidence = score;
          best.inlierPoints.clear();
          found = true;
        }
      }
    }
  }

  if (!found) {
    return false;
  }
  best.corners = refineCorners(best.corners, edges);
  return true;
}

// ---- Still-photo rectification for OCR (mirrors the Kotlin version) ----

constexpr double kRectifyLongEdge = 2400.0;
// ML Kit static-image limits are 4,000,000 px and 4096 px per side.
constexpr double kOcrMaxPixels = 3800000.0;
constexpr double kOcrMaxSide = 4000.0;
constexpr double kRectifyMaxUpscale = 1.5;
constexpr double kRectifyMargin = 0.006;
constexpr double kSharpnessLongEdge = 1200.0;
constexpr double kPaperLevel = 235.0;
constexpr double kPaperRatios[] = {1.4142, 1.2941};

std::string stripFileScheme(const std::string& path) {
  const std::string scheme = "file://";
  return path.rfind(scheme, 0) == 0 ? path.substr(scheme.size()) : path;
}

double measureSharpness(const cv::Mat& page) {
  cv::Mat gray;
  cv::cvtColor(page, gray, cv::COLOR_BGR2GRAY);
  const double scale = kSharpnessLongEdge / std::max(gray.cols, gray.rows);
  cv::Mat sized;
  cv::resize(gray, sized, cv::Size(), scale, scale, cv::INTER_AREA);
  cv::Mat laplacian;
  cv::Laplacian(sized, laplacian, CV_64F);
  cv::Scalar mean;
  cv::Scalar deviation;
  cv::meanStdDev(laplacian, mean, deviation);
  return deviation[0] * deviation[0];
}

cv::Mat enhanceForOcr(const cv::Mat& page) {
  cv::Mat gray;
  cv::cvtColor(page, gray, cv::COLOR_BGR2GRAY);
  cv::Mat grayF;
  gray.convertTo(grayF, CV_32F);
  const double sigma = std::max(gray.cols, gray.rows) / 40.0;
  cv::Mat background;
  cv::GaussianBlur(grayF, background, cv::Size(0, 0), sigma);
  background = cv::max(background, 1.0);
  cv::Mat flattened;
  cv::divide(grayF, background, flattened, kPaperLevel);
  cv::Mat flat8;
  flattened.convertTo(flat8, CV_8U);
  cv::Mat contrasted;
  cv::createCLAHE(2.0, cv::Size(8, 8))->apply(flat8, contrasted);
  cv::Mat blurred;
  cv::GaussianBlur(contrasted, blurred, cv::Size(0, 0), 1.0);
  cv::Mat output;
  cv::addWeighted(contrasted, 1.5, blurred, -0.5, 0.0, output);
  return output;
}

// Output size for a page of w x h that stays under ML Kit's limits.
cv::Size fitForOcr(double w, double h) {
  const double scale = std::min(
      {1.0, std::sqrt(kOcrMaxPixels / (w * h)), kOcrMaxSide / std::max(w, h)});
  return cv::Size(std::max(1, static_cast<int>(w * scale)),
                  std::max(1, static_cast<int>(h * scale)));
}

bool writePages(const cv::Mat& page, const std::string& outputPath,
                const std::string& enhancedPath) {
  const std::vector<int> jpeg = {cv::IMWRITE_JPEG_QUALITY, 92};
  return cv::imwrite(outputPath, page, jpeg) &&
         cv::imwrite(enhancedPath, enhanceForOcr(page), jpeg);
}

RectifyResult rectifyBlocking(
    const std::string& inputPath,
    const std::string& outputPath,
    const std::string& enhancedPath) {
  const auto started = std::chrono::steady_clock::now();
  auto fail = [&](const std::string& message) {
    return RectifyResult(
        false, message, "", "", 0.0, 0.0, {}, 0.0, 0.0, elapsedMs(started));
  };

  try {
    // imread applies the JPEG EXIF orientation, so pixels come out upright.
    cv::Mat color = cv::imread(inputPath, cv::IMREAD_COLOR);
    if (color.empty()) {
      return fail("The photo could not be read.");
    }
    cv::Mat gray;
    cv::cvtColor(color, gray, cv::COLOR_BGR2GRAY);
    const double photoW = gray.cols;
    const double photoH = gray.rows;
    const double scale = std::min(1.0, kMaxAnalysisSide / std::max(photoW, photoH));
    cv::Mat small;
    cv::resize(
        gray,
        small,
        cv::Size(static_cast<int>(std::round(photoW * scale)),
                 static_cast<int>(std::round(photoH * scale))),
        0.0,
        0.0,
        cv::INTER_AREA);

    // No page found: still write an upright copy of the whole photo, small
    // enough for ML Kit, so the app can read it as a fallback.
    auto fallback = [&](const std::string& message) {
      const cv::Size fit = fitForOcr(photoW, photoH);
      cv::Mat resized;
      cv::resize(color, resized, fit, 0.0, 0.0, cv::INTER_AREA);
      if (!writePages(resized, outputPath, enhancedPath)) {
        return fail(message + " The photo could not be saved.");
      }
      return RectifyResult(
          false, message, outputPath, enhancedPath, static_cast<double>(fit.width),
          static_cast<double>(fit.height), {}, 0.0, measureSharpness(resized),
          elapsedMs(started));
    };

    DetectionResult detection;
    if (!detectDocument(small, detection) || detection.corners.size() != 4) {
      return fallback("No document edge was found on the photo.");
    }

    std::vector<cv::Point2f> corners;
    double cx = 0.0;
    double cy = 0.0;
    for (const auto& point : detection.corners) {
      cx += point.x / scale / 4.0;
      cy += point.y / scale / 4.0;
    }
    for (const auto& point : detection.corners) {
      const double x = cx + (point.x / scale - cx) * (1.0 + kRectifyMargin);
      const double y = cy + (point.y / scale - cy) * (1.0 + kRectifyMargin);
      corners.emplace_back(
          static_cast<float>(std::clamp(x, 0.0, photoW - 1.0)),
          static_cast<float>(std::clamp(y, 0.0, photoH - 1.0)));
    }

    const double pageW = std::max(pointDistance(corners[0], corners[1]),
                                  pointDistance(corners[3], corners[2]));
    const double pageH = std::max(pointDistance(corners[0], corners[3]),
                                  pointDistance(corners[1], corners[2]));
    if (pageW < 50.0 || pageH < 50.0) {
      return fallback("The detected document is too small.");
    }

    double ratio = std::max(pageW, pageH) / std::min(pageW, pageH);
    for (const double paper : kPaperRatios) {
      if (std::abs(ratio / paper - 1.0) < 0.05) {
        ratio = paper;
        break;
      }
    }
    const double longEdge =
        std::min(kRectifyLongEdge, std::max(pageW, pageH) * kRectifyMaxUpscale);
    const double shortEdge = longEdge / ratio;
    const cv::Size out = fitForOcr(pageW >= pageH ? longEdge : shortEdge,
                                   pageW >= pageH ? shortEdge : longEdge);
    const int outW = out.width;
    const int outH = out.height;

    const std::vector<cv::Point2f> target = {
        {0.0F, 0.0F},
        {static_cast<float>(outW - 1), 0.0F},
        {static_cast<float>(outW - 1), static_cast<float>(outH - 1)},
        {0.0F, static_cast<float>(outH - 1)},
    };
    const cv::Mat transform = cv::getPerspectiveTransform(corners, target);
    cv::Mat warped;
    cv::warpPerspective(
        color, warped, transform, cv::Size(outW, outH), cv::INTER_CUBIC,
        cv::BORDER_REPLICATE);

    const double sharpness = measureSharpness(warped);
    if (!writePages(warped, outputPath, enhancedPath)) {
      return fail("The straightened page could not be saved.");
    }

    std::vector<double> flat;
    flat.reserve(8);
    for (const auto& point : corners) {
      flat.push_back(point.x);
      flat.push_back(point.y);
    }
    return RectifyResult(
        true, "", outputPath, enhancedPath, static_cast<double>(outW),
        static_cast<double>(outH), flat, detection.confidence, sharpness,
        elapsedMs(started));
  } catch (const std::exception& error) {
    return fail(std::string("Rectification failed: ") + error.what());
  }
}

} // namespace

struct HybridDocumentTracker::Impl {
  std::mutex mutex;
  cv::Mat lastGray;
  std::vector<cv::Point2f> trackedCorners;
  std::vector<cv::Point2f> previousPoints;
  bool trackingInitialized = false;
  int64_t lastDetectionMs = 0;

  void clear() {
    lastGray.release();
    trackedCorners.clear();
    previousPoints.clear();
    trackingInitialized = false;
    lastDetectionMs = 0;
  }
};

HybridDocumentTracker::HybridDocumentTracker()
    : HybridObject(TAG), impl_(std::make_unique<Impl>()) {}

HybridDocumentTracker::~HybridDocumentTracker() = default;

void HybridDocumentTracker::reset() {
  std::lock_guard<std::mutex> lock(impl_->mutex);
  impl_->clear();
}

// Runs on a Nitro background thread. It does not take the tracking mutex: it
// only reads the photo and calls the stateless detector.
std::shared_ptr<Promise<RectifyResult>> HybridDocumentTracker::rectifyDocument(
    const std::string& inputPath,
    const std::string& outputPath,
    const std::string& enhancedPath) {
  return Promise<RectifyResult>::async(
      [input = stripFileScheme(inputPath),
       output = stripFileScheme(outputPath),
       enhanced = stripFileScheme(enhancedPath)]() {
        return rectifyBlocking(input, output, enhanced);
      });
}

DocumentFrameResult HybridDocumentTracker::processFrame(
    const std::shared_ptr<ArrayBuffer>& luma,
    double width,
    double height,
    double bytesPerRow,
    double timestampMs) {
  const auto started = std::chrono::steady_clock::now();
  std::lock_guard<std::mutex> lock(impl_->mutex);

  const int frameWidth = static_cast<int>(std::lround(width));
  const int frameHeight = static_cast<int>(std::lround(height));
  const int stride = static_cast<int>(std::lround(bytesPerRow));
  const int64_t timestamp = static_cast<int64_t>(std::llround(timestampMs));

  if (luma == nullptr || luma->data() == nullptr || frameWidth <= 0 ||
      frameHeight <= 0 || stride < frameWidth || luma->size() < static_cast<size_t>(frameWidth)) {
    return emptyResult(width, height, elapsedMs(started));
  }

  try {
    // Copy the Y plane into a tight Mat (handling row padding) and downscale
    // so detection stays fast on a phone.
    const uint8_t* sourceData = luma->data();
    const size_t sourceSize = luma->size();
    std::vector<uint8_t> packed;
    const bool hasFullStride =
        sourceSize >= static_cast<size_t>(stride) * static_cast<size_t>(frameHeight);
    if (!hasFullStride) {
      packed.assign(static_cast<size_t>(frameWidth) * static_cast<size_t>(frameHeight), 0);
      for (int row = 0; row < frameHeight; ++row) {
        const size_t offset = static_cast<size_t>(row) * static_cast<size_t>(stride);
        if (offset + static_cast<size_t>(frameWidth) > sourceSize) {
          break;
        }
        std::copy_n(
            sourceData + offset,
            frameWidth,
            packed.data() + static_cast<size_t>(row) * static_cast<size_t>(frameWidth));
      }
    }

    cv::Mat source = hasFullStride
                         ? cv::Mat(frameHeight, frameWidth, CV_8UC1,
                                   const_cast<uint8_t*>(sourceData), static_cast<size_t>(stride))
                         : cv::Mat(frameHeight, frameWidth, CV_8UC1, packed.data());

    const double longest = static_cast<double>(std::max(frameWidth, frameHeight));
    const double scale = std::min(1.0, kMaxAnalysisSide / longest);
    cv::Mat gray;
    if (scale >= 0.999) {
      source.copyTo(gray);
    } else {
      const int analysisWidth =
          std::max(1, static_cast<int>(std::lround(frameWidth * scale)));
      const int analysisHeight =
          std::max(1, static_cast<int>(std::lround(frameHeight * scale)));
      cv::resize(source, gray, cv::Size(analysisWidth, analysisHeight), 0.0, 0.0, cv::INTER_AREA);
    }

    DetectionResult result;
    std::string method = "none";
    bool redetected = false;
    bool found = false;
    const bool hadLock = impl_->trackingInitialized && !impl_->lastGray.empty() &&
                         !impl_->trackedCorners.empty();

    if (!hadLock) {
      // Fresh search: run detection.
      impl_->lastDetectionMs = timestamp;
      DetectionResult detection;
      if (detectDocument(gray, detection) && detection.confidence >= kMinDetectionConfidence) {
        impl_->trackingInitialized = true;
        impl_->trackedCorners = detection.corners;
        if (!findFeatures(gray, detection.corners, impl_->previousPoints)) {
          impl_->previousPoints.clear();
        }
        result = std::move(detection);
        method = "detection";
        found = true;
      }
    } else {
      bool attemptedDetection = false;
      const bool detectionDue =
          impl_->lastDetectionMs <= 0 || timestamp - impl_->lastDetectionMs >= kRedetectIntervalMs;

      // Periodic re-detection corrects accumulated tracking drift.
      if (detectionDue) {
        attemptedDetection = true;
        impl_->lastDetectionMs = timestamp;
        DetectionResult detection;
        if (detectDocument(gray, detection) && detection.confidence >= kMinDetectionConfidence) {
          impl_->trackingInitialized = true;
          impl_->trackedCorners = detection.corners;
          if (!findFeatures(gray, detection.corners, impl_->previousPoints)) {
            impl_->previousPoints.clear();
          }
          result = std::move(detection);
          method = "detection";
          redetected = true;
          found = true;
        }
      }

      // Lucas-Kanade optical flow + RANSAC homography on the tracked features.
      if (!found && !impl_->lastGray.empty() && !impl_->previousPoints.empty()) {
        const auto& previous = impl_->lastGray;
        std::vector<cv::Point2f> nextPoints;
        std::vector<uchar> status;
        std::vector<float> flowError;
        const cv::TermCriteria criteria(
            cv::TermCriteria::COUNT | cv::TermCriteria::EPS, 30, 0.01);
        cv::calcOpticalFlowPyrLK(
            previous, gray, impl_->previousPoints, nextPoints, status, flowError,
            cv::Size(21, 21), 3, criteria, 0, 0.01);
        if (!nextPoints.empty() && nextPoints.size() == impl_->previousPoints.size()) {
          std::vector<cv::Point2f> backPoints;
          std::vector<uchar> backStatus;
          std::vector<float> backError;
          cv::calcOpticalFlowPyrLK(
              gray, previous, nextPoints, backPoints, backStatus, backError,
              cv::Size(21, 21), 3, criteria, 0, 0.01);
          if (backPoints.size() == impl_->previousPoints.size() &&
              status.size() == impl_->previousPoints.size() &&
              backStatus.size() == impl_->previousPoints.size()) {
            const double cols = static_cast<double>(gray.cols);
            const double rows = static_cast<double>(gray.rows);
            const double maxForwardBackwardError = 1.5;
            const double maxMovement = std::max(cols, rows) * 0.30;
            std::vector<cv::Point2f> goodPrev;
            std::vector<cv::Point2f> goodNext;
            for (size_t i = 0; i < impl_->previousPoints.size(); ++i) {
              if (status[i] == 0 || backStatus[i] == 0) {
                continue;
              }
              const auto& from = impl_->previousPoints[i];
              const auto& to = nextPoints[i];
              const auto& back = backPoints[i];
              if (!isFinitePoint(from) || !isFinitePoint(to)) {
                continue;
              }
              const double fbError = pointDistance(back, from);
              const double moved = pointDistance(to, from);
              if (fbError > maxForwardBackwardError || moved > maxMovement) {
                continue;
              }
              if (to.x < -0.05 * cols || to.x > 1.05 * cols || to.y < -0.05 * rows ||
                  to.y > 1.05 * rows) {
                continue;
              }
              goodPrev.push_back(from);
              goodNext.push_back(to);
            }

            if (goodPrev.size() >= kMinFeaturesToTrack) {
              cv::Mat inlierMask;
              const cv::Mat homography =
                  cv::findHomography(goodPrev, goodNext, cv::RANSAC, 3.0, inlierMask);
              if (!homography.empty() && inlierMask.rows == static_cast<int>(goodPrev.size())) {
                std::vector<cv::Point2f> inlierNext;
                int inliers = 0;
                for (size_t i = 0; i < goodPrev.size(); ++i) {
                  if (inlierMask.at<uchar>(static_cast<int>(i), 0) != 0) {
                    ++inliers;
                    inlierNext.push_back(goodNext[i]);
                  }
                }
                const double inlierRatio =
                    static_cast<double>(inliers) / static_cast<double>(goodPrev.size());
                if (inliers >= static_cast<int>(kMinHomographyInliers) &&
                    inlierRatio >= kMinInlierRatio) {
                  const cv::Matx33d h(
                      homography.at<double>(0, 0), homography.at<double>(0, 1),
                      homography.at<double>(0, 2), homography.at<double>(1, 0),
                      homography.at<double>(1, 1), homography.at<double>(1, 2),
                      homography.at<double>(2, 0), homography.at<double>(2, 1),
                      homography.at<double>(2, 2));
                  std::vector<cv::Point2f> movedCorners;
                  movedCorners.reserve(4);
                  bool valid = true;
                  for (const auto& corner : impl_->trackedCorners) {
                    cv::Point2f moved;
                    if (!applyHomography(h, corner, moved)) {
                      valid = false;
                      break;
                    }
                    movedCorners.push_back(moved);
                  }
                  std::vector<cv::Point2f> ordered;
                  if (valid && orderQuad(movedCorners, ordered) &&
                      isInsideFrame(ordered, cols, rows)) {
                    const double areaRatio = polygonArea(ordered) / (cols * rows);
                    if (areaRatio >= 0.02 && areaRatio <= 0.98) {
                      DetectionResult flow;
                      flow.corners = std::move(ordered);
                      flow.confidence = std::clamp(
                          0.60 * inlierRatio +
                              0.40 * std::min(1.0, static_cast<double>(inliers) / 16.0),
                          0.0, 1.0);
                      flow.inlierPoints = std::move(inlierNext);
                      result = std::move(flow);
                      method = "optical-flow";
                      found = true;
                    }
                  }
                }
              }
            }
          }
        }
      }

      // No periodic detection was tried this frame. Use detection as the
      // recovery path when optical flow fails.
      if (!found && !attemptedDetection) {
        impl_->lastDetectionMs = timestamp;
        DetectionResult detection;
        if (detectDocument(gray, detection) && detection.confidence >= kMinDetectionConfidence) {
          impl_->trackingInitialized = true;
          impl_->trackedCorners = detection.corners;
          if (!findFeatures(gray, detection.corners, impl_->previousPoints)) {
            impl_->previousPoints.clear();
          }
          result = std::move(detection);
          method = "detection";
          redetected = true;
          found = true;
        }
      }
    }

    // Store the tracking state for the next frame.
    if (found) {
      if (method == "optical-flow") {
        impl_->trackedCorners = result.corners;
        if (result.inlierPoints.size() >= kRefillFeaturesBelow) {
          impl_->previousPoints = std::move(result.inlierPoints);
        } else if (!findFeatures(gray, result.corners, impl_->previousPoints)) {
          impl_->previousPoints.clear();
        }
      }
    }
    impl_->lastGray = gray.clone();

    const double processingMs = elapsedMs(started);
    if (!found) {
      return emptyResult(width, height, processingMs, redetected);
    }

    const double analysisWidth = static_cast<double>(gray.cols);
    const double analysisHeight = static_cast<double>(gray.rows);
    const double scaleX = width / analysisWidth;
    const double scaleY = height / analysisHeight;
    std::vector<double> corners;
    corners.reserve(8);
    for (const auto& corner : result.corners) {
      corners.push_back(static_cast<double>(corner.x) * scaleX);
      corners.push_back(static_cast<double>(corner.y) * scaleY);
    }
    const QuadMetrics metrics = measureQuad(result.corners);

    return DocumentFrameResult(
        true,
        method,
        std::move(corners),
        width,
        height,
        std::clamp(result.confidence, 0.0, 1.0),
        metrics.rotationDeg,
        metrics.aspectRatio,
        metrics.perspectiveSkew,
        processingMs,
        redetected);
  } catch (const cv::Exception& error) {
    throw std::runtime_error(std::string("OpenCV error: ") + error.what());
  } catch (const std::exception& error) {
    throw std::runtime_error(std::string("Document tracker error: ") + error.what());
  }
}

} // namespace margelo::nitro::tiongseng::documenttracker
