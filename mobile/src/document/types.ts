export interface Point {
  x: number;
  y: number;
}

/** Four corners in clockwise order: top-left, top-right, bottom-right, bottom-left. */
export type Quad = [Point, Point, Point, Point];

export type DetectionMethod = 'detection' | 'optical-flow' | 'none';

export type TrackingState = 'searching' | 'tracking' | 'reacquiring' | 'lost';

/**
 * Bounds of the camera sensor coordinate space, measured by converting the
 * four corners of a frame with VisionCamera. Camera points are opaque native
 * coordinates, so the JS layer normalizes them into 0..1 using these bounds.
 */
export interface CameraBounds {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

/** One native tracker result, after converting corners to normalized camera space. */
export interface DocumentObservation {
  found: boolean;
  method: DetectionMethod;
  confidence: number;
  /** Normalized camera-space corners (u and v in 0..1), clockwise from top-left. */
  corners: Quad | null;
  cameraBounds: CameraBounds | null;
  rotationDeg: number;
  aspectRatio: number;
  perspectiveSkew: number;
  processingMs: number;
  redetected: boolean;
  timestampMs: number;
}

/** Plain data for the scanner HUD and the boundary overlay. */
export interface TrackingSnapshot {
  state: TrackingState;
  /** Smoothed normalized camera-space corners to draw, or null when hidden. */
  corners: Quad | null;
  cameraBounds: CameraBounds | null;
  confidence: number;
  method: DetectionMethod;
  rotationDeg: number;
  aspectRatio: number;
  perspectiveSkew: number;
  redetected: boolean;
  processingMs: number | null;
  trackingFps: number;
  updatedAt: number;
  graceRemainingMs: number | null;
  error: string | null;
}
