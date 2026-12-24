import { sampleLumaPlane } from '../src/camera/frameAnalysis';

function filledBuffer(size: number, value: number): Uint8Array {
  const buffer = new Uint8Array(size);
  buffer.fill(value);
  return buffer;
}

describe('sampleLumaPlane', () => {
  it('returns a zero-contrast mean when every sampled pixel is equal', () => {
    // 4 x 4 luma pixels with 2 bytes of row padding filled with a different value.
    const width = 4;
    const height = 4;
    const bytesPerRow = 6;
    const pixels = filledBuffer(bytesPerRow * height, 255);

    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        pixels[y * bytesPerRow + x] = 100;
      }
    }

    const stats = sampleLumaPlane(pixels, width, height, bytesPerRow, 4);

    expect(stats).not.toBeNull();
    expect(stats?.mean).toBeCloseTo(100);
    expect(stats?.contrast).toBeCloseTo(0);
    expect(stats?.samples).toBe(16);
  });

  it('computes the mean and population standard deviation of a gradient', () => {
    const pixels = Uint8Array.from([0, 10, 20, 30]);

    const stats = sampleLumaPlane(pixels, 2, 2, 2, 2);

    expect(stats).not.toBeNull();
    expect(stats?.mean).toBeCloseTo(15);
    expect(stats?.contrast).toBeCloseTo(Math.sqrt(125));
    expect(stats?.samples).toBe(4);
  });

  it('samples a 32 x 32 grid from a 720 x 1280 plane', () => {
    const pixels = filledBuffer(720 * 1280, 128);

    const stats = sampleLumaPlane(pixels, 720, 1280, 720, 32);

    expect(stats).not.toBeNull();
    expect(stats?.samples).toBe(32 * 32);
    expect(stats?.mean).toBeCloseTo(128);
  });

  it('ignores rows that are not fully present in the buffer', () => {
    // Two valid rows of four bytes; the third row is cut short by the stride.
    const pixels = Uint8Array.from([
      10, 10, 10, 10, 99, 99, 10, 10, 10, 10, 99, 99, 10, 10,
    ]);

    const stats = sampleLumaPlane(pixels, 4, 3, 6, 4);

    expect(stats).not.toBeNull();
    expect(stats?.samples).toBe(8);
    expect(stats?.mean).toBeCloseTo(10);
  });

  it('returns null for invalid dimensions or an invalid row stride', () => {
    const pixels = filledBuffer(16, 50);

    expect(sampleLumaPlane(pixels, 0, 4, 4, 4)).toBeNull();
    expect(sampleLumaPlane(pixels, 4, 0, 4, 4)).toBeNull();
    expect(sampleLumaPlane(pixels, 4, 4, 3, 4)).toBeNull();
    expect(sampleLumaPlane(pixels, 4, 4, 4, 0)).toBeNull();
    expect(sampleLumaPlane(filledBuffer(3, 50), 4, 1, 4, 4)).toBeNull();
  });
});
