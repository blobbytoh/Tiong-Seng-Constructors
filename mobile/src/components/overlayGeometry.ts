import type { Point, Quad, TrackingState } from '../document/types';

/**
 * Pure path helpers for the Skia AR overlay. Kept free of React Native and
 * Skia imports so the geometry can be unit tested on Node.
 */

function n(value: number): string {
  return Number.isFinite(value) ? value.toFixed(2) : '0';
}

function pointToSvg(point: Point): string {
  return `${n(point.x)} ${n(point.y)}`;
}

export function isValidDrawableQuad(quad: Quad | null): quad is Quad {
  if (quad === null || quad.length !== 4) {
    return false;
  }
  return quad.every(
    point => Number.isFinite(point.x) && Number.isFinite(point.y),
  );
}

export function buildQuadPath(quad: Quad): string {
  return (
    `M ${pointToSvg(quad[0])} L ${pointToSvg(quad[1])} ` +
    `L ${pointToSvg(quad[2])} L ${pointToSvg(quad[3])} Z`
  );
}

/** Full-screen rectangle with the document quad cut out (even-odd fill). */
export function buildDimPath(quad: Quad, width: number, height: number): string {
  const w = Math.max(1, width);
  const h = Math.max(1, height);
  return (
    `M 0 0 L ${n(w)} 0 L ${n(w)} ${n(h)} L 0 ${n(h)} Z ` + buildQuadPath(quad)
  );
}

/**
 * L-shaped brackets at each corner. Each bracket follows the direction of the
 * two document edges, so it turns with the page.
 */
export function buildCornerBracketPaths(
  quad: Quad,
  maxLength: number = 26,
): string[] {
  const brackets: string[] = [];
  for (let index = 0; index < 4; index += 1) {
    const previous = quad[(index + 3) % 4];
    const corner = quad[index];
    const next = quad[(index + 1) % 4];
    const prevDx = previous.x - corner.x;
    const prevDy = previous.y - corner.y;
    const nextDx = next.x - corner.x;
    const nextDy = next.y - corner.y;
    const prevLength = Math.hypot(prevDx, prevDy);
    const nextLength = Math.hypot(nextDx, nextDy);
    if (prevLength < 1e-6 || nextLength < 1e-6) {
      continue;
    }
    const length = Math.max(
      8,
      Math.min(maxLength, prevLength * 0.22, nextLength * 0.22),
    );
    const before: Point = {
      x: corner.x + (prevDx / prevLength) * length,
      y: corner.y + (prevDy / prevLength) * length,
    };
    const after: Point = {
      x: corner.x + (nextDx / nextLength) * length,
      y: corner.y + (nextDy / nextLength) * length,
    };
    brackets.push(
      `M ${pointToSvg(before)} L ${pointToSvg(corner)} L ${pointToSvg(after)}`,
    );
  }
  return brackets;
}

function bilinear(quad: Quad, u: number, v: number): Point {
  const [topLeft, topRight, bottomRight, bottomLeft] = quad;
  return {
    x:
      (1 - u) * (1 - v) * topLeft.x +
      u * (1 - v) * topRight.x +
      u * v * bottomRight.x +
      (1 - u) * v * bottomLeft.x,
    y:
      (1 - u) * (1 - v) * topLeft.y +
      u * (1 - v) * topRight.y +
      u * v * bottomRight.y +
      (1 - u) * v * bottomLeft.y,
  };
}

/** A soft band between two normalized heights of the quad, used for OCR. */
export function buildScanBandPath(
  quad: Quad,
  start: number = 0.40,
  end: number = 0.56,
): string {
  const topLeft = bilinear(quad, 0, start);
  const topRight = bilinear(quad, 1, start);
  const bottomRight = bilinear(quad, 1, end);
  const bottomLeft = bilinear(quad, 0, end);
  return buildQuadPath([topLeft, topRight, bottomRight, bottomLeft]);
}

export interface GuideRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** Centered guide frame shown while searching or after the document is lost. */
export function getGuideRect(width: number, height: number): GuideRect {
  const safeWidth = Math.max(1, width);
  const safeHeight = Math.max(1, height);
  return {
    x: safeWidth * 0.09,
    y: safeHeight * 0.2,
    width: safeWidth * 0.82,
    height: safeHeight * 0.55,
  };
}

export function getGuideQuad(width: number, height: number): Quad {
  const rect = getGuideRect(width, height);
  return [
    { x: rect.x, y: rect.y },
    { x: rect.x + rect.width, y: rect.y },
    { x: rect.x + rect.width, y: rect.y + rect.height },
    { x: rect.x, y: rect.y + rect.height },
  ];
}

