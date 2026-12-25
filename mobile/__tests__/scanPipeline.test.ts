import type { TextRecognitionResult } from 'react-native-vision-camera-mlkit';
import {
  BLURRY_MESSAGE,
  completeScan,
  runQuickScan,
  runScanPipeline,
  ScanCancelled,
  type ScanPipelineDeps,
} from '../src/ocr/scanPipeline';
import type { ShotRectification } from '../src/ocr/shots';
import type { ExtractedDocument } from '../src/ocr/types';

function line(text: string, x: number, y: number, width = 400, height = 30) {
  return {
    text,
    corners: [
      { x, y },
      { x: x + width, y },
      { x: x + width, y: y + height },
      { x, y: y + height },
    ],
    confidence: 0.9,
    elements: [],
  };
}

function reading(lines: ReturnType<typeof line>[]): TextRecognitionResult {
  return {
    text: lines.map(item => item.text).join('\n'),
    blocks: lines.map(item => ({ text: item.text, lines: [item] })),
  } as unknown as TextRecognitionResult;
}

function rect(index: number, sharpness: number, ok = true): ShotRectification {
  return {
    ok,
    error: ok ? '' : 'No document found',
    outputPath: `/scan/shot-${index}-page.jpg`,
    enhancedPath: `/scan/shot-${index}-ocr.jpg`,
    width: 1700,
    height: 2400,
    confidence: 0.9,
    sharpness,
  };
}

function makeDeps(overrides: Partial<ScanPipelineDeps> & { sharpness?: number[] } = {}) {
  const sharpness = overrides.sharpness ?? [300];
  let photo = 0;
  const written: Record<string, unknown> = {};
  const recognized: string[] = [];
  const deps: ScanPipelineDeps = {
    takePhoto: jest.fn(async () => `/tmp/photo-${photo++}.jpg`),
    rectify: jest.fn(async (input: string) => {
      const index = Number(/photo-(\d+)/.exec(input)?.[1] ?? 0);
      return rect(index, sharpness[index] ?? 0);
    }),
    recognize: jest.fn(async (path: string) => {
      recognized.push(path);
      if (path.includes('shot-1')) {
        return reading([
          line('DO No: KBS-DO-2026-0417', 100, 100),
          line('PO No: PO-88812', 100, 200),
        ]);
      }
      return reading([line('DO No: KBS-DO-2026-0417', 100, 100)]);
    }),
    ensureScanDirectory: jest.fn(async () => '/scan'),
    prepareScanFiles: jest.fn(async () => ({
      directory: '/scan',
      imagePath: '/scan/original.jpg',
      rawOcrPath: '/scan/ocr-raw.json',
      extractedPath: '/scan/extracted.json',
      verificationPath: '/scan/verification.json',
      confirmationPath: '/scan/confirmation.json',
    })),
    writeJson: jest.fn(async (path: string, value: unknown) => {
      written[path] = value;
    }),
    improveWithAi: jest.fn(async (_image: string, device: ExtractedDocument) => ({
      extracted: device,
      outcome: { status: 'offline' as const, message: 'Server not reachable.' },
    })),
    createScanId: () => 'scan-1',
    now: () => '2026-12-25T00:00:00.000Z',
    wait: jest.fn(async () => undefined),
    ...overrides,
  };
  return { deps, written, recognized };
}

