/**
 * Phase 2 and 3 document scanning settings.
 *
 * OpenCV detection and optical-flow tracking run at most TRACKING_TARGET_FPS
 * times per second, while the camera preview and 32 x 32 stream health sample
 * keep running at the camera rate.
 */
export const TRACKING_TARGET_FPS = 14;
export const TRACKING_INTERVAL_MS = Math.round(1000 / TRACKING_TARGET_FPS);

/** The HUD is refreshed at most ten times per second. */
export const TRACKING_UI_INTERVAL_MS = 100;

/** No native observation for this long is treated as a tracking miss. */
export const OBSERVATION_TIMEOUT_MS = 300;

/** How often the JS state machine checks for grace-period and lost-state expiry. */
export const OBSERVATION_TICK_MS = 100;

export interface TrackingConfidenceConfig {
  /** Minimum confidence to lock onto a new document from SEARCHING or LOST. */
  lockThreshold: number;
  /** Minimum confidence to stay in TRACKING. Below this, REACQUIRING starts. */
  trackingConfidenceThreshold: number;
  /** Minimum confidence to recover from REACQUIRING back to TRACKING. */
  reacquireThreshold: number;
  /** Overlay stays visible in REACQUIRING for this long before LOST. */
  gracePeriodMs: number;
  /** LOST is shown for at least this long before the machine returns to SEARCHING. */
  lostHoldMs: number;
}

export const TRACKING_CONFIDENCE_CONFIG: TrackingConfidenceConfig = {
  lockThreshold: 0.55,
  trackingConfidenceThreshold: 0.35,
  reacquireThreshold: 0.45,
  gracePeriodMs: 700,
  lostHoldMs: 600,
};

export interface CornerKalmanConfig {
  /** Measurement noise standard deviation, in normalized corner units. */
  measurementNoise: number;
  /** Acceleration noise standard deviation, in normalized corner units per second squared. */
  accelerationNoise: number;
  /** Initial velocity uncertainty, in normalized units per second. */
  initialVelocityVariance: number;
  /** Largest time step used for one prediction, in seconds. */
  maxStepSeconds: number;
}

export const CORNER_KALMAN_CONFIG: CornerKalmanConfig = {
  measurementNoise: 0.012,
  accelerationNoise: 0.3,
  initialVelocityVariance: 4,
  maxStepSeconds: 0.3,
};

/** Reinitialise smoothing if a recovery is farther than this (normalized units). */
export const MAX_KALMAN_JUMP = 0.3;

/** Reinitialise smoothing if the filter has not been updated for this long. */
export const KALMAN_RESET_GAP_MS = 300;
