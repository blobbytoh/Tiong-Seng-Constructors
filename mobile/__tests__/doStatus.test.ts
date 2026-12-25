import { ApiError } from '../src/api/client';
import type { DeliveryLookup, DeliverySummary } from '../src/api/types';
import {
  canProcess,
  checkDoStatus,
  savedDeliveryLine,
  statusLabelFor,
  type DoStatus,
} from '../src/ocr/doStatus';
import { parseDeliveryOrder } from '../src/ocr/parseDeliveryOrder';

const device = parseDeliveryOrder({
  text: 'DELIVERY ORDER\nDO No: KBS-DO-2026-0417\nSupplier: Kim Bee Steel Pte Ltd',
});
const noNumber = parseDeliveryOrder({ text: 'DELIVERY ORDER\nCEMENT 20 BAGS' });

const saved: DeliverySummary = {
  id: 7,
  scanId: 'scan-old',
  doNumber: 'KBS-DO-2026-0417',
  supplierName: 'Kim Bee Steel Pte Ltd',
  deliveryDate: '2026-12-23',
  status: 'confirmed',
  matchStatus: 'matched',
  matchScore: 0.95,
  requiresReview: false,
  acknowledged: false,
  matchedPoId: 1,
  matchedPoNumber: 'PO-88812',
  discrepancyCount: 0,
  reviewFlagCount: 0,
  poUpdateApplied: true,
  documentAvailable: true,
  createdAt: '2026-12-23T08:00:00+00:00',
};

function lookupReturning(result: DeliveryLookup) {
  return jest.fn(async () => result);
}

describe('checkDoStatus', () => {
  it('sends the DO number and supplier read on the page', async () => {
    const lookup = lookupReturning({ status: 'unprocessed', doNumber: 'x', delivery: null });
    const status = await checkDoStatus('http://server', device, lookup);
    expect(lookup).toHaveBeenCalledWith(
      'http://server',
      'KBS-DO-2026-0417',
      expect.stringContaining('Kim Bee Steel'),
    );
    expect(status.kind).toBe('unprocessed');
    expect(canProcess(status.kind)).toBe(true);
  });

  it('reports a saved DO with its record', async () => {
    const lookup = lookupReturning({ status: 'processed', doNumber: saved.doNumber, delivery: saved });
    const status = await checkDoStatus('http://server', device, lookup);
    expect(status.kind).toBe('processed');
    expect(status.delivery?.id).toBe(7);
    expect(canProcess(status.kind)).toBe(false);
  });

  it('does not ask the server when no usable DO number was read', async () => {
    const lookup = jest.fn();
    const status = await checkDoStatus('http://server', noNumber, lookup);
    expect(lookup).not.toHaveBeenCalled();
    expect(status.kind).toBe('unclear');
    expect(canProcess(status.kind)).toBe(true);
    // Too short to be a DO number: a stray quantity would match the wrong DO.
    const shortRead = parseDeliveryOrder({ text: 'DO No: 20' });
    expect((await checkDoStatus('http://server', shortRead, lookup)).kind).toBe('unclear');
    expect(lookup).not.toHaveBeenCalled();
  });

  it('reports offline instead of throwing when the server is unreachable', async () => {
    const lookup = jest.fn(async () => {
      throw new ApiError('Cannot reach the server.', 0);
    });
    const status = await checkDoStatus('http://server', device, lookup);
    expect(status.kind).toBe('offline');
    expect(status.message).toContain('Cannot reach');
    expect(canProcess(status.kind)).toBe(true);
  });
});

describe('statusLabelFor', () => {
  const base: DoStatus = {
    kind: 'processed',
    doNumber: 'KBS-DO-2026-0417',
    supplierName: null,
    delivery: null,
    message: null,
  };

  it('labels each status with plain text the AR font can draw', () => {
    const kinds: DoStatus['kind'][] = [
      'processed',
      'needs_review',
      'rejected',
      'unprocessed',
      'unclear',
      'offline',
    ];
    const titles = kinds.map(kind => statusLabelFor({ ...base, kind }).title);
    expect(titles).toEqual([
      'PROCESSED',
      'NEEDS REVIEW',
      'REJECTED',
      'UNPROCESSED',
      'DO NUMBER UNCLEAR',
      "CAN'T CHECK - OFFLINE",
    ]);
    for (const title of [...titles, statusLabelFor(null).title]) {
      expect(title).toMatch(/^[\x20-\x7e]+$/);
    }
  });

  it('shows the DO number as the second line', () => {
    expect(statusLabelFor(base).subtitle).toBe('KBS-DO-2026-0417');
    expect(statusLabelFor({ ...base, kind: 'unclear' }).subtitle).toBeNull();
  });
});

describe('savedDeliveryLine', () => {
  it('summarises a saved record', () => {
    expect(savedDeliveryLine(saved)).toBe('Recorded on 23 Dec · PO PO-88812');
    expect(
      savedDeliveryLine({ ...saved, status: 'flagged', matchedPoNumber: null, reviewFlagCount: 2 }),
    ).toBe('Recorded on 23 Dec · No PO matched · 2 flags for the office');
  });
});
