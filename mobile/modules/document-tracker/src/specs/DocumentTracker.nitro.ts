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
}
