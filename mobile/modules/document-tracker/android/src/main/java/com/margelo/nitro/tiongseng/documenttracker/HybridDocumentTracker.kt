package com.margelo.nitro.tiongseng.documenttracker

import androidx.annotation.Keep
import com.facebook.proguard.annotations.DoNotStrip
import com.margelo.nitro.core.ArrayBuffer
import org.opencv.android.OpenCVLoader
import org.opencv.calib3d.Calib3d
import org.opencv.core.Core
import org.opencv.core.CvType
import org.opencv.core.Mat
import org.opencv.core.MatOfByte
import org.opencv.core.MatOfFloat
import org.opencv.core.MatOfPoint
import org.opencv.core.MatOfPoint2f
import org.opencv.core.Point
import org.opencv.core.Scalar
import org.opencv.core.Size
import org.opencv.core.TermCriteria
import org.opencv.imgproc.Imgproc
import org.opencv.video.Video
import kotlin.math.abs
import kotlin.math.atan2
import kotlin.math.hypot
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt

/**
 * Native OpenCV document detector and tracker for Android.
 *
 * Phase 2 (detection): grayscale Y plane -> Gaussian blur -> adaptive Canny ->
 * morphology close -> contours -> polygon approximation -> convex quad ->
 * ordered corners, orientation and perspective metrics.
 *
 * Phase 3 (tracking): Lucas-Kanade optical flow with a forward-backward check,
 * RANSAC homography on tracked inliers, periodic re-detection and feature
 * re-initialisation. The JS tracking state machine adds Kalman smoothing and
 * the SEARCHING / TRACKING / REACQUIRING / LOST behaviour.
 *
 * All state is guarded by the Kotlin monitor. The object lives in the
 * VisionCamera async worklet runtime, so processing never runs on the UI
 * thread or the camera thread.
 */
@Keep
@DoNotStrip
class HybridDocumentTracker : HybridDocumentTrackerSpec() {

  private data class DetectionResult(
    /** Corners in downscaled analysis pixels, clockwise from top-left. */
    val corners: Array<Point>,
    val confidence: Double,
    /** Tracked inlier points in the current frame, for optical flow. */
    val inlierPoints: Array<Point>? = null,
  )

  private data class QuadMetrics(
    val rotationDeg: Double,
    val aspectRatio: Double,
    val perspectiveSkew: Double,
  )

  private var lastGray: Mat? = null
  private var trackedCorners: Array<Point>? = null
  private var previousPoints: MatOfPoint2f? = null
  private var trackingInitialized: Boolean = false
  private var lastDetectionMs: Long = 0L

  @Synchronized
  override fun reset() {
    clearTrackingState()
  }

