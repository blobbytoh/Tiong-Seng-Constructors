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
    val enhanced = Mat()
    val enhancedBlur = Mat()
    val edgesA = Mat()
    val edgesB = Mat()
    val softBlur = Mat()
    val softEdges = Mat()
    val edges = Mat()
    val segBlur = Mat()
    val edgeBand = Mat()
    val closedEdges = Mat()
    val otsu = Mat()
    val otsuInv = Mat()
    val otsuClosed = Mat()
    val otsuInvClosed = Mat()
    val adaptive = Mat()
    val adaptiveClosed = Mat()
    val hierarchy = Mat()
    val closeKernel = Imgproc.getStructuringElement(Imgproc.MORPH_RECT, Size(5.0, 5.0))
    val openKernel = Imgproc.getStructuringElement(Imgproc.MORPH_RECT, Size(5.0, 5.0))
    val bandKernel = Imgproc.getStructuringElement(Imgproc.MORPH_RECT, Size(7.0, 7.0))
    val clahe = Imgproc.createCLAHE(2.0, Size(8.0, 8.0))
    val contours = ArrayList<MatOfPoint>()

    try {
      // 1. Grayscale is already provided by the Y plane.
      // 2. Blur for noise control and CLAHE for uneven lighting.
      Imgproc.GaussianBlur(gray, blurred, Size(5.0, 5.0), 0.0)
      clahe.apply(gray, enhanced)
      Imgproc.GaussianBlur(enhanced, enhancedBlur, Size(5.0, 5.0), 0.0)

      // 3. Two Canny passes: a balanced pass on the original blur, and a
      //    lower-threshold pass on the CLAHE image to catch weak page borders.
      val meanBlur = Core.mean(blurred).`val`[0]
      val lowBlur = max(12.0, meanBlur * 0.55)
      val highBlur = min(240.0, max(lowBlur * 1.8, meanBlur * 1.15))
      Imgproc.Canny(blurred, edgesA, lowBlur, highBlur, 3, false)

      val meanEnhanced = Core.mean(enhancedBlur).`val`[0]
      val lowEnhanced = max(10.0, meanEnhanced * 0.45)
      val highEnhanced = min(235.0, max(lowEnhanced * 1.8, meanEnhanced))
      Imgproc.Canny(enhancedBlur, edgesB, lowEnhanced, highEnhanced, 3, false)

      Core.bitwise_or(edgesA, edgesB, edges)

      // A soft pass on a heavily blurred image catches faint page borders on
      // low-contrast surfaces without adding much background texture.
      Imgproc.GaussianBlur(gray, softBlur, Size(9.0, 9.0), 2.0)
      Imgproc.Canny(softBlur, softEdges, 8.0, 24.0, 3, false)
      Core.bitwise_or(edges, softEdges, edges)
      Imgproc.dilate(edges, edgeBand, bandKernel)
      Imgproc.morphologyEx(edges, closedEdges, Imgproc.MORPH_CLOSE, closeKernel)

      // 4. Otsu segmentation in both polarities finds a bright page on a dark
      //    desk and a dark page on a bright desk even when Canny is weak. Use a
      //    large blur of the raw gray image so ink and print do not skew the
      //    split between page and desk.
      Imgproc.GaussianBlur(gray, segBlur, Size(21.0, 21.0), 0.0)
      Imgproc.threshold(segBlur, otsu, 0.0, 255.0, Imgproc.THRESH_BINARY + Imgproc.THRESH_OTSU)
      Core.bitwise_not(otsu, otsuInv)
      Imgproc.morphologyEx(otsu, otsuClosed, Imgproc.MORPH_OPEN, openKernel)
      Imgproc.morphologyEx(otsuClosed, otsuClosed, Imgproc.MORPH_CLOSE, closeKernel)
      Imgproc.morphologyEx(otsuInv, otsuInvClosed, Imgproc.MORPH_OPEN, openKernel)
      Imgproc.morphologyEx(otsuInvClosed, otsuInvClosed, Imgproc.MORPH_CLOSE, closeKernel)

      // 5. A local adaptive threshold adds a candidate mask for shadows and
      //    gradient lighting across the page.
      Imgproc.adaptiveThreshold(
        enhancedBlur,
        adaptive,
        255.0,
        Imgproc.ADAPTIVE_THRESH_GAUSSIAN_C,
        Imgproc.THRESH_BINARY,
        51,
        2.0,
      )
      Imgproc.morphologyEx(adaptive, adaptiveClosed, Imgproc.MORPH_CLOSE, closeKernel)
      Imgproc.morphologyEx(adaptiveClosed, adaptiveClosed, Imgproc.MORPH_OPEN, openKernel)

      val edgeBytes = ByteArray(analysisW * analysisH)
      val edgeBandBytes = ByteArray(analysisW * analysisH)
      val grayBytes = ByteArray(analysisW * analysisH)
      edges.get(0, 0, edgeBytes)
      edgeBand.get(0, 0, edgeBandBytes)
      blurred.get(0, 0, grayBytes)

      val masks = listOf(closedEdges, otsuClosed, otsuInvClosed, adaptiveClosed)
      val epsilons = doubleArrayOf(0.012, 0.02, 0.03, 0.04, 0.055, 0.075)
      var best: DetectionResult? = null
      var bestScore = -1.0

      for (mask in masks) {
        contours.clear()
        Imgproc.findContours(
          mask,
          contours,
          hierarchy,
          Imgproc.RETR_LIST,
          Imgproc.CHAIN_APPROX_SIMPLE,
        )
        contours.sortByDescending { Imgproc.contourArea(it) }
        val inspectCount = min(contours.size, MAX_CONTOURS_PER_MASK)

        for (index in 0 until inspectCount) {
          val contour = contours[index]
          val contourArea = Imgproc.contourArea(contour)
          if (contourArea <= 0.0 || contourArea / frameArea < MIN_AREA_RATIO * 0.75) {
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
                val score = scoreQuad(
                  ordered,
                  contourArea,
                  frameArea,
                  edgeBandBytes,
                  grayBytes,
                  analysisW,
                  analysisH,
                )
                if (score > bestScore) {
                  bestScore = score
                  best = DetectionResult(ordered, score)
                }
              } finally {
                approx.release()
              }
            }
          } finally {
            contour2f.release()
          }
        }
        contours.forEach { it.release() }
        contours.clear()
      }

      val detected = best ?: return null
      val refined = refineCorners(detected.corners, edgeBytes, analysisW, analysisH)
      return DetectionResult(refined, detected.confidence)
    } finally {
      blurred.release()
      enhanced.release()
      enhancedBlur.release()
      edgesA.release()
      edgesB.release()
      softBlur.release()
      softEdges.release()
      edges.release()
      segBlur.release()
      edgeBand.release()
      closedEdges.release()
      otsu.release()
      otsuInv.release()
      otsuClosed.release()
      otsuInvClosed.release()
      adaptive.release()
      adaptiveClosed.release()
      hierarchy.release()
      closeKernel.release()
      openKernel.release()
      bandKernel.release()
      contours.forEach { it.release() }
    }
  }

  private fun scoreQuad(
    corners: Array<Point>,
    contourArea: Double,
    frameArea: Double,
    bandBytes: ByteArray,
    grayBytes: ByteArray,
    width: Int,
    height: Int,
  ): Double {
    val quadArea = polygonArea(corners)
    if (quadArea <= 0.0) {
      return -1.0
    }
    val areaRatio = quadArea / frameArea
    if (areaRatio < MIN_AREA_RATIO || areaRatio > MAX_AREA_RATIO) {
      return -1.0
    }

    // A real page outline fills most of the polygon that wraps it.
    val quadFill = (contourArea / quadArea).coerceIn(0.0, 1.0)
    if (quadFill < MIN_QUAD_FILL) {
      return -1.0
    }
    val minAngle = minCornerAngleDeg(corners)
    if (minAngle < MIN_CORNER_ANGLE_DEG) {
      return -1.0
    }
    val aspect = quadAspect(corners)
    if (aspect > MAX_ASPECT_RATIO) {
      return -1.0
    }

    // Fraction of sampled edge points that sit on a Canny edge.
    val edgeSupport = sampleEdgeSupport(corners, bandBytes, width, height)
    if (edgeSupport < MIN_EDGE_SUPPORT) {
      return -1.0
    }

    // A page usually differs in brightness from the surface around it. The
    // contrast term rejects rectangles that only share a few edge pixels.
    // A negative result means the page fills the frame and has no outside
    // pixels; use a neutral score instead of rejecting a full-frame page.
    val contrast = sampleInsideOutsideContrast(corners, grayBytes, width, height)
    if (contrast >= 0.0 && contrast < MIN_CONTRAST) {
      return -1.0
    }

    val fillScore = ((quadFill - 0.55) / 0.40).coerceIn(0.0, 1.0)
    val areaScore = ((areaRatio - MIN_AREA_RATIO) / 0.45).coerceIn(0.0, 1.0)
    val contrastScore =
      if (contrast < 0.0) 0.5 else (contrast / 64.0).coerceIn(0.0, 1.0)
    val angleScore = ((minAngle - MIN_CORNER_ANGLE_DEG) / 40.0).coerceIn(0.0, 1.0)
    val aspectScore = when {
      aspect < 1.05 -> ((aspect - 0.90) / 0.15).coerceIn(0.0, 1.0)
      aspect <= 3.6 -> 1.0
      else -> ((MAX_ASPECT_RATIO - aspect) / (MAX_ASPECT_RATIO - 3.6)).coerceIn(0.0, 1.0)
    }

    return (
      0.20 * fillScore +
        0.15 * areaScore +
        0.30 * edgeSupport +
        0.20 * contrastScore +
        0.05 * angleScore +
        0.10 * aspectScore
      ).coerceIn(0.0, 1.0)
  }

  private fun minCornerAngleDeg(corners: Array<Point>): Double {
    var smallest = 180.0
    for (index in 0 until 4) {
      val previous = corners[(index + 3) % 4]
      val current = corners[index]
      val next = corners[(index + 1) % 4]
      val ax = previous.x - current.x
      val ay = previous.y - current.y
      val bx = next.x - current.x
      val by = next.y - current.y
      val lengthA = hypot(ax, ay)
      val lengthB = hypot(bx, by)
      if (lengthA < 1e-6 || lengthB < 1e-6) {
        return 0.0
      }
      val cosine = ((ax * bx + ay * by) / (lengthA * lengthB)).coerceIn(-1.0, 1.0)
      val angle = Math.toDegrees(Math.acos(cosine))
      if (angle < smallest) {
        smallest = angle
      }
    }
    return smallest
  }

  private fun quadAspect(corners: Array<Point>): Double {
    val top = hypot(corners[1].x - corners[0].x, corners[1].y - corners[0].y)
    val right = hypot(corners[2].x - corners[1].x, corners[2].y - corners[1].y)
    val bottom = hypot(corners[2].x - corners[3].x, corners[2].y - corners[3].y)
    val left = hypot(corners[3].x - corners[0].x, corners[3].y - corners[0].y)
    val averageWidth = (top + bottom) / 2.0
    val averageHeight = (left + right) / 2.0
    val longSide = max(averageWidth, averageHeight)
    val shortSide = max(1.0, min(averageWidth, averageHeight))
    return longSide / shortSide
  }

  private fun medianOf(values: ArrayList<Int>): Double {
    values.sort()
    val middle = values.size / 2
    return if (values.size % 2 == 0) {
      (values[middle - 1] + values[middle]) / 2.0
    } else {
      values[middle].toDouble()
    }
  }

  private fun sampleInsideOutsideContrast(
    corners: Array<Point>,
    grayBytes: ByteArray,
    width: Int,
    height: Int,
  ): Double {
    // Use medians so printed text and table lines inside the page do not lower
    // its brightness, and a printed box does not look like a separate page.
    val insideValues = ArrayList<Int>()
    for (uIndex in 1..5) {
      val u = uIndex / 6.0
      for (vIndex in 1..5) {
        val v = vIndex / 6.0
        val px = (1 - u) * (1 - v) * corners[0].x +
          u * (1 - v) * corners[1].x +
          u * v * corners[2].x +
          (1 - u) * v * corners[3].x
        val py = (1 - u) * (1 - v) * corners[0].y +
          u * (1 - v) * corners[1].y +
          u * v * corners[2].y +
          (1 - u) * v * corners[3].y
        val x = px.roundToInt()
        val y = py.roundToInt()
        if (x in 0 until width && y in 0 until height) {
          insideValues.add(grayBytes[y * width + x].toInt() and 0xFF)
        }
      }
    }
    if (insideValues.isEmpty()) {
      return 0.0
    }

    val diagonal = max(
      hypot(corners[2].x - corners[0].x, corners[2].y - corners[0].y),
      hypot(corners[3].x - corners[1].x, corners[3].y - corners[1].y),
    )
    val baseOffset = max(3.0, diagonal * 0.025)
    val fractions = doubleArrayOf(0.2, 0.35, 0.5, 0.65, 0.8)
    val scales = doubleArrayOf(1.0, 0.5, 0.25)
    val outsideValues = ArrayList<Int>()
    // A page that fills the frame has few or no outside pixels. Try a closer
    // ring before giving up.
    for (scale in scales) {
      val offset = max(2.0, baseOffset * scale)
      outsideValues.clear()
      for (edge in 0 until 4) {
        val a = corners[edge]
        val b = corners[(edge + 1) % 4]
        val dx = b.x - a.x
        val dy = b.y - a.y
        val length = hypot(dx, dy)
        if (length < 1e-6) {
          continue
        }
        // Clockwise quad in image coordinates: the outward normal is (dy, -dx).
        val nx = dy / length
        val ny = -dx / length
        for (fraction in fractions) {
          val x = (a.x + dx * fraction + nx * offset).roundToInt()
          val y = (a.y + dy * fraction + ny * offset).roundToInt()
          if (x in 0 until width && y in 0 until height) {
            outsideValues.add(grayBytes[y * width + x].toInt() and 0xFF)
          }
        }
      }
      if (outsideValues.size >= 4) {
        break
      }
    }
    if (outsideValues.isEmpty()) {
      return -1.0
    }
    return abs(medianOf(insideValues) - medianOf(outsideValues))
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

  private data class LineFit(
    val px: Double,
    val py: Double,
    val dx: Double,
    val dy: Double,
  )

  /**
   * Fit one line to Canny edge pixels near each side and intersect the lines.
   * This removes pixel stair-steps from the approximated contour and makes the
   * boundary corners sit on the real page edge.
   */
  private fun refineCorners(
    corners: Array<Point>,
    edgeBytes: ByteArray,
    width: Int,
    height: Int,
  ): Array<Point> {
    val band = max(3, (min(width, height) * 0.006).roundToInt())
    val lines = arrayOfNulls<LineFit>(4)
    for (edge in 0 until 4) {
      val a = corners[edge]
      val b = corners[(edge + 1) % 4]
      val dx = b.x - a.x
      val dy = b.y - a.y
      val length = hypot(dx, dy)
      if (length < 12.0) {
        return corners
      }
      val tx = dx / length
      val ty = dy / length
      val nx = -ty
      val ny = tx
      val samples = ArrayList<Point>()
      val step = max(2.0, length / 80.0)
      var distance = length * 0.10
      while (distance <= length * 0.90) {
        val cx = a.x + tx * distance
        val cy = a.y + ty * distance
        var found = false
        for (offset in 0..band) {
          val signs = if (offset == 0) intArrayOf(0) else intArrayOf(offset, -offset)
          for (sign in signs) {
            val px = (cx + nx * sign).roundToInt()
            val py = (cy + ny * sign).roundToInt()
            if (
              px in 1 until width - 1 &&
              py in 1 until height - 1 &&
              edgeBytes[py * width + px].toInt() != 0
            ) {
              samples.add(Point(px.toDouble(), py.toDouble()))
              found = true
              break
            }
          }
          if (found) {
            break
          }
        }
        distance += step
      }
      lines[edge] = fitLineRobust(samples)
    }
    if (lines.any { it == null }) {
      return corners
    }

    val refined = ArrayList<Point>(4)
    for (index in 0 until 4) {
      val previous = lines[(index + 3) % 4] ?: return corners
      val next = lines[index] ?: return corners
      val corner = intersectLines(previous, next) ?: return corners
      refined.add(corner)
    }

    val maxShift = max(10.0, min(width, height) * 0.04)
    for (index in 0 until 4) {
      val moved = hypot(
        refined[index].x - corners[index].x,
        refined[index].y - corners[index].y,
      )
      if (!moved.isFinite() || moved > maxShift) {
        return corners
      }
    }
    val originalArea = polygonArea(corners)
    val refinedArea = polygonArea(refined.toTypedArray())
    if (
      originalArea <= 0.0 ||
      refinedArea < originalArea * 0.70 ||
      refinedArea > originalArea * 1.30
    ) {
      return corners
    }
    return orderQuad(refined.toTypedArray()) ?: corners
  }

  private fun fitLineRobust(points: List<Point>): LineFit? {
    if (points.size < 12) {
      return null
    }
    val first = fitLine(points) ?: return null
    val trimmed = points.filter { point ->
      abs((point.x - first.px) * first.dy - (point.y - first.py) * first.dx) <= 1.8
    }
    if (trimmed.size < 8) {
      return null
    }
    return fitLine(trimmed)
  }

  private fun fitLine(points: List<Point>): LineFit? {
    var meanX = 0.0
    var meanY = 0.0
    for (point in points) {
      meanX += point.x
      meanY += point.y
    }
    meanX /= points.size
    meanY /= points.size
    var sxx = 0.0
    var sxy = 0.0
    var syy = 0.0
    for (point in points) {
      val dx = point.x - meanX
      val dy = point.y - meanY
      sxx += dx * dx
      sxy += dx * dy
      syy += dy * dy
    }
    val spread = sxx + syy
    if (spread < 1e-6) {
      return null
    }
    val theta = 0.5 * atan2(2.0 * sxy, sxx - syy)
    val dx = Math.cos(theta)
    val dy = Math.sin(theta)
    var residual = 0.0
    for (point in points) {
      val distance = (point.x - meanX) * dy - (point.y - meanY) * dx
      residual += distance * distance
    }
    if (residual / points.size > 4.0) {
      return null
    }
    return LineFit(meanX, meanY, dx, dy)
  }

  private fun intersectLines(first: LineFit, second: LineFit): Point? {
    val cross = first.dx * second.dy - first.dy * second.dx
    if (abs(cross) < 1e-6) {
      return null
    }
    val deltaX = second.px - first.px
    val deltaY = second.py - first.py
    val t = (deltaX * second.dy - deltaY * second.dx) / cross
    val x = first.px + t * first.dx
    val y = first.py + t * first.dy
    if (!x.isFinite() || !y.isFinite()) {
      return null
    }
    return Point(x, y)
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

    private const val MAX_ANALYSIS_SIDE = 1024.0
    private const val MIN_AREA_RATIO = 0.06
    private const val MAX_AREA_RATIO = 0.985
    private const val MIN_QUAD_FILL = 0.58
    private const val MIN_EDGE_SUPPORT = 0.10
    private const val MIN_CORNER_ANGLE_DEG = 35.0
    private const val MAX_ASPECT_RATIO = 6.0
    private const val MIN_CONTRAST = 6.0
    private const val MAX_CONTOURS_PER_MASK = 8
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