describe('runScanPipeline', () => {
  it('takes one photo when it is readable and reads its enhanced copy', async () => {
    const { deps, recognized } = makeDeps({ sharpness: [80] });
    const scan = await runScanPipeline(deps);
    expect(deps.takePhoto).toHaveBeenCalledTimes(1);
    expect(recognized).toEqual(['/scan/shot-0-ocr.jpg']);
    expect(scan.rectifiedImagePath).toBe('/scan/shot-0-page.jpg');
    expect(scan.extracted.fields.doNumber.value).toBe('KBS-DO-2026-0417');
    expect(scan.aiExtraction?.status).toBe('offline');
  });

  it('retakes once when the first photo is blurry and reads the sharp one', async () => {
    const { deps, written, recognized } = makeDeps({ sharpness: [30, 200] });
    const scan = await runScanPipeline(deps);
    expect(deps.takePhoto).toHaveBeenCalledTimes(2);
    expect(deps.prepareScanFiles).toHaveBeenCalledWith('/tmp/photo-1.jpg', 'scan-1');
    expect(recognized).toEqual(['/scan/shot-1-ocr.jpg']);
    const raw = written['/scan/ocr-raw.json'] as { schemaVersion: number; passes: unknown[] };
    expect(raw.schemaVersion).toBe(2);
    expect(raw.passes).toHaveLength(1);
    expect(scan.extracted.fields.poReference.value).toBe('PO-88812');
  });

  it('sends the colour page to the AI step and saves its result', async () => {
    const improved = { fields: {}, materials: [] } as unknown as ExtractedDocument;
    const { deps, written } = makeDeps({
      improveWithAi: jest.fn(async () => ({
        extracted: improved,
        outcome: { status: 'improved' as const, message: null },
      })),
    });
    const scan = await runScanPipeline(deps);
    expect(deps.improveWithAi).toHaveBeenCalledWith(
      '/scan/shot-0-page.jpg',
      expect.anything(),
      expect.stringContaining('KBS-DO-2026-0417'),
    );
    expect(written['/scan/extracted.json']).toBe(improved);
    expect(scan.extracted).toBe(improved);
  });

  it('rejects the scan when both photos are blurry', async () => {
    const { deps } = makeDeps({ sharpness: [10, 20, 300] });
    await expect(runScanPipeline(deps)).rejects.toThrow(BLURRY_MESSAGE);
    expect(deps.takePhoto).toHaveBeenCalledTimes(2);
  });

  it('reads the downscaled whole-photo copy when no page is found', async () => {
    const { deps, recognized } = makeDeps({
      rectify: jest.fn(async () => rect(0, 0, false)),
    });
    const scan = await runScanPipeline(deps);
    // The native step writes a copy under ML Kit's 4 MP limit even on failure.
    expect(recognized).toEqual(['/scan/shot-0-ocr.jpg']);
    expect(deps.improveWithAi).toHaveBeenCalledWith(
      '/scan/shot-0-page.jpg',
      expect.anything(),
      expect.any(String),
    );
    expect(scan.rectifiedImagePath).toBeNull();
  });

  it('falls back to the original photo when the native step wrote nothing', async () => {
    const { deps, recognized } = makeDeps({
      rectify: jest.fn(async () => ({ ...rect(0, 0, false), outputPath: '', enhancedPath: '' })),
    });
    await runScanPipeline(deps);
    expect(recognized).toEqual(['/scan/original.jpg']);
  });

  it('takes one photo when native straightening is not in this build', async () => {
    const { deps, recognized } = makeDeps({ rectify: null });
    await runScanPipeline(deps);
    expect(deps.takePhoto).toHaveBeenCalledTimes(1);
    expect(recognized).toEqual(['/scan/original.jpg']);
  });

  it('stops quietly when the run is cancelled', async () => {
    const { deps } = makeDeps({ isCurrent: () => false });
    await expect(runScanPipeline(deps)).rejects.toBeInstanceOf(ScanCancelled);
    expect(deps.writeJson).not.toHaveBeenCalled();
  });
});

describe('runQuickScan and completeScan', () => {
  it('reads the DO number from one photo without calling the AI step', async () => {
    const { deps } = makeDeps({ sharpness: [300] });
    const quick = await runQuickScan(deps);
    expect(deps.takePhoto).toHaveBeenCalledTimes(1);
    expect(deps.improveWithAi).not.toHaveBeenCalled();
    expect(deps.writeJson).not.toHaveBeenCalled();
    expect(quick.device.fields.doNumber.value).toBe('KBS-DO-2026-0417');
    expect(quick.aiImagePath).toBe('/scan/shot-0-page.jpg');
    expect(quick.layoutText).toContain('KBS-DO-2026-0417');
  });

  it('finishes a quick scan later without taking another photo', async () => {
    const { deps, written } = makeDeps({ sharpness: [300] });
    const quick = await runQuickScan(deps);
    const scan = await completeScan(quick, deps);
    expect(deps.takePhoto).toHaveBeenCalledTimes(1);
    expect(deps.improveWithAi).toHaveBeenCalledTimes(1);
    expect(scan.scanId).toBe(quick.scanId);
    expect(scan.rectifiedImagePath).toBe('/scan/shot-0-page.jpg');
    expect(written['/scan/extracted.json']).toBe(quick.device);
  });

  it('stops quietly when the completion is cancelled', async () => {
    const { deps } = makeDeps({ sharpness: [300] });
    const quick = await runQuickScan(deps);
    await expect(
      completeScan(quick, { ...deps, isCurrent: () => false }),
    ).rejects.toBeInstanceOf(ScanCancelled);
    expect(deps.writeJson).not.toHaveBeenCalled();
  });
});