  @Synchronized
  override fun processFrame(
    luma: ArrayBuffer,
    width: Double,
    height: Double,
    bytesPerRow: Double,
    timestampMs: Double,
  ): DocumentFrameResult {
    val startedNs = System.nanoTime()
    val w = width.toInt()
    val h = height.toInt()
    val stride = bytesPerRow.toInt()
    val timestamp = timestampMs.toLong()

    if (w <= 0 || h <= 0 || stride < w || luma.size.toLong() < w.toLong()) {
      return emptyResult(width, height, elapsedMs(startedNs))
    }

    if (!openCvReady) {
      throw Error("OpenCV failed to load on this device.")
    }

    val gray = buildAnalysisGray(luma, w, h, stride)
      ?: return emptyResult(width, height, elapsedMs(startedNs))

    try {
      var result: DetectionResult? = null
      var method = "none"
      var redetected = false
      val hadLock =
        trackingInitialized && lastGray != null && trackedCorners != null

      if (!hadLock) {
        lastDetectionMs = timestamp
        val detection = detectDocument(gray)
        if (detection != null && detection.confidence >= MIN_DETECTION_CONFIDENCE) {
          acceptDetection(gray, detection)
          result = detection
          method = "detection"
        }
      } else {
        var attemptedDetection = false
        val detectionDue =
          lastDetectionMs <= 0L || timestamp - lastDetectionMs >= REDETECT_INTERVAL_MS

        if (detectionDue) {
          attemptedDetection = true
          lastDetectionMs = timestamp
          val detection = detectDocument(gray)
          if (detection != null && detection.confidence >= MIN_DETECTION_CONFIDENCE) {
            acceptDetection(gray, detection)
            result = detection
            method = "detection"
            redetected = true
          }
        }

        if (result == null) {
          val flow = trackWithOpticalFlow(gray)
          if (flow != null) {
            acceptFlow(gray, flow)
            result = flow
            method = "optical-flow"
          }
        }

        // No periodic detection was tried this frame. Use detection as the
        // recovery path when optical flow fails.
        if (result == null && !attemptedDetection) {
          lastDetectionMs = timestamp
          val detection = detectDocument(gray)
          if (detection != null && detection.confidence >= MIN_DETECTION_CONFIDENCE) {
            acceptDetection(gray, detection)
            result = detection
            method = "detection"
            redetected = true
          }
        }
      }

      // Keep the current frame for the next optical-flow call.
      lastGray?.release()
      lastGray = gray.clone()

      val processingMs = elapsedMs(startedNs)
      if (result == null) {
        return emptyResult(width, height, processingMs, redetected)
      }

      val analysisW = gray.cols().toDouble()
      val analysisH = gray.rows().toDouble()
      val scaleX = w / analysisW
      val scaleY = h / analysisH
      val corners = DoubleArray(8)
      for (index in 0 until 4) {
        corners[index * 2] = result.corners[index].x * scaleX
        corners[index * 2 + 1] = result.corners[index].y * scaleY
      }
      val metrics = measureQuad(result.corners)

      return DocumentFrameResult(
        found = true,
        method = method,
        corners = corners,
        frameWidth = width,
        frameHeight = height,
        confidence = result.confidence.coerceIn(0.0, 1.0),
        rotationDeg = metrics.rotationDeg,
        aspectRatio = metrics.aspectRatio,
        perspectiveSkew = metrics.perspectiveSkew,
        processingMs = processingMs,
        redetected = redetected,
      )
    } finally {
      gray.release()
    }
  }

  // ---------------------------------------------------------------------------
  // Input conversion
  // ---------------------------------------------------------------------------

  /**
   * The Y plane is already grayscale. Copy it into a tight Mat (handling row
   * padding) and downscale so detection stays fast on a phone.
   */
  private fun buildAnalysisGray(
    luma: ArrayBuffer,
    width: Int,
    height: Int,
    bytesPerRow: Int,
  ): Mat? {
    val sourceSize = luma.size
    if (sourceSize < width) {
      return null
    }
    val pixels = ByteArray(width * height)
    val buffer = luma.getBuffer(false)
    for (row in 0 until height) {
      val offset = row * bytesPerRow
      if (offset + width > sourceSize) {
        break
      }
      buffer.position(offset)
      buffer.get(pixels, row * width, width)
    }

    val source = Mat(height, width, CvType.CV_8UC1)
    source.put(0, 0, pixels)

    val longest = max(width, height).toDouble()
    val scale = min(1.0, MAX_ANALYSIS_SIDE / longest)
    if (scale >= 0.999) {
      val copy = Mat()
      source.copyTo(copy)
      source.release()
      return copy
    }

    val analysisWidth = max(1, (width * scale).roundToInt())
    val analysisHeight = max(1, (height * scale).roundToInt())
    val gray = Mat()
    Imgproc.resize(
      source,
      gray,
      Size(analysisWidth.toDouble(), analysisHeight.toDouble()),
      0.0,
      0.0,
      Imgproc.INTER_AREA,
    )
    source.release()
    return gray
  }

