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
