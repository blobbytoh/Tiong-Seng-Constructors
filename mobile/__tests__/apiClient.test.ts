import {
  ApiError,
  confirmDelivery,
  verifyDelivery,
} from '../src/api/client';
import { isValidServerUrl, normalizeServerUrl } from '../src/api/config';
import { parseDeliveryOrder } from '../src/ocr/parseDeliveryOrder';

const mockFetch = jest.fn();
const originalFetch = (globalThis as unknown as { fetch: unknown }).fetch;

function makeResponse(status: number, body: unknown): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    text: async () => JSON.stringify(body),
  } as Response;
}

function sampleExtracted() {
  return parseDeliveryOrder({
    text: 'DO No: TS-DO-1\nSupplier: ABC Pte Ltd\nCement 5 bags',
  });
}

class MockFormData {
  entries: Array<[string, unknown]> = [];

  append(name: string, value: unknown): void {
    this.entries.push([name, value]);
  }
}

beforeEach(() => {
  mockFetch.mockReset();
  (globalThis as unknown as { fetch: typeof mockFetch }).fetch = mockFetch;
});

afterAll(() => {
  (globalThis as unknown as { fetch: unknown }).fetch = originalFetch;
});

describe('server URL helpers', () => {
  it('normalises addresses and adds a missing scheme', () => {
    expect(normalizeServerUrl('  http://192.168.1.20:8000/ ')).toBe(
      'http://192.168.1.20:8000',
    );
    expect(normalizeServerUrl('192.168.1.20:8000')).toBe(
      'http://192.168.1.20:8000',
    );
    expect(normalizeServerUrl('')).toBe('');
  });

  it('validates host, scheme and port', () => {
    expect(isValidServerUrl('http://192.168.1.20:8000')).toBe(true);
    expect(isValidServerUrl('https://scanner.example.com')).toBe(true);
    expect(isValidServerUrl('192.168.1.20:8000')).toBe(true);
    expect(isValidServerUrl('http://192.168.1.20:99999')).toBe(false);
    expect(isValidServerUrl('http://')).toBe(false);
    expect(isValidServerUrl('')).toBe(false);
  });
});

describe('verifyDelivery', () => {
  it('posts the extracted document and returns the result', async () => {
    const result = {
      scanId: 'scan-1',
      matchStatus: 'matched',
      requiresReview: false,
    };
    mockFetch.mockResolvedValue(makeResponse(200, result));
    const extracted = sampleExtracted();

    const response = await verifyDelivery('http://server:8000', {
      scanId: 'scan-1',
      extracted,
    });

    expect(response).toEqual(result);
    expect(mockFetch).toHaveBeenCalledTimes(1);
    const [url, init] = mockFetch.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('http://server:8000/api/deliveries/verify');
    expect(init.method).toBe('POST');
    expect(init.headers).toMatchObject({
      Accept: 'application/json',
      'Content-Type': 'application/json',
    });
    expect(JSON.parse(init.body as string)).toEqual({
      scanId: 'scan-1',
      extracted,
    });
  });

  it('keeps the structured detail of a 409 response', async () => {
    const verification = {
      scanId: 'scan-1',
      matchStatus: 'matched',
      requiresReview: true,
    };
    mockFetch.mockResolvedValue(
      makeResponse(409, {
        detail: {
          message: 'Review the flagged items first.',
          verification,
        },
      }),
    );

    const failure = verifyDelivery('http://server:8000', {
      scanId: 'scan-1',
      extracted: sampleExtracted(),
    }).catch(error => error);

    const error = await failure;
    expect(error).toBeInstanceOf(ApiError);
    expect(error.status).toBe(409);
    expect(error.message).toBe('Review the flagged items first.');
    expect(error.detail).toEqual({
      message: 'Review the flagged items first.',
      verification,
    });
  });

  it('reports a clear message when the server cannot be reached', async () => {
    mockFetch.mockRejectedValue(new TypeError('Network request failed'));

    await expect(
      verifyDelivery('http://server:8000', {
        scanId: 'scan-1',
        extracted: sampleExtracted(),
      }),
    ).rejects.toMatchObject({
      name: 'ApiError',
      status: 0,
      message:
        'Cannot reach the server. Check the server address and the Wi-Fi connection.',
    });
  });

  it('reports a server error string from a plain detail field', async () => {
    mockFetch.mockResolvedValue(
      makeResponse(404, { detail: 'Delivery record not found.' }),
    );

    await expect(
      verifyDelivery('http://server:8000', {
        scanId: 'scan-1',
        extracted: sampleExtracted(),
      }),
    ).rejects.toMatchObject({
      status: 404,
      message: 'Delivery record not found.',
    });
  });
});