  // ---------------------------------------------------------------------------
  // Phase 2: OpenCV document detection
  // ---------------------------------------------------------------------------

  private fun detectDocument(gray: Mat): DetectionResult? {
    val analysisH = gray.rows()
    val analysisW = gray.cols()
    val frameArea = analysisW.toDouble() * analysisH.toDouble()
    if (frameArea <= 0.0) {
      return null
    }

    val blurred = Mat()
    val edges = Mat()
    val edgeBand = Mat()
    val closed = Mat()
    val hierarchy = Mat()
    val contours = ArrayList<MatOfPoint>()
    val closeKernel = Imgproc.getStructuringElement(Imgproc.MORPH_RECT, Size(3.0, 3.0))
    val bandKernel = Imgproc.getStructuringElement(Imgproc.MORPH_RECT, Size(5.0, 5.0))

    try {
      // 1. Grayscale is already provided by the Y plane.
      // 2. Gaussian blur removes sensor noise before edge detection.
      Imgproc.GaussianBlur(gray, blurred, Size(5.0, 5.0), 0.0)

      // 3. Canny with thresholds scaled to the current scene brightness.
      val meanBrightness = Core.mean(blurred).`val`[0]
      val lowThreshold = max(15.0, meanBrightness * 0.66)
      val highThreshold = min(235.0, max(lowThreshold * 1.8, meanBrightness * 1.33))
      Imgproc.Canny(blurred, edges, lowThreshold, highThreshold, 3, false)

      // 4. Close small gaps so a page outline becomes one contour. A wider
      //    copy of the edges is used later to score how well a quad sits on
      //    real edge pixels.
      Imgproc.morphologyEx(edges, closed, Imgproc.MORPH_CLOSE, closeKernel)
      Imgproc.dilate(edges, edgeBand, bandKernel)

      // 5. Find contours and inspect the largest candidates first.
      Imgproc.findContours(
        closed,
        contours,
        hierarchy,
        Imgproc.RETR_LIST,
        Imgproc.CHAIN_APPROX_SIMPLE,
      )
      contours.sortByDescending { Imgproc.contourArea(it) }

      val bandBytes = ByteArray(analysisW * analysisH)
      edgeBand.get(0, 0, bandBytes)

      var best: DetectionResult? = null
      var bestScore = -1.0
      val inspectCount = min(contours.size, 24)
      val epsilons = doubleArrayOf(0.015, 0.025, 0.035, 0.05)

      for (index in 0 until inspectCount) {
        val contour = contours[index]
        val contourArea = Imgproc.contourArea(contour)
        val coarseAreaRatio = contourArea / frameArea
        if (contourArea <= 0.0 || coarseAreaRatio < MIN_AREA_RATIO * 0.8) {
          continue
        }

        val contourPoints = contour.toArray()
        if (contourPoints.size < 4) {
          continue
        }
        val contour2f = MatOfPoint2f(*contourPoints)
        try {
          val perimeter = Imgproc.arcLength(contour2f, true)
          if (perimeter <= 1.0) {
            continue
          }

          for (epsilon in epsilons) {
            val approx = MatOfPoint2f()
            try {
              Imgproc.approxPolyDP(contour2f, approx, epsilon * perimeter, true)
              val approxPoints = approx.toArray()
              if (approxPoints.size < 4) {
                break
              }
              if (approxPoints.size != 4) {
                continue
              }

              val ordered = orderQuad(approxPoints) ?: continue
              val approxArea = polygonArea(ordered)
              if (approxArea <= 0.0) {
                continue
              }
              val areaRatio = approxArea / frameArea
              if (areaRatio < MIN_AREA_RATIO || areaRatio > MAX_AREA_RATIO) {
                continue
              }

              // A real page outline fills most of the polygon that wraps it.
              val quadFill = (contourArea / approxArea).coerceIn(0.0, 1.0)
              if (quadFill < MIN_QUAD_FILL) {
                continue
              }

              // Fraction of sampled edge points that sit on a Canny edge.
              val edgeSupport = sampleEdgeSupport(ordered, bandBytes, analysisW, analysisH)
              val areaScore = ((areaRatio - 0.10) / 0.45).coerceIn(0.0, 1.0)
              val confidence =
                (0.45 * quadFill + 0.30 * areaScore + 0.25 * edgeSupport)
                  .coerceIn(0.0, 1.0)

              if (confidence > bestScore) {
                bestScore = confidence
                best = DetectionResult(ordered, confidence)
              }

              // The first 4-point approximation for this contour is enough.
              break
            } finally {
              approx.release()
            }
          }
        } finally {
          contour2f.release()
        }
      }

      return best
    } finally {
      blurred.release()
      edges.release()
      edgeBand.release()
      closed.release()
      hierarchy.release()
      closeKernel.release()
      bandKernel.release()
      contours.forEach { it.release() }
    }
  }

