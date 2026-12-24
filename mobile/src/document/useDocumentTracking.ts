import { useCallback, useEffect, useRef, useState } from 'react';
import type { DocumentTracker } from '@tiongseng/document-tracker';
import {
  KALMAN_RESET_GAP_MS,
  MAX_KALMAN_JUMP,
  OBSERVATION_TICK_MS,
  OBSERVATION_TIMEOUT_MS,
  TRACKING_CONFIDENCE_CONFIG,
  TRACKING_UI_INTERVAL_MS,
} from './config';
import {
  createCornerKalman,
  smoothCorners,
  type CornerKalmanFilter,
} from './kalman';
import { createNativeDocumentTracker } from './nativeTracker';
import {
  alignQuadToReference,
  cloneBounds,
  cloneQuad,
  maxCornerShift,
} from './quadGeometry';
import {
  createTrackingMachineState,
  stepTrackingStateMachine,
  type TrackingMachineState,
} from './trackingStateMachine';
import type {
  CameraBounds,
  DetectionMethod,
  DocumentObservation,
  Quad,
  TrackingSnapshot,
} from './types';

interface TrackingMetrics {
  method: DetectionMethod;
  rotationDeg: number;
  aspectRatio: number;
  perspectiveSkew: number;
  redetected: boolean;
  processingMs: number;
}

const EMPTY_METRICS: TrackingMetrics = {
  method: 'none',
  rotationDeg: 0,
  aspectRatio: 0,
  perspectiveSkew: 0,
  redetected: false,
  processingMs: 0,
};

function makeInitialSnapshot(error: string | null): TrackingSnapshot {
  return {
    state: 'searching',
    corners: null,
    cameraBounds: null,
    confidence: 0,
    method: 'none',
    rotationDeg: 0,
    aspectRatio: 0,
    perspectiveSkew: 0,
    redetected: false,
    processingMs: null,
    trackingFps: 0,
    updatedAt: Date.now(),
    graceRemainingMs: null,
    error,
  };
}

function emptyObservation(timestampMs: number): DocumentObservation {
  return {
    found: false,
    method: 'none',
    confidence: 0,
    corners: null,
    cameraBounds: null,
    rotationDeg: 0,
    aspectRatio: 0,
    perspectiveSkew: 0,
    processingMs: 0,
    redetected: false,
    timestampMs,
  };
}

export interface DocumentTrackingController {
  snapshot: TrackingSnapshot;
  tracker: DocumentTracker | null;
  handleObservation: (observation: DocumentObservation) => void;
}

/**
 * Owns the JS side of Phase 2 and 3 tracking:
 * - the confidence state machine (SEARCHING / TRACKING / REACQUIRING / LOST),
 * - corner alignment for cyclic reordering,
 * - Kalman smoothing of the four corners,
 * - a small timer that advances the state machine when frames stop.
 *
 * The native HybridObject does detection and optical flow. It is created once
 * and passed to the frame stream hook, which calls it from a worklet.
 */
