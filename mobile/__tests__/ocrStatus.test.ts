import { parseDeliveryOrder } from '../src/ocr/parseDeliveryOrder';
import {
  getOcrStatus,
  summarizeScan,
  summarizeScanDetail,
} from '../src/ocr/ocrStatus';
import type { StoredScan } from '../src/ocr/types';

function makeScan(text: string): StoredScan {
  const extracted = parseDeliveryOrder({ text });
  return {
    scanId: 'scan-1',
    capturedAt: '2026-12-24T10:00:00.000Z',
    imagePath: '/docs/delivery-scans/scan-1/original.jpg',
    rawOcrPath: '/docs/delivery-scans/scan-1/ocr-raw.json',
    extractedPath: '/docs/delivery-scans/scan-1/extracted.json',
    verificationPath: '/docs/delivery-scans/scan-1/verification.json',
    confirmationPath: '/docs/delivery-scans/scan-1/confirmation.json',
    extracted,
    rawText: text,
    blockCount: 1,
  };
}

const baseInput = {
  phase: 'idle' as const,
  error: null,
  scan: null,
  isStreamEnabled: true,
  isTrackingActive: true,
  trackingState: 'tracking' as const,
};

describe('getOcrStatus', () => {
  it('reports OCR failures', () => {
    const status = getOcrStatus({
      ...baseInput,
      phase: 'error',
      error: 'Text recognition failed: no ML Kit',
    });
    expect(status.tone).toBe('bad');
    expect(status.title).toBe('OCR failed');
    expect(status.detail).toContain('ML Kit');
  });

  it('reports pause and in-progress phases', () => {
    expect(
      getOcrStatus({ ...baseInput, isStreamEnabled: false }).title,
    ).toBe('OCR paused');
    expect(
      getOcrStatus({ ...baseInput, phase: 'capturing' }).title,
    ).toBe('Capturing document');
    expect(
      getOcrStatus({ ...baseInput, phase: 'recognizing' }).title,
    ).toBe('Reading document');
  });

  it('prompts when the document is locked and idle', () => {
    const status = getOcrStatus(baseInput);
    expect(status.tone).toBe('wait');
    expect(status.title).toBe('Ready to read document');
  });

  it('waits when no document is locked', () => {
    const status = getOcrStatus({
      ...baseInput,
      isTrackingActive: false,
      trackingState: 'searching',
    });
    expect(status.title).toBe('OCR waiting for document');
  });

  it('summarizes a completed scan with counts and missing fields', () => {
    const scan = makeScan(
      [
        'DO No: TS-DO-1',
        'Supplier: ABC Pte Ltd',
        'Delivery Date: 24/12/2026',
        'Item Description  Qty  UOM',
        '1  Cement 20 bags',
      ].join('\n'),
    );
    const status = getOcrStatus({ ...baseInput, phase: 'done', scan });
    expect(status.title).toBe('Document read');
    expect(status.tone).toBe('good');
    expect(summarizeScan(scan)).toContain('DO TS-DO-1');
    expect(summarizeScan(scan)).toContain('1 item');
    expect(summarizeScan(scan)).toContain('missing');
    expect(summarizeScanDetail(scan)).toBe('ABC Pte Ltd · 2026-12-24');
  });
});
