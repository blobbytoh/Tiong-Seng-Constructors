import type { Point, Quad, TrackingSnapshot } from './types';

/** A native VisionCamera `CameraRef` provides this method. */
export interface CameraPointMapper {
  convertCameraPointToViewPoint(point: Point): Point;
}

/**
 * Convert normalized, smoothed camera corners into preview view coordinates.
 *
 * Camera points use an opaque native coordinate space. The observation stores
 * the camera-space bounds of a full frame, so this function maps 0..1 back to
 * camera points and lets VisionCamera apply orientation, scaling and the
 * preview crop. It returns null until the preview is ready.
 */
export function mapTrackingToView(
  snapshot: TrackingSnapshot,
  camera: CameraPointMapper | null | undefined,
): Quad | null {
  if (
    camera == null ||
    snapshot.corners == null ||
    snapshot.cameraBounds == null
  ) {
    return null;
  }

  const bounds = snapshot.cameraBounds;
  const spanX = bounds.maxX - bounds.minX;
  const spanY = bounds.maxY - bounds.minY;
  if (spanX <= 1e-6 || spanY <= 1e-6) {
    return null;
  }

  try {
    const mapped = snapshot.corners.map(corner => {
      const cameraPoint = {
        x: bounds.minX + corner.x * spanX,
        y: bounds.minY + corner.y * spanY,
      };
      const viewPoint = camera.convertCameraPointToViewPoint(cameraPoint);
      return { x: viewPoint.x, y: viewPoint.y };
    });

    const quad = mapped as Quad;
    if (
      quad.some(
        point => !Number.isFinite(point.x) || !Number.isFinite(point.y),
      )
    ) {
      return null;
    }
    return quad;
  } catch {
    // The preview can be between sessions. Hide the boundary until it is ready.
    return null;
  }
}
