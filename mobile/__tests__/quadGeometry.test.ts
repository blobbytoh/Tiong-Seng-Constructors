import { mapTrackingToView } from '../src/document/previewMapping';
import {
  alignQuadToReference,
  isValidQuad,
  maxCornerShift,
} from '../src/document/quadGeometry';
import type { Point, Quad, TrackingSnapshot } from '../src/document/types';

const reference: Quad = [
  { x: 0.2, y: 0.2 },
  { x: 0.8, y: 0.2 },
  { x: 0.8, y: 0.8 },
  { x: 0.2, y: 0.8 },
];

function rotateQuad(quad: Quad, shift: number): Quad {
  return [
    { ...quad[shift % 4] },
    { ...quad[(shift + 1) % 4] },
    { ...quad[(shift + 2) % 4] },
    { ...quad[(shift + 3) % 4] },
  ];
}

function makeSnapshot(): TrackingSnapshot {
  return {
    state: 'tracking',
    corners: reference,
    cameraBounds: { minX: -100, minY: 50, maxX: 300, maxY: 450 },
    confidence: 0.8,
    method: 'optical-flow',
    rotationDeg: 2,
    aspectRatio: 1.4,
    perspectiveSkew: 0.04,
    redetected: false,
    processingMs: 5,
    trackingFps: 13,
    updatedAt: 1000,
    graceRemainingMs: null,
    error: null,
  };
}

test('cyclic corner order is aligned to the reference quad', () => {
  for (let shift = 0; shift < 4; shift += 1) {
    const shifted = rotateQuad(reference, shift);
    const aligned = alignQuadToReference(shifted, reference);
    expect(aligned).toEqual(reference);
    expect(maxCornerShift(shifted, reference)).toBeCloseTo(0, 10);
  }
});

test('alignment picks the closest cyclic order for a moved quad', () => {
  const moved: Quad = [
    { x: 0.3, y: 0.25 },
    { x: 0.9, y: 0.25 },
    { x: 0.9, y: 0.85 },
    { x: 0.3, y: 0.85 },
  ];
  const rotated = rotateQuad(moved, 2);
  expect(alignQuadToReference(rotated, reference)).toEqual(moved);
  expect(maxCornerShift(rotated, reference)).toBeLessThan(1);
});

test('quad validation rejects null and non-finite corners', () => {
  expect(isValidQuad(null)).toBe(false);
  expect(isValidQuad(reference)).toBe(true);
  const broken = [
    { x: Number.NaN, y: 0.2 },
    reference[1],
    reference[2],
    reference[3],
  ] as Quad;
  expect(isValidQuad(broken)).toBe(false);
});

test('normalized camera corners map through the camera view converter', () => {
  const snapshot = makeSnapshot();
  const calls: Point[] = [];
  const camera = {
    convertCameraPointToViewPoint(point: Point): Point {
      calls.push(point);
      return { x: point.x + 10, y: point.y + 20 };
    },
  };

  const viewQuad = mapTrackingToView(snapshot, camera);
  // minX -100 + 0.2 * 400 = -20; minY 50 + 0.2 * 400 = 130.
  expect(calls[0]).toEqual({ x: -20, y: 130 });
  expect(calls[1]).toEqual({ x: 220, y: 130 });
  expect(calls[2]).toEqual({ x: 220, y: 370 });
  expect(calls[3]).toEqual({ x: -20, y: 370 });
  expect(viewQuad).toEqual([
    { x: -10, y: 150 },
    { x: 230, y: 150 },
    { x: 230, y: 390 },
    { x: -10, y: 390 },
  ]);
});

test('mapping hides the boundary when the preview is not ready', () => {
  const snapshot = makeSnapshot();
  expect(mapTrackingToView(snapshot, null)).toBeNull();
  expect(
    mapTrackingToView(
      { ...snapshot, corners: null, cameraBounds: null },
      { convertCameraPointToViewPoint: point => point },
    ),
  ).toBeNull();

  const throwingCamera = {
    convertCameraPointToViewPoint(): Point {
      throw new Error('Preview is not ready');
    },
  };
  expect(mapTrackingToView(snapshot, throwingCamera)).toBeNull();
});
