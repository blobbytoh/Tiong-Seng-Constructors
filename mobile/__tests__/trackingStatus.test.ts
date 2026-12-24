import { getTrackingStatus } from '../src/document/trackingStatus';
import type { TrackingSnapshot } from '../src/document/types';

function makeSnapshot(
  overrides: Partial<TrackingSnapshot> = {},
): TrackingSnapshot {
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
    updatedAt: 1000,
    graceRemainingMs: null,
    error: null,
    ...overrides,
  };
}

test('missing native module is reported clearly', () => {
  const status = getTrackingStatus(
    makeSnapshot({ error: 'Native OpenCV tracker is not available.' }),
    true,
  );
  expect(status.tone).toBe('bad');
  expect(status.title).toBe('Document tracker unavailable');
  expect(status.detail).toContain('Native OpenCV tracker');
});

test('inactive tracking waits for the camera', () => {
  const status = getTrackingStatus(makeSnapshot(), false);
  expect(status.tone).toBe('muted');
  expect(status.title).toBe('Waiting for camera');
});

test.each([
  ['searching', 'wait', 'Searching for document'],
  ['tracking', 'good', 'Document locked'],
  ['reacquiring', 'warn', 'Reacquiring document'],
  ['lost', 'bad', 'Document lost'],
] as const)('state %s maps to tone %s', (state, tone, title) => {
  const status = getTrackingStatus(
    makeSnapshot({ state, confidence: 0.87 }),
    true,
  );
  expect(status.tone).toBe(tone);
  expect(status.title).toBe(title);
});

test('locked status shows the current confidence', () => {
  const status = getTrackingStatus(
    makeSnapshot({ state: 'tracking', confidence: 0.87 }),
    true,
  );
  expect(status.detail).toContain('87%');
});
