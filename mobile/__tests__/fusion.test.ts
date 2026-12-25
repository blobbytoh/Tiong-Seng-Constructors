import { fuseReadings, type PageReading } from '../src/ocr/fusion';
import type { LayoutSourceLine } from '../src/ocr/layout';
import { chooseShots, isSharpEnough, type CapturedShot } from '../src/ocr/shots';

function line(
  text: string,
  x: number,
  y: number,
  confidence: number | null = 0.9,
  width = text.length * 10,
): LayoutSourceLine {
  return {
    text,
    confidence,
    corners: [
      { x, y },
      { x: x + width, y },
      { x: x + width, y: y + 20 },
      { x, y: y + 20 },
    ],
  };
}

function page(lines: LayoutSourceLine[], width = 1000, height = 1400): PageReading {
  return { source: { blocks: lines.map(item => ({ lines: [item] })) }, width, height };
}

function texts(reading: ReturnType<typeof fuseReadings>): string[] {
  return reading.source.blocks.flatMap(block => block.lines.map(item => item.text));
}

describe('fuseReadings', () => {
  it('adds a line that only the second photo could read', () => {
    const primary = page([line('DO No: KBS-1', 50, 100)]);
    // Glare hid the PO line on the first photo.
    const secondary = page([line('DO No: KBS-1', 50, 100), line('PO Ref: PO-77', 50, 140)]);
    const fused = fuseReadings(primary, secondary);
    expect(texts(fused)).toEqual(['DO No: KBS-1', 'PO Ref: PO-77']);
    expect(fused.added).toBe(1);
  });

  it('keeps the higher-confidence reading of the same line', () => {
    const primary = page([line('PO Ref: P0-77', 50, 140, 0.6)]);
    const secondary = page([line('PO Ref: PO-77', 52, 141, 0.95)]);
    const fused = fuseReadings(primary, secondary);
    expect(texts(fused)).toEqual(['PO Ref: PO-77']);
    expect(fused.replaced).toBe(1);
  });

  it('matches lines across pages of slightly different size', () => {
    const primary = page([line('Supplier: Kranji', 100, 200)], 1000, 1400);
    // The same page warped 2% larger.
    const secondary = page([line('Supplier: Kranji', 102, 204, 0.9, 163)], 1020, 1428);
    const fused = fuseReadings(primary, secondary);
    expect(texts(fused)).toEqual(['Supplier: Kranji']);
    expect(fused.added).toBe(0);
  });

  it('does not duplicate a line that was split differently', () => {
    const primary = page([line('1 CEMENT OPC 50KG KB-CEM-50', 50, 300)]);
    const secondary = page([line('1 CEMENT OPC', 50, 300), line('50KG KB-CEM-50', 180, 300)]);
    const fused = fuseReadings(primary, secondary);
    expect(texts(fused)).toEqual(['1 CEMENT OPC 50KG KB-CEM-50']);
  });

  it('converts added lines to the primary page size', () => {
    const primary = page([], 1000, 1400);
    const secondary = page([line('Remarks: none', 200, 700)], 2000, 2800);
    const fused = fuseReadings(primary, secondary);
    expect(fused.source.blocks[0].lines[0].corners[0]).toEqual({ x: 100, y: 350 });
  });
});

function shot(sharpness: number, ok = true): CapturedShot {
  return {
    photoPath: `photo-${sharpness}.jpg`,
    rectification: {
      ok,
      error: ok ? '' : 'No document edge was found on the photo.',
      outputPath: `page-${sharpness}.jpg`,
      enhancedPath: `ocr-${sharpness}.jpg`,
      width: 1700,
      height: 2400,
      confidence: 0.8,
      sharpness,
    },
  };
}

describe('chooseShots', () => {
  it('picks the sharpest photo and keeps the next one for fusion', () => {
    const choice = chooseShots([shot(120), shot(300), shot(90)]);
    expect(choice.best?.photoPath).toBe('photo-300.jpg');
    expect(choice.second?.photoPath).toBe('photo-120.jpg');
    expect(choice.tooBlurry).toBe(false);
  });

  it('flags a burst where every photo is blurry', () => {
    const choice = chooseShots([shot(20), shot(35)]);
    expect(choice.best?.photoPath).toBe('photo-35.jpg');
    expect(choice.second).toBeNull();
    expect(choice.tooBlurry).toBe(true);
  });

  it('ignores photos where the page was not found', () => {
    const choice = chooseShots([shot(500, false), shot(150)]);
    expect(choice.best?.photoPath).toBe('photo-150.jpg');
    expect(choice.second).toBeNull();
  });

  it('returns no best photo when nothing could be straightened', () => {
    const choice = chooseShots([shot(500, false)]);
    expect(choice.best).toBeNull();
    expect(choice.tooBlurry).toBe(false);
  });

  it('stops the quick scan on the first readable photo', () => {
    expect(isSharpEnough(shot(400).rectification)).toBe(true);
    expect(isSharpEnough(shot(30).rectification)).toBe(false);
    expect(isSharpEnough(null)).toBe(false);
  });
});
