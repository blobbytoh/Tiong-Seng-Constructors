import type { Frame } from 'react-native-vision-camera';

export interface LumaStats {
  /** Mean luma value in the 0 to 255 range. */
  mean: number;
  /** Population standard deviation of sampled luma values. */
  contrast: number;
  /** Number of pixels read from the luma plane. */
  samples: number;
}

export interface FrameAnalysis {
  width: number;
  height: number;
  pixelFormat: string;
  orientation: string;
  isMirrored: boolean;
  /**
   * Null when the frame does not expose a readable Y plane. The stream can
   * still be healthy; only the brightness probe is unavailable.
   */
  luma: LumaStats | null;
}

/**
 * Sample a grid of luma bytes from a Y plane or a grayscale buffer.
 *
 * Kept as a separate worklet so it can be unit tested on Node and reused by
 * the Phase 2 detector when it needs a cheap image preview.
 */
export function sampleLumaPlane(
  pixels: Uint8Array,
  width: number,
  height: number,
  bytesPerRow: number,
  gridSize: number,
): LumaStats | null {
  'worklet';

  if (
    width <= 0 ||
    height <= 0 ||
    bytesPerRow < width ||
    gridSize <= 0 ||
    pixels.length < width
  ) {
    return null;
  }

  // The final row may not contain the full stride padding.
  const rowsInBuffer = Math.floor((pixels.length - width) / bytesPerRow) + 1;
  const lastRow = Math.min(height, rowsInBuffer);
  const columns = Math.min(gridSize, width);
  const rows = Math.min(gridSize, lastRow);

  let samples = 0;
  let sum = 0;
  let sumOfSquares = 0;

  // Pick the centre of each equal band. This gives exactly `columns x rows`
  // samples for every frame size, so the work per frame is predictable.
  for (let row = 0; row < rows; row += 1) {
    const y = Math.floor(((row + 0.5) * lastRow) / rows);
    const rowOffset = y * bytesPerRow;
    for (let column = 0; column < columns; column += 1) {
      const x = Math.floor(((column + 0.5) * width) / columns);
      const value = pixels[rowOffset + x];
      sum += value;
      sumOfSquares += value * value;
      samples += 1;
    }
  }

  if (samples === 0) {
    return null;
  }

  const mean = sum / samples;
  const variance = Math.max(0, sumOfSquares / samples - mean * mean);

  return {
    mean,
    contrast: Math.sqrt(variance),
    samples,
  };
}

/**
 * Runs on the frame-processing worklet, never on the UI or camera thread.
 *
 * Phase 1 reads a small Y-plane grid as a real stream health signal. Phase 2
 * will pass the same Frame to a native OpenCV detector instead.
 */
export function analyseFrame(frame: Frame, gridSize: number): FrameAnalysis {
  'worklet';

  let luma: LumaStats | null = null;

  if (frame.isPlanar) {
    const planes = frame.getPlanes();
    if (planes.length > 0) {
      const yPlane = planes[0];
      const planeWidth = Math.round(yPlane.width);
      const planeHeight = Math.round(yPlane.height);
      const bytesPerRow =
        yPlane.bytesPerRow > 0 ? yPlane.bytesPerRow : frame.bytesPerRow;

      if (planeWidth > 0 && planeHeight > 0 && yPlane.isValid) {
        const buffer = yPlane.getPixelBuffer();
        luma = sampleLumaPlane(
          new Uint8Array(buffer),
          planeWidth,
          planeHeight,
          bytesPerRow,
          gridSize,
        );
      }
    }
  }

  return {
    width: Math.round(frame.width),
    height: Math.round(frame.height),
    pixelFormat: frame.pixelFormat,
    orientation: frame.orientation,
    isMirrored: frame.isMirrored,
    luma,
  };
}
