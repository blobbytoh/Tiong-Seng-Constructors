import type { Frame } from 'react-native-vision-camera';
import type { DocumentFrameResult } from '@tiongseng/document-tracker';
import type {
  CameraBounds,
  DetectionMethod,
  DocumentObservation,
  Point,
  Quad,
} from './types';

export interface LumaPlaneView {
  buffer: ArrayBuffer;
  width: number;
  height: number;
  bytesPerRow: number;
}

/**
 * Returns a zero-copy view of the Y plane for native OpenCV. Runs in the
 * VisionCamera worklet; the ArrayBuffer is only valid until frame.dispose().
 */
export function readLumaPlane(frame: Frame): LumaPlaneView | null {
  'worklet';

  if (!frame.isPlanar) {
    return null;
  }
  const planes = frame.getPlanes();
  if (planes.length === 0) {
    return null;
  }
  const yPlane = planes[0];
  const planeWidth = Math.round(yPlane.width);
  const planeHeight = Math.round(yPlane.height);
  if (planeWidth <= 0 || planeHeight <= 0 || !yPlane.isValid) {
    return null;
  }
  const bytesPerRow =
    yPlane.bytesPerRow > 0
      ? Math.round(yPlane.bytesPerRow)
      : Math.round(frame.bytesPerRow);
  if (bytesPerRow < planeWidth) {
    return null;
  }
  return {
    buffer: yPlane.getPixelBuffer(),
    width: planeWidth,
    height: planeHeight,
    bytesPerRow,
  };
}

function emptyObservation(
  nativeResult: DocumentFrameResult,
  timestampMs: number,
): DocumentObservation {
  'worklet';

  return {
    found: false,
    method: 'none',
    confidence: 0,
    corners: null,
    cameraBounds: null,
    rotationDeg: 0,
    aspectRatio: 0,
    perspectiveSkew: 0,
    processingMs: nativeResult.processingMs,
    redetected: false,
    timestampMs,
  };
}

/**
 * Convert native luma-plane corners into normalized camera-space corners.
 *
 * Native corners are in luma-plane pixels. VisionCamera's
 * convertFramePointToCameraPoint applies the frame orientation and mirror
 * flags. Converting the four frame corners gives camera-space bounds, which
 * are used to normalize the document corners to 0..1 so Kalman smoothing is
 * independent of sensor resolution or an opaque native coordinate range.
 */
export function buildDocumentObservation(
  frame: Frame,
  nativeResult: DocumentFrameResult,
  timestampMs: number,
): DocumentObservation {
  'worklet';

  if (!nativeResult.found || nativeResult.corners.length !== 8) {
    return emptyObservation(nativeResult, timestampMs);
  }

  try {
    const nativeWidth = nativeResult.frameWidth;
    const nativeHeight = nativeResult.frameHeight;
    if (nativeWidth <= 0 || nativeHeight <= 0) {
      return emptyObservation(nativeResult, timestampMs);
    }

    const scaleX = frame.width / nativeWidth;
    const scaleY = frame.height / nativeHeight;

    const frameTopLeft = frame.convertFramePointToCameraPoint({ x: 0, y: 0 });
    const frameTopRight = frame.convertFramePointToCameraPoint({
      x: frame.width,
      y: 0,
    });
    const frameBottomRight = frame.convertFramePointToCameraPoint({
      x: frame.width,
      y: frame.height,
    });
    const frameBottomLeft = frame.convertFramePointToCameraPoint({
      x: 0,
      y: frame.height,
    });

    const minX = Math.min(
      Math.min(frameTopLeft.x, frameTopRight.x),
      Math.min(frameBottomRight.x, frameBottomLeft.x),
    );
    const maxX = Math.max(
      Math.max(frameTopLeft.x, frameTopRight.x),
      Math.max(frameBottomRight.x, frameBottomLeft.x),
    );
    const minY = Math.min(
      Math.min(frameTopLeft.y, frameTopRight.y),
      Math.min(frameBottomRight.y, frameBottomLeft.y),
    );
    const maxY = Math.max(
      Math.max(frameTopLeft.y, frameTopRight.y),
      Math.max(frameBottomRight.y, frameBottomLeft.y),
    );
    const spanX = maxX - minX;
    const spanY = maxY - minY;
    if (spanX <= 1e-6 || spanY <= 1e-6) {
      return emptyObservation(nativeResult, timestampMs);
    }

    const cameraCorners: Point[] = [];
    for (let index = 0; index < 4; index += 1) {
      const framePoint = {
        x: nativeResult.corners[index * 2] * scaleX,
        y: nativeResult.corners[index * 2 + 1] * scaleY,
      };
      const cameraPoint = frame.convertFramePointToCameraPoint(framePoint);
      if (
        !Number.isFinite(cameraPoint.x) ||
        !Number.isFinite(cameraPoint.y)
      ) {
        return emptyObservation(nativeResult, timestampMs);
      }
      cameraCorners.push({
        x: (cameraPoint.x - minX) / spanX,
        y: (cameraPoint.y - minY) / spanY,
      });
    }

    const bounds: CameraBounds = { minX, minY, maxX, maxY };
    const corners: Quad = [
      cameraCorners[0],
      cameraCorners[1],
      cameraCorners[2],
      cameraCorners[3],
    ];
    const method: DetectionMethod =
      nativeResult.method === 'detection' ||
      nativeResult.method === 'optical-flow'
        ? nativeResult.method
        : 'none';

    return {
      found: true,
      method,
      confidence: Math.min(1, Math.max(0, nativeResult.confidence)),
      corners,
      cameraBounds: bounds,
      rotationDeg: nativeResult.rotationDeg,
      aspectRatio: nativeResult.aspectRatio,
      perspectiveSkew: nativeResult.perspectiveSkew,
      processingMs: nativeResult.processingMs,
      redetected: nativeResult.redetected,
      timestampMs,
    };
  } catch {
    // Damaged/invalid frame or preview coordinate conversion failure.
    return emptyObservation(nativeResult, timestampMs);
  }
}
