import { TRACKING_INTERVAL_MS } from '../src/document/config';
import {
  createCornerKalman,
  smoothCorners,
} from '../src/document/kalman';
import type { Quad } from '../src/document/types';

const baseQuad: Quad = [
  { x: 0.2, y: 0.2 },
  { x: 0.8, y: 0.2 },
  { x: 0.8, y: 0.8 },
  { x: 0.2, y: 0.8 },
];

function shifted(dx: number, dy: number): Quad {
  return baseQuad.map(point => ({
    x: point.x + dx,
    y: point.y + dy,
  })) as Quad;
}

function rms(values: number[]): number {
  const meanSquare =
    values.reduce((sum, value) => sum + value * value, 0) / values.length;
  return Math.sqrt(meanSquare);
}

test('the first measurement seeds the filter with zero velocity', () => {
  const filter = createCornerKalman(baseQuad, 1000);
  const smoothed = smoothCorners(filter, baseQuad, 1000 + TRACKING_INTERVAL_MS);
  smoothed.forEach((corner, index) => {
    expect(corner.x).toBeCloseTo(baseQuad[index].x, 10);
    expect(corner.y).toBeCloseTo(baseQuad[index].y, 10);
  });
  expect(filter.lastTimestampMs).toBe(1000 + TRACKING_INTERVAL_MS);
});

test('smoothing reduces jitter on a static document', () => {
  let timestamp = 0;
  const filter = createCornerKalman(baseQuad, timestamp);
  const rawNoise: number[] = [];
  const outputNoise: number[] = [];

  for (let step = 0; step < 60; step += 1) {
    timestamp += TRACKING_INTERVAL_MS;
    const sign = step % 2 === 0 ? 1 : -1;
    const noise = 0.012 * sign;
    const measurement = shifted(noise, -noise);
    const smoothed = smoothCorners(filter, measurement, timestamp);
    rawNoise.push(noise, -noise);
    outputNoise.push(smoothed[0].x - baseQuad[0].x, smoothed[0].y - baseQuad[0].y);
  }

  const rawRms = rms(rawNoise);
  const outputRms = rms(outputNoise);
  expect(rawRms).toBeGreaterThan(0.01);
  expect(outputRms).toBeLessThan(rawRms * 0.45);
});

test('smoothing follows a slowly moving document without a large lag', () => {
  let timestamp = 0;
  const filter = createCornerKalman(baseQuad, timestamp);
  let smoothed = baseQuad;
  let truthX = 0;

  for (let step = 1; step <= 40; step += 1) {
    timestamp += TRACKING_INTERVAL_MS;
    truthX = 0.004 * step;
    smoothed = smoothCorners(filter, shifted(truthX, 0), timestamp);
  }

  // Steady motion has settled, so the output should be within a few
  // millimetres of normalized frame space (well under 1% of the frame).
  expect(Math.abs(smoothed[0].x - (0.2 + truthX))).toBeLessThan(0.01);
  expect(Math.abs(smoothed[2].x - (0.8 + truthX))).toBeLessThan(0.01);
});

test('a long time gap is clamped and does not destabilise the filter', () => {
  const filter = createCornerKalman(baseQuad, 0);
  const measurement = shifted(0.05, 0);
  const smoothed = smoothCorners(filter, measurement, 60000);
  expect(Number.isFinite(smoothed[0].x)).toBe(true);
  expect(Number.isFinite(smoothed[0].y)).toBe(true);
  expect(Math.abs(smoothed[0].x - measurement[0].x)).toBeLessThan(0.05);
  expect(filter.lastTimestampMs).toBe(60000);
});