export interface OverlayPalette {
  accent: string;
  glow: string;
  fill: string;
  dim: string;
  dashed: boolean;
  opacity: number;
}

/**
 * Visual state map:
 * - searching: dashed blue guide, no document boundary yet.
 * - tracking: solid green boundary with a soft highlight and brackets.
 * - reacquiring: dashed orange boundary, kept during the grace period.
 * - lost: muted red guide, boundary removed.
 * - OCR reading: cyan boundary and scan band over the locked document.
 */
export function getOverlayPalette(
  state: TrackingState,
  isOcrActive: boolean,
): OverlayPalette {
  if (isOcrActive) {
    return {
      accent: '#38bdf8',
      glow: 'rgba(56, 189, 248, 0.35)',
      fill: 'rgba(56, 189, 248, 0.10)',
      dim: 'rgba(3, 18, 15, 0.36)',
      dashed: false,
      opacity: 1,
    };
  }

  switch (state) {
    case 'tracking':
      return {
        accent: '#4ade80',
        glow: 'rgba(74, 222, 128, 0.32)',
        fill: 'rgba(74, 222, 128, 0.08)',
        dim: 'rgba(3, 18, 15, 0.38)',
        dashed: false,
        opacity: 1,
      };
    case 'reacquiring':
      return {
        accent: '#fb923c',
        glow: 'rgba(251, 146, 60, 0.28)',
        fill: 'rgba(251, 146, 60, 0.08)',
        dim: 'rgba(3, 18, 15, 0.30)',
        dashed: true,
        opacity: 0.9,
      };
    case 'lost':
      return {
        accent: '#f87171',
        glow: 'rgba(248, 113, 113, 0.16)',
        fill: 'rgba(0, 0, 0, 0)',
        dim: 'rgba(3, 18, 15, 0.18)',
        dashed: true,
        opacity: 0.55,
      };
    case 'searching':
      return {
        accent: '#93c5fd',
        glow: 'rgba(147, 197, 253, 0.16)',
        fill: 'rgba(0, 0, 0, 0)',
        dim: 'rgba(0, 0, 0, 0)',
        dashed: true,
        opacity: 0.6,
      };
  }
}

/** Where to draw the AR status pill, in preview view pixels. */
export interface StatusLabelGeometry {
  /** Centre of the pill. */
  cx: number;
  cy: number;
  /** Rotation in radians, following the page's top edge (limited tilt). */
  angle: number;
  width: number;
  height: number;
  /** above: outside the page over its top edge. inside: just under it. */
  placement: 'above' | 'inside';
}

/** The label turns with the page, but never more than this, so it stays readable. */
export const STATUS_LABEL_MAX_TILT = (25 * Math.PI) / 180;

/**
 * Place the status pill next to the page's top edge so it reads as attached
 * to the document. It sits just outside the edge; when there is no room above
 * the page (the page fills the screen top), it moves just inside the edge.
 * The centre is kept on screen.
 */
export function buildStatusLabelGeometry(
  quad: Quad,
  labelWidth: number,
  labelHeight: number,
  viewWidth: number,
  viewHeight: number,
  gap: number = 12,
  margin: number = 8,
): StatusLabelGeometry {
  const [topLeft, topRight] = quad;
  const midX = (topLeft.x + topRight.x) / 2;
  const midY = (topLeft.y + topRight.y) / 2;
  let dx = topRight.x - topLeft.x;
  let dy = topRight.y - topLeft.y;
  const length = Math.hypot(dx, dy);
  if (length < 1e-6) {
    dx = 1;
    dy = 0;
  } else {
    dx /= length;
    dy /= length;
  }
  const rawAngle = Math.atan2(dy, dx);
  const angle = Math.max(
    -STATUS_LABEL_MAX_TILT,
    Math.min(STATUS_LABEL_MAX_TILT, rawAngle),
  );
  // Outward normal of a clockwise quad's top edge (screen y points down).
  const normalX = dy;
  const normalY = -dx;
  const offset = gap + labelHeight / 2;

  let placement: StatusLabelGeometry['placement'] = 'above';
  let cx = midX + normalX * offset;
  let cy = midY + normalY * offset;
  if (cy - labelHeight / 2 < margin) {
    placement = 'inside';
    cx = midX - normalX * offset;
    cy = midY - normalY * offset;
  }

  const halfW = Math.min(labelWidth / 2, Math.max(0, viewWidth / 2 - margin));
  const halfH = labelHeight / 2;
  cx = Math.max(margin + halfW, Math.min(viewWidth - margin - halfW, cx));
  cy = Math.max(margin + halfH, Math.min(viewHeight - margin - halfH, cy));

  return { cx, cy, angle, width: labelWidth, height: labelHeight, placement };
}