export function useDocumentTracking(
  enabled: boolean,
): DocumentTrackingController {
  const [native] = useState(() => createNativeDocumentTracker());
  const nativeError = native.error;

  const enabledRef = useRef(enabled);
  enabledRef.current = enabled;

  const machineRef = useRef<TrackingMachineState>(
    createTrackingMachineState(Date.now()),
  );
  const filterRef = useRef<CornerKalmanFilter | null>(null);
  const smoothedRef = useRef<Quad | null>(null);
  const boundsRef = useRef<CameraBounds | null>(null);
  const metricsRef = useRef<TrackingMetrics>({ ...EMPTY_METRICS });
  const lastNativeAtRef = useRef<number>(Date.now());
  const fpsRef = useRef({ startedAt: Date.now(), count: 0 });
  const lastUiPublishRef = useRef(0);
  const snapshotRef = useRef<TrackingSnapshot>(makeInitialSnapshot(nativeError));
  const [snapshot, setSnapshot] = useState<TrackingSnapshot>(
    snapshotRef.current,
  );

  const publish = useCallback(
    (now: number, force: boolean) => {
      const machine = machineRef.current;
      const previous = snapshotRef.current;
      const active = enabledRef.current;
      const window = fpsRef.current;
      const hasRecentNative =
        active && now - lastNativeAtRef.current <= OBSERVATION_TIMEOUT_MS;
      const trackingFps = hasRecentNative
        ? (window.count * 1000) / Math.max(1, now - window.startedAt)
        : 0;

      const visible =
        machine.state === 'tracking' || machine.state === 'reacquiring';
      const corners =
        visible && smoothedRef.current !== null
          ? cloneQuad(smoothedRef.current)
          : null;
      const cameraBounds =
        corners !== null && boundsRef.current !== null
          ? cloneBounds(boundsRef.current)
          : null;
      const metrics = visible && corners !== null ? metricsRef.current : EMPTY_METRICS;
      const graceRemainingMs =
        machine.state === 'reacquiring' && machine.graceStartedAt !== null
          ? Math.max(
              0,
              TRACKING_CONFIDENCE_CONFIG.gracePeriodMs -
                (now - machine.graceStartedAt),
            )
          : null;

      const next: TrackingSnapshot = {
        state: machine.state,
        corners,
        cameraBounds,
        confidence: visible ? machine.confidence : 0,
        method: metrics.method,
        rotationDeg: metrics.rotationDeg,
        aspectRatio: metrics.aspectRatio,
        perspectiveSkew: metrics.perspectiveSkew,
        redetected: metrics.redetected,
        processingMs: visible && corners !== null ? metrics.processingMs : null,
        trackingFps,
        updatedAt: now,
        graceRemainingMs,
        error: active ? nativeError : null,
      };

      const shouldPublish =
        force ||
        previous.state !== next.state ||
        now - lastUiPublishRef.current >= TRACKING_UI_INTERVAL_MS;
      snapshotRef.current = next;

      if (shouldPublish) {
        lastUiPublishRef.current = now;
        window.startedAt = now;
        window.count = 0;
        setSnapshot(next);
      }
    },
    [nativeError],
  );

  const resetTracking = useCallback(
    (now: number, active: boolean) => {
      machineRef.current = createTrackingMachineState(now);
      filterRef.current = null;
      smoothedRef.current = null;
      boundsRef.current = null;
      metricsRef.current = { ...EMPTY_METRICS };
      lastNativeAtRef.current = now;
      fpsRef.current = { startedAt: now, count: 0 };
      lastUiPublishRef.current = 0;
      const initial = makeInitialSnapshot(active ? nativeError : null);
      snapshotRef.current = initial;
      setSnapshot(initial);
    },
    [nativeError],
  );

  const handleObservation = useCallback(
    (observation: DocumentObservation) => {
      if (!enabledRef.current) {
        return;
      }

      const now = observation.timestampMs;
      lastNativeAtRef.current = now;
      fpsRef.current.count += 1;

      // A usable result needs corners and the camera bounds used to normalize
      // them. Without bounds the overlay cannot be mapped reliably.
      const hasMapping =
        observation.found &&
        observation.corners !== null &&
        observation.cameraBounds !== null;
      let processed: DocumentObservation = hasMapping
        ? observation
        : {
            ...observation,
            found: false,
            method: 'none',
            confidence: 0,
            corners: null,
            cameraBounds: null,
          };

      const machine = machineRef.current;
      if (
        hasMapping &&
        processed.corners !== null &&
        (machine.state === 'tracking' || machine.state === 'reacquiring')
      ) {
        // Re-detection can reorder the top-left corner. Line the new corners
        // up with the ones already on screen before smoothing.
        const reference = smoothedRef.current ?? machine.corners;
        if (reference !== null) {
          processed = {
            ...processed,
            corners: alignQuadToReference(processed.corners, reference),
          };
        }
      }

      const result = stepTrackingStateMachine(
        machine,
        processed,
        TRACKING_CONFIDENCE_CONFIG,
      );
      machineRef.current = result.next;

      if (
        result.next.state === 'tracking' &&
        result.acceptedCorners !== null &&
        observation.cameraBounds !== null
      ) {
        boundsRef.current = cloneBounds(observation.cameraBounds);
        metricsRef.current = {
          method: observation.method,
          rotationDeg: observation.rotationDeg,
          aspectRatio: observation.aspectRatio,
          perspectiveSkew: observation.perspectiveSkew,
          redetected: observation.redetected,
          processingMs: observation.processingMs,
        };

        const accepted = result.acceptedCorners;
        const filter = filterRef.current;
        const gapMs = filter
          ? now - filter.lastTimestampMs
          : Number.POSITIVE_INFINITY;
        const jump =
          smoothedRef.current !== null
            ? maxCornerShift(accepted, smoothedRef.current)
            : Number.POSITIVE_INFINITY;

        if (
          result.resetFilter ||
          filter === null ||
          gapMs > KALMAN_RESET_GAP_MS ||
          jump > MAX_KALMAN_JUMP
        ) {
          filterRef.current = createCornerKalman(accepted, now);
          smoothedRef.current = cloneQuad(accepted);
        } else {
          smoothedRef.current = smoothCorners(filter, accepted, now);
        }
      } else if (
        result.next.state === 'lost' ||
        result.next.state === 'searching'
      ) {
        filterRef.current = null;
        smoothedRef.current = null;
        boundsRef.current = null;
        metricsRef.current = { ...EMPTY_METRICS };
      }

      publish(now, result.stateChanged);
    },
    [publish],
  );

  // A pause, background switch or permission change clears the tracking
  // session so the next scan never starts with old corners.
  useEffect(() => {
    resetTracking(Date.now(), enabled);
  }, [enabled, resetTracking]);

  // Advance grace-period and lost-state expiry even when no frames arrive.
  useEffect(() => {
    if (!enabled) {
      return undefined;
    }

    const timer = setInterval(() => {
      const now = Date.now();
      const machine = machineRef.current;
      const nativeGap = now - lastNativeAtRef.current;
      const shouldAdvance =
        machine.state === 'reacquiring' ||
        machine.state === 'lost' ||
        (machine.state === 'tracking' &&
          nativeGap > OBSERVATION_TIMEOUT_MS);
      if (!shouldAdvance) {
        return;
      }

      const result = stepTrackingStateMachine(
        machine,
        emptyObservation(now),
        TRACKING_CONFIDENCE_CONFIG,
      );
      machineRef.current = result.next;

      if (
        result.next.state === 'lost' ||
        result.next.state === 'searching'
      ) {
        filterRef.current = null;
        smoothedRef.current = null;
        boundsRef.current = null;
        metricsRef.current = { ...EMPTY_METRICS };
      }

      publish(now, result.stateChanged);
    }, OBSERVATION_TICK_MS);

    return () => clearInterval(timer);
  }, [enabled, publish]);

  return {
    snapshot,
    tracker: native.tracker,
    handleObservation,
  };
}