describe('confirmDelivery', () => {
  it('sends the payload and the original photo as form data', async () => {
    const OriginalFormData = (globalThis as unknown as { FormData: unknown })
      .FormData;
    class CaptureFormData extends MockFormData {
      static latest: CaptureFormData | null = null;

      constructor() {
        super();
        CaptureFormData.latest = this;
      }
    }
    (globalThis as unknown as { FormData: unknown }).FormData =
      CaptureFormData;

    try {
      mockFetch.mockResolvedValue(
        makeResponse(201, { id: 7, status: 'confirmed' }),
      );
      const extracted = sampleExtracted();
      const record = await confirmDelivery(
        'http://server:8000',
        {
          scanId: 'scan-1',
          capturedAt: '2026-12-24T10:00:00.000Z',
          extracted,
          correctedExtracted: extracted,
          rawText: 'DO No: TS-DO-1',
          acknowledgeDiscrepancies: false,
        },
        '/docs/delivery-scans/scan-1/original.jpg',
      );

      expect(record).toEqual({ id: 7, status: 'confirmed' });
      const [url, init] = mockFetch.mock.calls[0] as [string, RequestInit];
      expect(url).toBe('http://server:8000/api/deliveries/confirm');
      expect(init.method).toBe('POST');
      expect(init.headers).toEqual({ Accept: 'application/json' });
      expect(init.body).toBe(CaptureFormData.latest);
      const entries = CaptureFormData.latest?.entries ?? [];
      const payloadEntry = entries.find(([name]) => name === 'payload');
      expect(payloadEntry).toBeDefined();
      expect(JSON.parse(payloadEntry?.[1] as string)).toMatchObject({
        scanId: 'scan-1',
        acknowledgeDiscrepancies: false,
      });
      const documentEntry = entries.find(([name]) => name === 'document');
      expect(documentEntry?.[1]).toEqual({
        uri: 'file:///docs/delivery-scans/scan-1/original.jpg',
        type: 'image/jpeg',
        name: 'original.jpg',
      });
    } finally {
      (globalThis as unknown as { FormData: unknown }).FormData =
        OriginalFormData;
    }
  });

  it('sends only the payload when no photo path is available', async () => {
    const OriginalFormData = (globalThis as unknown as { FormData: unknown })
      .FormData;
    class CaptureFormData extends MockFormData {
      static latest: CaptureFormData | null = null;

      constructor() {
        super();
        CaptureFormData.latest = this;
      }
    }
    (globalThis as unknown as { FormData: unknown }).FormData =
      CaptureFormData;

    try {
      mockFetch.mockResolvedValue(
        makeResponse(201, { id: 8, status: 'flagged' }),
      );
      const extracted = sampleExtracted();
      await confirmDelivery(
        'http://server:8000',
        {
          scanId: 'scan-2',
          capturedAt: null,
          extracted,
          correctedExtracted: extracted,
          rawText: null,
          acknowledgeDiscrepancies: true,
        },
        null,
      );
      const entries = CaptureFormData.latest?.entries ?? [];
      expect(entries.map(([name]) => name)).toEqual(['payload']);
    } finally {
      (globalThis as unknown as { FormData: unknown }).FormData =
        OriginalFormData;
    }
  });
});
