import type { Frame } from 'react-native-vision-camera';
import type { DocumentFrameResult } from '@tiongseng/document-tracker';
import {
  buildDocumentObservation,
  readLumaPlane,
} from '../src/document/frameObservation';

interface FakeFrame {
  width: number;
  height: number;
  bytesPerRow: number;
  isPlanar: boolean;
  failConversion?: boolean;
  convertFramePointToCameraPoint: (point: { x: number; y: number }) => {
    x: number;
    y: number;
  };
  getPlanes: () => Array<{
    width: number;
    height: number;
    bytesPerRow: number;
    isValid: boolean;
    getPixelBuffer: () => ArrayBuffer;
  }>;
}

function makeFrame(): FakeFrame {
  return {
    width: 100,
    height: 200,
    bytesPerRow: 128,
    isPlanar: true,
    convertFramePointToCameraPoint: ({ x, y }) => {
      if (x === 50 && y === 200) {
        return { x: x * 2 + 10, y: y * 3 - 5 };
      }
      return { x: x * 2 + 10, y: y * 3 - 5 };
    },
    getPlanes: () => [
      {
        width: 100,
        height: 200,
        bytesPerRow: 128,
        isValid: true,
        getPixelBuffer: () => new ArrayBuffer(100 * 200),
      },
    ],
  };
}

function makeNativeResult(
  overrides: Partial<DocumentFrameResult> = {},
): DocumentFrameResult {
  return {
    found: true,
    method: 'optical-flow',
    corners: [25, 50, 75, 50, 75, 150, 25, 150],
    frameWidth: 100,
    frameHeight: 200,
    confidence: 0.78,
    rotationDeg: 1.5,
    aspectRatio: 1.35,
    perspectiveSkew: 0.07,
    processingMs: 6.5,
    redetected: false,
    ...overrides,
  };
}

test('luma plane view exposes the Y plane buffer and stride', () => {
  const frame = makeFrame();
  const plane = readLumaPlane(frame as unknown as Frame);
  expect(plane).not.toBeNull();
  expect(plane?.width).toBe(100);
  expect(plane?.height).toBe(200);
  expect(plane?.bytesPerRow).toBe(128);
  expect(plane?.buffer.byteLength).toBe(100 * 200);
});

test('luma plane view rejects non-planar frames', () => {
  const frame = { ...makeFrame(), isPlanar: false };
  expect(readLumaPlane(frame as unknown as Frame)).toBeNull();
});

test('native corners are converted to normalized camera corners', () => {
  const observation = buildDocumentObservation(
    makeFrame() as unknown as Frame,
    makeNativeResult(),
    5000,
  );

  // Frame corners map to x: 10..210, y: -5..595.
  expect(observation.found).toBe(true);
  expect(observation.method).toBe('optical-flow');
  expect(observation.confidence).toBeCloseTo(0.78);
  expect(observation.cameraBounds).toEqual({
    minX: 10,
    minY: -5,
    maxX: 210,
    maxY: 595,
  });
  // (25,50) -> frame (25,50) -> camera (60,145) -> normalized (0.25, 0.25).
  expect(observation.corners?.[0].x).toBeCloseTo(0.25);
  expect(observation.corners?.[0].y).toBeCloseTo(0.25);
  expect(observation.corners?.[1].x).toBeCloseTo(0.75);
  expect(observation.corners?.[1].y).toBeCloseTo(0.25);
  expect(observation.corners?.[2].x).toBeCloseTo(0.75);
  expect(observation.corners?.[2].y).toBeCloseTo(0.75);
  expect(observation.corners?.[3].x).toBeCloseTo(0.25);
  expect(observation.corners?.[3].y).toBeCloseTo(0.75);
  expect(observation.rotationDeg).toBe(1.5);
  expect(observation.aspectRatio).toBe(1.35);
  expect(observation.perspectiveSkew).toBe(0.07);
  expect(observation.processingMs).toBe(6.5);
  expect(observation.timestampMs).toBe(5000);
});

test('a failed result returns an empty observation without corners', () => {
  const observation = buildDocumentObservation(
    makeFrame() as unknown as Frame,
    makeNativeResult({ found: false, corners: [], confidence: 0 }),
    6000,
  );
  expect(observation.found).toBe(false);
  expect(observation.method).toBe('none');
  expect(observation.corners).toBeNull();
  expect(observation.cameraBounds).toBeNull();
  expect(observation.confidence).toBe(0);
  expect(observation.timestampMs).toBe(6000);
});

test('a broken corner array is rejected', () => {
  const observation = buildDocumentObservation(
    makeFrame() as unknown as Frame,
    makeNativeResult({ corners: [1, 2, 3] }),
    7000,
  );
  expect(observation.found).toBe(false);
  expect(observation.corners).toBeNull();
});

test('a camera conversion error hides the observation', () => {
  const frame = makeFrame();
  frame.convertFramePointToCameraPoint = () => {
    throw new Error('Frame is no longer valid');
  };
  const observation = buildDocumentObservation(
    frame as unknown as Frame,
    makeNativeResult(),
    8000,
  );
  expect(observation.found).toBe(false);
  expect(observation.corners).toBeNull();
});
