import type { HybridObject } from 'react-native-nitro-modules';

/**
 * One native processing result for a grayscale camera frame.
 *
 * Coordinates are in the luma-plane's own pixel space, ordered clockwise from
 * the top-left corner: top-left, top-right, bottom-right, bottom-left. The JS
 * layer converts them to camera points before they reach the tracker state
 * machine, so orientation and preview cropping are handled by VisionCamera.
 */
export interface DocumentFrameResult {
  /** True when detection or optical-flow tracking found a usable document. */
  found: boolean;
  /** "detection", "optical-flow" or "none". */
  method: string;
  /** Eight numbers: x0, y0, x1, y1, x2, y2, x3, y3. Empty when not found. */
  corners: number[];
  /** Width of the luma plane that was passed in. */
  frameWidth: number;
  /** Height of the luma plane that was passed in. */
  frameHeight: number;
  /** Confidence from 0 to 1. */
  confidence: number;
  /** Rotation of the first document edge in frame space, in degrees. */
  rotationDeg: number;
  /** Long edge divided by short edge. Always at least 1. */
  aspectRatio: number;
  /** Average opposite-edge difference, 0 (rectangle) to 1 (strong skew). */
  perspectiveSkew: number;
  /** Time spent inside the native tracker, in milliseconds. */
  processingMs: number;
  /** True when this result came from a periodic or recovery detection. */
  redetected: boolean;
}

/**
 * Result of straightening a captured still photo of a document.
 *
 * The document is found again on the full-resolution photo with the same
 * detector the live tracker uses, then warped to a flat, upright page.
 */
export interface RectifyResult {
  /** True when a document was found and the output files were written. */
  ok: boolean;
  /** Why rectification failed, or an empty string. */
  error: string;
  /** Straightened colour page (JPEG). Kept as the scan image. */
  outputPath: string;
  /** Contrast-enhanced copy for OCR (JPEG). */
  enhancedPath: string;
  /** Output size in pixels. */
  width: number;
  height: number;
  /** Detected corners in upright photo pixels: x0, y0, ... x3, y3. */
  corners: number[];
  /** Detection confidence from 0 to 1. */
  confidence: number;
  /** Variance of the Laplacian on the page. Higher is sharper. */
  sharpness: number;
  /** Time spent in native code, in milliseconds. */
  processingMs: number;
}

/**
 * Stateful native OpenCV document tracker.
 *
 * The JS frame worklet calls `processFrame` synchronously with the Y plane
 * ArrayBuffer (no copy). The call runs on the VisionCamera async worklet
 * thread, never on the UI thread. `reset` clears the tracking state when the
 * camera session stops or restarts.
 */
export interface DocumentTracker
  extends HybridObject<{ ios: 'c++'; android: 'kotlin' }> {
  processFrame(
    luma: ArrayBuffer,
    width: number,
    height: number,
    bytesPerRow: number,
    timestampMs: number,
  ): DocumentFrameResult;

  reset(): void;

  /**
   * Find the document on a captured JPEG, warp it flat and upright, and write
   * a straightened copy plus an enhanced copy for OCR. Runs on a background
   * thread. Stateless: it does not touch the live tracking state.
   */
  rectifyDocument(
    inputPath: string,
    outputPath: string,
    enhancedPath: string,
  ): Promise<RectifyResult>;
}
