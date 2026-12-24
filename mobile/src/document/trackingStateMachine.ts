import {
  TRACKING_CONFIDENCE_CONFIG,
  type TrackingConfidenceConfig,
} from './config';
import { cloneQuad, isValidQuad } from './quadGeometry';
import type { DocumentObservation, Quad, TrackingState } from './types';

export interface TrackingMachineState {
  state: TrackingState;
  /** Last accepted (or held) corners in normalized camera space. */
  corners: Quad | null;
  confidence: number;
  graceStartedAt: number | null;
  lostAt: number | null;
  trackingStartedAt: number | null;
  /** Timestamp of the latest observation, or of the latest clock advance. */
  lastObservationAt: number;
}

export interface TrackingStepResult {
  next: TrackingMachineState;
  /** Corners that should update the Kalman filter, or null for no update. */
  acceptedCorners: Quad | null;
  /** True when a brand-new lock starts and the filter must be reset. */
  resetFilter: boolean;
  stateChanged: boolean;
}

export function createTrackingMachineState(
  now: number = 0,
): TrackingMachineState {
  return {
    state: 'searching',
    corners: null,
    confidence: 0,
    graceStartedAt: null,
    lostAt: null,
    trackingStartedAt: null,
    lastObservationAt: now,
  };
}

function lockState(
  now: number,
  corners: Quad,
  confidence: number,
): TrackingMachineState {
  return {
    state: 'tracking',
    corners: cloneQuad(corners),
    confidence,
    graceStartedAt: null,
    lostAt: null,
    trackingStartedAt: now,
    lastObservationAt: now,
  };
}

/**
 * Pure tracking state machine.
 *
 * SEARCHING -> TRACKING: a detection reaches the lock threshold.
 * TRACKING -> REACQUIRING: a result is missing or confidence drops below the
 *   tracking threshold. The overlay corners are kept.
 * REACQUIRING -> TRACKING: a result reaches the recovery threshold within the
 *   grace period.
 * REACQUIRING -> LOST: the grace period ends. The overlay corners are cleared.
 * LOST -> SEARCHING: no detection for the lost hold time.
 * LOST -> TRACKING: a new detection reaches the lock threshold.
 */
export function stepTrackingStateMachine(
  state: TrackingMachineState,
  observation: DocumentObservation,
  config: TrackingConfidenceConfig = TRACKING_CONFIDENCE_CONFIG,
): TrackingStepResult {
  const now = observation.timestampMs;
  const usable =
    observation.found &&
    isValidQuad(observation.corners) &&
    observation.confidence > 0;
  const measured = usable && observation.corners ? observation.corners : null;
  const confidence = usable ? observation.confidence : 0;

  let next: TrackingMachineState;
  let acceptedCorners: Quad | null = null;
  let resetFilter = false;

  switch (state.state) {
    case 'searching': {
      if (measured !== null && confidence >= config.lockThreshold) {
        next = lockState(now, measured, confidence);
        acceptedCorners = cloneQuad(measured);
        resetFilter = true;
      } else {
        next = {
          state: 'searching',
          corners: null,
          confidence: 0,
          graceStartedAt: null,
          lostAt: null,
          trackingStartedAt: null,
          lastObservationAt: now,
        };
      }
      break;
    }

    case 'tracking': {
      if (
        measured !== null &&
        confidence >= config.trackingConfidenceThreshold
      ) {
        next = {
          state: 'tracking',
          corners: cloneQuad(measured),
          confidence,
          graceStartedAt: null,
          lostAt: null,
          trackingStartedAt: state.trackingStartedAt ?? now,
          lastObservationAt: now,
        };
        acceptedCorners = cloneQuad(measured);
      } else {
        // Keep the last corners during the grace period. No Kalman update is
        // made from a weak or missing measurement.
        next = {
          state: 'reacquiring',
          corners: state.corners ? cloneQuad(state.corners) : null,
          confidence: confidence > 0 ? confidence : state.confidence,
          graceStartedAt: now,
          lostAt: null,
          trackingStartedAt: state.trackingStartedAt,
          lastObservationAt: now,
        };
      }
      break;
    }

    case 'reacquiring': {
      const graceStartedAt = state.graceStartedAt ?? now;
      if (measured !== null && confidence >= config.reacquireThreshold) {
        next = {
          state: 'tracking',
          corners: cloneQuad(measured),
          confidence,
          graceStartedAt: null,
          lostAt: null,
          trackingStartedAt: state.trackingStartedAt ?? now,
          lastObservationAt: now,
        };
        acceptedCorners = cloneQuad(measured);
      } else if (now - graceStartedAt >= config.gracePeriodMs) {
        next = {
          state: 'lost',
          corners: null,
          confidence: 0,
          graceStartedAt: null,
          lostAt: now,
          trackingStartedAt: null,
          lastObservationAt: now,
        };
      } else {
        next = {
          state: 'reacquiring',
          corners: state.corners ? cloneQuad(state.corners) : null,
          confidence: state.confidence * 0.85,
          graceStartedAt,
          lostAt: null,
          trackingStartedAt: state.trackingStartedAt,
          lastObservationAt: now,
        };
      }
      break;
    }

    case 'lost': {
      const lostAt = state.lostAt ?? now;
      if (measured !== null && confidence >= config.lockThreshold) {
        next = lockState(now, measured, confidence);
        acceptedCorners = cloneQuad(measured);
        resetFilter = true;
      } else if (now - lostAt >= config.lostHoldMs) {
        next = {
          state: 'searching',
          corners: null,
          confidence: 0,
          graceStartedAt: null,
          lostAt: null,
          trackingStartedAt: null,
          lastObservationAt: now,
        };
      } else {
        next = {
          state: 'lost',
          corners: null,
          confidence: 0,
          graceStartedAt: null,
          lostAt,
          trackingStartedAt: null,
          lastObservationAt: now,
        };
      }
      break;
    }
  }

  return {
    next,
    acceptedCorners,
    resetFilter,
    stateChanged: next.state !== state.state,
  };
}
