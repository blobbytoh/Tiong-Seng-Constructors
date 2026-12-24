import {
  CORNER_KALMAN_CONFIG,
  type CornerKalmanConfig,
} from './config';
import type { Quad } from './types';

/**
 * One axis of a 2D constant-velocity Kalman filter.
 * State is [position, velocity]; covariance is a symmetric 2 x 2 matrix.
 */
interface AxisState {
  position: number;
  velocity: number;
  p00: number;
  p01: number;
  p11: number;
}

export interface CornerKalmanFilter {
  /** Eight axes: corner 0 x, corner 0 y, corner 1 x, ... corner 3 y. */
  axes: AxisState[];
  lastTimestampMs: number;
  config: CornerKalmanConfig;
}

function initialAxis(position: number, config: CornerKalmanConfig): AxisState {
  return {
    position,
    velocity: 0,
    p00: config.measurementNoise * config.measurementNoise,
    p01: 0,
    p11: config.initialVelocityVariance,
  };
}

function predictAxis(axis: AxisState, dt: number, config: CornerKalmanConfig) {
  const q = config.accelerationNoise * config.accelerationNoise;
  const predictedPosition = axis.position + axis.velocity * dt;
  const predictedP00 =
    axis.p00 + dt * (2 * axis.p01 + dt * axis.p11) + (q * dt * dt * dt) / 3;
  const predictedP01 = axis.p01 + dt * axis.p11 + (q * dt * dt) / 2;
  const predictedP11 = axis.p11 + q * dt;

  return {
    position: predictedPosition,
    velocity: axis.velocity,
    p00: predictedP00,
    p01: predictedP01,
    p11: predictedP11,
  };
}

function updateAxis(
  predicted: AxisState,
  measurement: number,
  measurementVariance: number,
): AxisState {
  const innovation = measurement - predicted.position;
  const innovationVariance = predicted.p00 + measurementVariance;
  if (innovationVariance <= 1e-12) {
    return { ...predicted, position: measurement };
  }

  const gainPosition = predicted.p00 / innovationVariance;
  const gainVelocity = predicted.p01 / innovationVariance;

  return {
    position: predicted.position + gainPosition * innovation,
    velocity: predicted.velocity + gainVelocity * innovation,
    p00: predicted.p00 - gainPosition * predicted.p00,
    p01: predicted.p01 - gainPosition * predicted.p01,
    p11: predicted.p11 - gainVelocity * predicted.p01,
  };
}

/** Start a fresh filter at the measured corners. */
export function createCornerKalman(
  corners: Quad,
  timestampMs: number,
  config: CornerKalmanConfig = CORNER_KALMAN_CONFIG,
): CornerKalmanFilter {
  const axes: AxisState[] = [];
  for (let index = 0; index < 4; index += 1) {
    axes.push(initialAxis(corners[index].x, config));
    axes.push(initialAxis(corners[index].y, config));
  }
  return { axes, lastTimestampMs: timestampMs, config };
}

/**
 * Predict from the previous timestamp, then correct with the measured corners.
 * Time is clamped to maxStepSeconds so a stalled stream cannot create a large
 * velocity extrapolation. The filter is mutated and the smoothed quad is
 * returned.
 */
export function smoothCorners(
  filter: CornerKalmanFilter,
  measurement: Quad,
  timestampMs: number,
): Quad {
  const config = filter.config;
  const dtSeconds = Math.min(
    config.maxStepSeconds,
    Math.max(0.001, (timestampMs - filter.lastTimestampMs) / 1000),
  );
  const measurementVariance = config.measurementNoise * config.measurementNoise;

  for (let index = 0; index < 4; index += 1) {
    const xIndex = index * 2;
    const yIndex = xIndex + 1;

    const predictedX = predictAxis(filter.axes[xIndex], dtSeconds, config);
    const predictedY = predictAxis(filter.axes[yIndex], dtSeconds, config);
    filter.axes[xIndex] = updateAxis(
      predictedX,
      measurement[index].x,
      measurementVariance,
    );
    filter.axes[yIndex] = updateAxis(
      predictedY,
      measurement[index].y,
      measurementVariance,
    );
  }

  filter.lastTimestampMs = timestampMs;

  return [
    { x: filter.axes[0].position, y: filter.axes[1].position },
    { x: filter.axes[2].position, y: filter.axes[3].position },
    { x: filter.axes[4].position, y: filter.axes[5].position },
    { x: filter.axes[6].position, y: filter.axes[7].position },
  ];
}
