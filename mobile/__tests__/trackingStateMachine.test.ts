import {
  TRACKING_CONFIDENCE_CONFIG,
  type TrackingConfidenceConfig,
} from '../src/document/config';
import {
  createTrackingMachineState,
  stepTrackingStateMachine,
} from '../src/document/trackingStateMachine';
import type { DocumentObservation, Quad } from '../src/document/types';

function makeQuad(offset = 0): Quad {
  return [
    { x: 0.2 + offset, y: 0.2 },
    { x: 0.8 + offset, y: 0.2 },
    { x: 0.8 + offset, y: 0.8 },
    { x: 0.2 + offset, y: 0.8 },
  ];
}

function observation(
  timestampMs: number,
  confidence: number | null,
  offset = 0,
): DocumentObservation {
  const found = confidence !== null;
  return {
    found,
    method: found ? 'detection' : 'none',
    confidence: confidence ?? 0,
    corners: found ? makeQuad(offset) : null,
    cameraBounds: found
      ? { minX: 0, minY: 0, maxX: 1000, maxY: 1000 }
      : null,
    rotationDeg: 0,
    aspectRatio: 1.5,
    perspectiveSkew: 0.05,
    processingMs: 4,
    redetected: false,
    timestampMs,
  };
}

const config: TrackingConfidenceConfig = TRACKING_CONFIDENCE_CONFIG;

function lockAt(start: number) {
  const first = stepTrackingStateMachine(
    createTrackingMachineState(start),
    observation(start, 0.8),
    config,
  );
  expect(first.next.state).toBe('tracking');
  return first.next;
}

test('SEARCHING ignores weak detections and has no corners', () => {
  const result = stepTrackingStateMachine(
    createTrackingMachineState(0),
    observation(100, 0.5),
    config,
  );
  expect(result.next.state).toBe('searching');
  expect(result.next.corners).toBeNull();
  expect(result.acceptedCorners).toBeNull();
  expect(result.resetFilter).toBe(false);
  expect(result.stateChanged).toBe(false);
});

test('SEARCHING locks at the confidence threshold and resets the filter', () => {
  const result = stepTrackingStateMachine(
    createTrackingMachineState(0),
    observation(100, 0.55, 0.01),
    config,
  );
  expect(result.next.state).toBe('tracking');
  expect(result.stateChanged).toBe(true);
  expect(result.resetFilter).toBe(true);
  expect(result.acceptedCorners).toEqual(makeQuad(0.01));
  expect(result.next.corners).toEqual(makeQuad(0.01));
});

test('TRACKING accepts smooth updates and keeps corners', () => {
  const locked = lockAt(100);
  const result = stepTrackingStateMachine(
    locked,
    observation(170, 0.7, 0.02),
    config,
  );
  expect(result.next.state).toBe('tracking');
  expect(result.acceptedCorners).toEqual(makeQuad(0.02));
  expect(result.resetFilter).toBe(false);
  expect(result.stateChanged).toBe(false);
});

test('TRACKING enters REACQUIRING on low confidence and holds the overlay', () => {
  const locked = lockAt(100);
  const result = stepTrackingStateMachine(
    locked,
    observation(170, 0.3, 0.05),
    config,
  );
  expect(result.next.state).toBe('reacquiring');
  expect(result.stateChanged).toBe(true);
  expect(result.acceptedCorners).toBeNull();
  expect(result.next.corners).toEqual(makeQuad());
  expect(result.next.graceStartedAt).toBe(170);
  expect(result.next.confidence).toBe(0.3);
});

test('REACQUIRING keeps the grace-period corners and clears on expiry', () => {
  let state = lockAt(100);
  let result = stepTrackingStateMachine(
    state,
    observation(170, 0.3),
    config,
  );
  state = result.next;

  // Missing frames inside the 700 ms grace period keep the overlay alive.
  result = stepTrackingStateMachine(state, observation(500, null), config);
  expect(result.next.state).toBe('reacquiring');
  expect(result.next.corners).toEqual(makeQuad());
  expect(result.acceptedCorners).toBeNull();
  expect(result.stateChanged).toBe(false);

  // Grace started at 170; 170 + 700 = 870 expires the overlay.
  result = stepTrackingStateMachine(
    result.next,
    observation(870, null),
    config,
  );
  expect(result.next.state).toBe('lost');
  expect(result.stateChanged).toBe(true);
  expect(result.next.corners).toBeNull();
  expect(result.next.lostAt).toBe(870);
});

test('REACQUIRING returns to TRACKING at the recovery threshold', () => {
  let state = lockAt(100);
  state = stepTrackingStateMachine(state, observation(170, 0.3), config).next;
  const recovered = stepTrackingStateMachine(
    state,
    observation(400, 0.45, 0.03),
    config,
  );
  expect(recovered.next.state).toBe('tracking');
  expect(recovered.stateChanged).toBe(true);
  expect(recovered.acceptedCorners).toEqual(makeQuad(0.03));
  expect(recovered.next.graceStartedAt).toBeNull();
  expect(recovered.resetFilter).toBe(false);
});

test('LOST holds for lostHoldMs, then returns to SEARCHING', () => {
  let state = lockAt(100);
  state = stepTrackingStateMachine(state, observation(170, 0.3), config).next;
  state = stepTrackingStateMachine(state, observation(870, null), config).next;
  expect(state.state).toBe('lost');

  const stillLost = stepTrackingStateMachine(
    state,
    observation(1300, null),
    config,
  );
  expect(stillLost.next.state).toBe('lost');
  expect(stillLost.next.lostAt).toBe(870);

  const searching = stepTrackingStateMachine(
    stillLost.next,
    observation(1470, null),
    config,
  );
  expect(searching.next.state).toBe('searching');
  expect(searching.stateChanged).toBe(true);
  expect(searching.next.corners).toBeNull();
});

test('LOST locks again only at the lock threshold', () => {
  let state = lockAt(100);
  state = stepTrackingStateMachine(state, observation(170, 0.3), config).next;
  state = stepTrackingStateMachine(state, observation(870, null), config).next;

  const weak = stepTrackingStateMachine(
    state,
    observation(1000, 0.5, 0.04),
    config,
  );
  expect(weak.next.state).toBe('lost');
  expect(weak.acceptedCorners).toBeNull();

  const lockedAgain = stepTrackingStateMachine(
    weak.next,
    observation(1100, 0.55, 0.04),
    config,
  );
  expect(lockedAgain.next.state).toBe('tracking');
  expect(lockedAgain.resetFilter).toBe(true);
  expect(lockedAgain.acceptedCorners).toEqual(makeQuad(0.04));
});
