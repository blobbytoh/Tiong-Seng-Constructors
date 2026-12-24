import type { CameraBounds, Point, Quad } from './types';

export function isValidQuad(quad: Quad | null): quad is Quad {
  if (quad == null || quad.length !== 4) {
    return false;
  }
  return quad.every(point => Number.isFinite(point.x) && Number.isFinite(point.y));
}

export function cloneQuad(quad: Quad): Quad {
  return [
    { x: quad[0].x, y: quad[0].y },
    { x: quad[1].x, y: quad[1].y },
    { x: quad[2].x, y: quad[2].y },
    { x: quad[3].x, y: quad[3].y },
  ];
}

export function cloneBounds(bounds: CameraBounds): CameraBounds {
  return {
    minX: bounds.minX,
    minY: bounds.minY,
    maxX: bounds.maxX,
    maxY: bounds.maxY,
  };
}

function squaredDistance(a: Point, b: Point): number {
  const dx = a.x - b.x;
  const dy = a.y - b.y;
  return dx * dx + dy * dy;
}

/**
 * Rotate a clockwise quad so its corner indices line up with a reference quad.
 *
 * OpenCV re-orders the top-left corner after re-detection. Without this step,
 * a re-detected page could feed the Kalman filter corners in a shifted order
 * and make the overlay jump.
 */
export function alignQuadToReference(quad: Quad, reference: Quad): Quad {
  let bestShift = 0;
  let bestCost = Number.POSITIVE_INFINITY;
  for (let shift = 0; shift < 4; shift += 1) {
    let cost = 0;
    for (let index = 0; index < 4; index += 1) {
      cost += squaredDistance(quad[(index + shift) % 4], reference[index]);
    }
    if (cost < bestCost) {
      bestCost = cost;
      bestShift = shift;
    }
  }
  return [
    { ...quad[bestShift % 4] },
    { ...quad[(bestShift + 1) % 4] },
    { ...quad[(bestShift + 2) % 4] },
    { ...quad[(bestShift + 3) % 4] },
  ];
}

/**
 * Largest corner move between two clockwise quads, after trying all cyclic
 * shifts. Used to decide whether a recovery is a smooth update or a re-lock.
 */
export function maxCornerShift(a: Quad, b: Quad): number {
  let smallestLargestMove = Number.POSITIVE_INFINITY;
  for (let shift = 0; shift < 4; shift += 1) {
    let largestMove = 0;
    for (let index = 0; index < 4; index += 1) {
      const move = Math.sqrt(
        squaredDistance(a[(index + shift) % 4], b[index]),
      );
      if (move > largestMove) {
        largestMove = move;
      }
    }
    if (largestMove < smallestLargestMove) {
      smallestLargestMove = largestMove;
    }
  }
  return smallestLargestMove;
}