  private fun sampleEdgeSupport(
    corners: Array<Point>,
    bandBytes: ByteArray,
    width: Int,
    height: Int,
  ): Double {
    val samplesPerEdge = 15
    var hits = 0
    var total = 0
    for (edge in 0 until 4) {
      val a = corners[edge]
      val b = corners[(edge + 1) % 4]
      for (sample in 1..samplesPerEdge) {
        val t = sample.toDouble() / (samplesPerEdge + 1).toDouble()
        val x = (a.x + (b.x - a.x) * t).roundToInt().coerceIn(0, width - 1)
        val y = (a.y + (b.y - a.y) * t).roundToInt().coerceIn(0, height - 1)
        if (bandBytes[y * width + x].toInt() != 0) {
          hits += 1
        }
        total += 1
      }
    }
    return if (total == 0) 0.0 else hits.toDouble() / total.toDouble()
  }

  private fun acceptDetection(gray: Mat, result: DetectionResult) {
    trackingInitialized = true
    trackedCorners = result.corners.copyOf()
    previousPoints?.release()
    previousPoints = findFeatures(gray, result.corners)
  }

  // ---------------------------------------------------------------------------
  // Phase 3: Lucas-Kanade + homography tracking
  // ---------------------------------------------------------------------------

  /**
   * Finds corners inside the document. The mask is pulled slightly inward so
   * features sit on document content instead of the page edge.
   */
  private fun findFeatures(gray: Mat, corners: Array<Point>): MatOfPoint2f? {
    val mask = Mat.zeros(gray.rows(), gray.cols(), CvType.CV_8UC1)
    val polygon = MatOfPoint(*shrinkQuad(corners, 0.08))
    try {
      Imgproc.fillConvexPoly(mask, polygon, Scalar(255.0))

      val primary = MatOfPoint()
      Imgproc.goodFeaturesToTrack(
        gray,
        primary,
        120,
        0.01,
        8.0,
        mask,
        3,
        false,
        0.04,
      )
      var points = primary.toArray()
      primary.release()

      if (points.size < MIN_FEATURES_TO_TRACK) {
        val retry = MatOfPoint()
        Imgproc.goodFeaturesToTrack(
          gray,
          retry,
          180,
          0.003,
          6.0,
          mask,
          3,
          false,
          0.04,
        )
        points = retry.toArray()
        retry.release()
      }

      if (points.size < MIN_FEATURES_TO_TRACK) {
        return null
      }
      return MatOfPoint2f(*points)
    } finally {
      polygon.release()
      mask.release()
    }
  }

