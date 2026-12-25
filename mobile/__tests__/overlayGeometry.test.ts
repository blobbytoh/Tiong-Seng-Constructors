import {
  buildCornerBracketPaths,
  buildDimPath,
  buildQuadPath,
  buildScanBandPath,
  getGuideQuad,
  getGuideRect,
  getOverlayPalette,
  isValidDrawableQuad,
} from '../src/components/overlayGeometry';
import type { Quad } from '../src/document/types';

const quad: Quad = [
  { x: 100, y: 80 },
  { x: 320, y: 95 },
  { x: 310, y: 400 },
  { x: 90, y: 380 },
];

describe('overlay geometry', () => {
  it('validates drawable quads', () => {
    expect(isValidDrawableQuad(quad)).toBe(true);
    expect(isValidDrawableQuad(null)).toBe(false);
    expect(
      isValidDrawableQuad([
        { x: 0, y: 0 },
        { x: Number.NaN, y: 0 },
        { x: 1, y: 1 },
        { x: 0, y: 1 },
      ]),
    ).toBe(false);
  });

  it('builds closed quad and even-odd dim paths', () => {
    const outline = buildQuadPath(quad);
    expect(outline).toBe(
      'M 100.00 80.00 L 320.00 95.00 L 310.00 400.00 L 90.00 380.00 Z',
    );
    const dim = buildDimPath(quad, 360, 640);
    expect(dim).toContain('M 0 0 L 360.00 0 L 360.00 640.00 L 0 640.00 Z');
    expect(dim).toContain(outline);
  });

  it('builds one bracket per corner', () => {
    const brackets = buildCornerBracketPaths(quad);
    expect(brackets).toHaveLength(4);
    expect(brackets[0]).toMatch(/^M .+ L 100\.00 80\.00 L .+$/);
  });

  it('builds a scan band inside the quad', () => {
    const band = buildScanBandPath(quad);
    expect(band.split('L')).toHaveLength(4);
    expect(band.endsWith('Z')).toBe(true);
  });

  it('keeps the guide frame inside the preview', () => {
    const rect = getGuideRect(360, 640);
    expect(rect.x).toBeGreaterThan(0);
    expect(rect.y).toBeGreaterThan(0);
    expect(rect.x + rect.width).toBeLessThanOrEqual(360);
    expect(rect.y + rect.height).toBeLessThanOrEqual(640);
    expect(getGuideQuad(360, 640)).toHaveLength(4);
  });

  it('maps every state to a different visual style', () => {
    const searching = getOverlayPalette('searching', false);
    const tracking = getOverlayPalette('tracking', false);
    const reacquiring = getOverlayPalette('reacquiring', false);
    const lost = getOverlayPalette('lost', false);
    const reading = getOverlayPalette('tracking', true);

    expect(searching.dashed).toBe(true);
    expect(tracking.dashed).toBe(false);
    expect(reacquiring.dashed).toBe(true);
    expect(lost.accent).not.toBe(tracking.accent);
    expect(reading.accent).not.toBe(tracking.accent);
    expect(reading.fill).not.toBe(tracking.fill);
  });
});

describe('buildStatusLabelGeometry', () => {
  const { buildStatusLabelGeometry, STATUS_LABEL_MAX_TILT } =
    require('../src/components/overlayGeometry') as typeof import('../src/components/overlayGeometry');
  const page = (tilt = 0): [
    { x: number; y: number },
    { x: number; y: number },
    { x: number; y: number },
    { x: number; y: number },
  ] => [
    { x: 100, y: 300 - tilt },
    { x: 300, y: 300 + tilt },
    { x: 300, y: 600 },
    { x: 100, y: 600 },
  ];

  it('sits just above the page top edge, centred on it', () => {
    const g = buildStatusLabelGeometry(page(), 160, 44, 400, 800);
    expect(g.placement).toBe('above');
    expect(g.cx).toBeCloseTo(200);
    expect(g.cy).toBeCloseTo(300 - 12 - 22);
    expect(g.angle).toBeCloseTo(0);
  });

  it('turns with a tilted page but never more than the limit', () => {
    const small = buildStatusLabelGeometry(page(10), 160, 44, 400, 800);
    expect(small.angle).toBeGreaterThan(0);
    expect(small.angle).toBeLessThan(STATUS_LABEL_MAX_TILT);
    const steep = buildStatusLabelGeometry(page(150), 160, 44, 400, 800);
    expect(steep.angle).toBeCloseTo(STATUS_LABEL_MAX_TILT);
  });

  it('moves inside the page when there is no room above it', () => {
    const shifted = page();
    shifted[0].y = 10;
    shifted[1].y = 10;
    const g = buildStatusLabelGeometry(shifted, 160, 44, 400, 800);
    expect(g.placement).toBe('inside');
    expect(g.cy).toBeCloseTo(10 + 12 + 22);
  });

  it('keeps the label on screen near the side edges', () => {
    const shifted = page();
    shifted[0].x = -200;
    shifted[1].x = 20;
    const g = buildStatusLabelGeometry(shifted, 160, 44, 400, 800);
    expect(g.cx).toBeGreaterThanOrEqual(8 + 80);
  });
});