  private fun trackWithOpticalFlow(gray: Mat): DetectionResult? {
    val previous = lastGray ?: return null
    val prevPts = previousPoints ?: return null
    val previousCorners = trackedCorners ?: return null
    if (prevPts.rows() < MIN_FEATURES_TO_TRACK) {
      return null
    }

    val nextPts = MatOfPoint2f()
    val status = MatOfByte()
    val flowError = MatOfFloat()
    val backPts = MatOfPoint2f()
    val backStatus = MatOfByte()
    val backError = MatOfFloat()

    try {
      val criteria = TermCriteria(
        TermCriteria.COUNT or TermCriteria.EPS,
        30,
        0.01,
      )
      val window = Size(21.0, 21.0)

      // Forward flow: previous frame -> current frame.
      Video.calcOpticalFlowPyrLK(
        previous,
        gray,
        prevPts,
        nextPts,
        status,
        flowError,
        window,
        3,
        criteria,
        0,
        0.01,
      )

      if (nextPts.rows() == 0) {
        return null
      }

      // Backward flow: current frame -> previous frame. This rejects points
      // that drifted onto unrelated areas (occlusion, blur, page edge).
      Video.calcOpticalFlowPyrLK(
        gray,
        previous,
        nextPts,
        backPts,
        backStatus,
        backError,
        window,
        3,
        criteria,
        0,
        0.01,
      )

      val p0 = prevPts.toArray()
      val p1 = nextPts.toArray()
      val p0Reverse = backPts.toArray()
      val stForward = status.toArray()
      val stBackward = backStatus.toArray()
      if (
        p1.size != p0.size ||
        p0Reverse.size != p0.size ||
        stForward.size != p0.size ||
        stBackward.size != p0.size
      ) {
        return null
      }

      val cols = gray.cols().toDouble()
      val rows = gray.rows().toDouble()
      val maxForwardBackwardError = 1.5
      val maxMovement = max(cols, rows) * 0.30

      val goodPrev = ArrayList<Point>()
      val goodNext = ArrayList<Point>()
      for (index in p0.indices) {
        if (stForward[index].toInt() == 0 || stBackward[index].toInt() == 0) {
          continue
        }
        val from = p0[index]
        val to = p1[index]
        val back = p0Reverse[index]
        if (
          from == null ||
          to == null ||
          back == null ||
          !from.x.isFinite() ||
          !from.y.isFinite() ||
          !to.x.isFinite() ||
          !to.y.isFinite()
        ) {
          continue
        }
        val fbError = hypot(back.x - from.x, back.y - from.y)
        val moved = hypot(to.x - from.x, to.y - from.y)
        if (fbError > maxForwardBackwardError || moved > maxMovement) {
          continue
        }
        if (to.x < -0.05 * cols || to.x > 1.05 * cols || to.y < -0.05 * rows || to.y > 1.05 * rows) {
          continue
        }
        goodPrev.add(from)
        goodNext.add(to)
      }

      if (goodPrev.size < MIN_FEATURES_TO_TRACK) {
        return null
      }

      val sourcePts = MatOfPoint2f(*goodPrev.toTypedArray())
      val targetPts = MatOfPoint2f(*goodNext.toTypedArray())
      val inlierMask = Mat()
      var homography: Mat? = null
      try {
        homography = Calib3d.findHomography(
          sourcePts,
          targetPts,
          Calib3d.RANSAC,
          3.0,
          inlierMask,
        ) ?: return null
        if (homography.empty()) {
          return null
        }

        val maskSize = inlierMask.rows() * inlierMask.cols()
        if (maskSize <= 0) {
          return null
        }
        val maskBytes = ByteArray(maskSize)
        inlierMask.get(0, 0, maskBytes)

        var inliers = 0
        val inlierNext = ArrayList<Point>()
        for (index in goodPrev.indices) {
          val inlier = if (index < maskBytes.size) maskBytes[index].toInt() != 0 else false
          if (inlier) {
            inliers += 1
            inlierNext.add(goodNext[index])
          }
        }
        val inlierRatio = inliers.toDouble() / goodPrev.size.toDouble()
        if (inliers < MIN_HOMOGRAPHY_INLIERS || inlierRatio < MIN_INLIER_RATIO) {
          return null
        }

        val h = DoubleArray(9)
        homography.get(0, 0, h)
        val movedCorners = ArrayList<Point>(4)
        for (corner in previousCorners) {
          val moved = applyHomography(h, corner) ?: return null
          movedCorners.add(moved)
        }
        val ordered = orderQuad(movedCorners.toTypedArray()) ?: return null
        if (!isInsideFrame(ordered, cols, rows)) {
          return null
        }
        val areaRatio = polygonArea(ordered) / (cols * rows)
        if (areaRatio < 0.02 || areaRatio > 0.98) {
          return null
        }

        val confidence =
          (0.60 * inlierRatio + 0.40 * min(1.0, inliers.toDouble() / 16.0))
            .coerceIn(0.0, 1.0)
        return DetectionResult(ordered, confidence, inlierNext.toTypedArray())
      } finally {
        sourcePts.release()
        targetPts.release()
        inlierMask.release()
        homography?.release()
      }
    } finally {
      nextPts.release()
      status.release()
      flowError.release()
      backPts.release()
      backStatus.release()
      backError.release()
    }
  }

  private fun acceptFlow(gray: Mat, result: DetectionResult) {
    trackedCorners = result.corners.copyOf()
    val inliers = result.inlierPoints
    previousPoints?.release()
    if (inliers != null && inliers.size >= REFILL_FEATURES_BELOW) {
      previousPoints = MatOfPoint2f(*inliers)
    } else {
      // Top up the feature set inside the new quad. This fights drift and
      // re-initialises tracking after parts of the page leave the frame.
      previousPoints = findFeatures(gray, result.corners)
    }
  }

  // ---------------------------------------------------------------------------
  // Shared geometry
  // ---------------------------------------------------------------------------

  private fun measureQuad(corners: Array<Point>): QuadMetrics {
    val top = hypot(corners[1].x - corners[0].x, corners[1].y - corners[0].y)
    val right = hypot(corners[2].x - corners[1].x, corners[2].y - corners[1].y)
    val bottom = hypot(corners[2].x - corners[3].x, corners[2].y - corners[3].y)
    val left = hypot(corners[3].x - corners[0].x, corners[3].y - corners[0].y)
    val averageWidth = (top + bottom) / 2.0
    val averageHeight = (left + right) / 2.0
    val longSide = max(averageWidth, averageHeight)
    val shortSide = max(1.0, min(averageWidth, averageHeight))

    var angle = Math.toDegrees(atan2(corners[1].y - corners[0].y, corners[1].x - corners[0].x))
    // Put the angle in [-90, 90) so a horizontal edge reads near 0 degrees.
    angle = ((angle + 90.0) % 180.0 + 180.0) % 180.0 - 90.0

    val skewTopBottom = abs(top - bottom) / max(1.0, max(top, bottom))
    val skewLeftRight = abs(left - right) / max(1.0, max(left, right))

    return QuadMetrics(
      rotationDeg = angle,
      aspectRatio = if (shortSide <= 0.0) 0.0 else longSide / shortSide,
      perspectiveSkew = ((skewTopBottom + skewLeftRight) / 2.0).coerceIn(0.0, 1.0),
    )
  }

  private fun clearTrackingState() {
    lastGray?.release()
    lastGray = null
    previousPoints?.release()
    previousPoints = null
    trackedCorners = null
    trackingInitialized = false
    lastDetectionMs = 0L
  }

  private fun emptyResult(
    frameWidth: Double,
    frameHeight: Double,
    processingMs: Double,
    redetected: Boolean = false,
  ): DocumentFrameResult =
    DocumentFrameResult(
      found = false,
      method = "none",
      corners = doubleArrayOf(),
      frameWidth = frameWidth,
      frameHeight = frameHeight,
      confidence = 0.0,
      rotationDeg = 0.0,
      aspectRatio = 0.0,
      perspectiveSkew = 0.0,
      processingMs = processingMs,
      redetected = redetected,
    )

  private fun elapsedMs(startedNs: Long): Double =
    (System.nanoTime() - startedNs) / 1_000_000.0

  companion object {
    private val openCvReady: Boolean by lazy { OpenCVLoader.initLocal() }

    private const val MAX_ANALYSIS_SIDE = 960.0
    private const val MIN_AREA_RATIO = 0.10
    private const val MAX_AREA_RATIO = 0.96
    private const val MIN_QUAD_FILL = 0.70
    private const val MIN_DETECTION_CONFIDENCE = 0.45
    private const val REDETECT_INTERVAL_MS = 900L
    private const val MIN_FEATURES_TO_TRACK = 8
    private const val MIN_HOMOGRAPHY_INLIERS = 8
    private const val MIN_INLIER_RATIO = 0.35
    private const val REFILL_FEATURES_BELOW = 50
  }
}

// -----------------------------------------------------------------------------
// Pure geometry helpers (also mirrored in the iOS C++ implementation)
// -----------------------------------------------------------------------------

/** Order four points clockwise, starting at the top-most (then left-most) corner. */
private fun orderQuad(points: Array<Point>): Array<Point>? {
  if (points.size != 4) {
    return null
  }
  if (points.any { !it.x.isFinite() || !it.y.isFinite() }) {
    return null
  }
  val cx = points.sumOf { it.x } / 4.0
  val cy = points.sumOf { it.y } / 4.0
  val sorted = points.sortedBy { atan2(it.y - cy, it.x - cx) }.toTypedArray()
  var start = 0
  for (index in 1 until 4) {
    if (
      sorted[index].y < sorted[start].y - 0.001 ||
      (abs(sorted[index].y - sorted[start].y) <= 0.001 && sorted[index].x < sorted[start].x)
    ) {
      start = index
    }
  }
  val ordered = Array(4) { sorted[(start + it) % 4] }

  // In image coordinates (y down), a clockwise convex polygon has a positive
  // cross product at every corner.
  for (index in 0 until 4) {
    val a = ordered[index]
    val b = ordered[(index + 1) % 4]
    val c = ordered[(index + 2) % 4]
    val cross = (b.x - a.x) * (c.y - b.y) - (b.y - a.y) * (c.x - b.x)
    if (cross <= 1e-4) {
      return null
    }
  }
  return ordered
}

private fun polygonArea(corners: Array<Point>): Double {
  var sum = 0.0
  for (index in 0 until 4) {
    val a = corners[index]
    val b = corners[(index + 1) % 4]
    sum += a.x * b.y - b.x * a.y
  }
  return abs(sum) / 2.0
}

private fun isInsideFrame(corners: Array<Point>, width: Double, height: Double): Boolean {
  val marginX = 0.10 * width
  val marginY = 0.10 * height
  return corners.all {
    it.x >= -marginX && it.x <= width + marginX && it.y >= -marginY && it.y <= height + marginY
  }
}

private fun shrinkQuad(corners: Array<Point>, factor: Double): Array<Point> {
  var cx = 0.0
  var cy = 0.0
  for (corner in corners) {
    cx += corner.x
    cy += corner.y
  }
  cx /= 4.0
  cy /= 4.0
  return Array(4) { index ->
    Point(
      corners[index].x + (cx - corners[index].x) * factor,
      corners[index].y + (cy - corners[index].y) * factor,
    )
  }
}

private fun applyHomography(h: DoubleArray, point: Point): Point? {
  val denominator = h[6] * point.x + h[7] * point.y + h[8]
  if (abs(denominator) < 1e-9) {
    return null
  }
  val x = (h[0] * point.x + h[1] * point.y + h[2]) / denominator
  val y = (h[3] * point.x + h[4] * point.y + h[5]) / denominator
  if (!x.isFinite() || !y.isFinite()) {
    return null
  }
  return Point(x, y)
}
