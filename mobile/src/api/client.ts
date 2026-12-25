import type { ExtractedDocument } from '../ocr/types';
import type {
  ConfirmRequest,
  DeliveryDetail,
  DeliveryLookup,
  VerificationResult,
  VerifyRequest,
} from './types';

const REQUEST_TIMEOUT_MS = 20000;

export class ApiError extends Error {
  status: number;
  detail: unknown;
  /** True when the server was reached but did not answer within the limit. */
  timedOut: boolean;

  constructor(
    message: string,
    status: number,
    detail: unknown = null,
    timedOut: boolean = false,
  ) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.detail = detail;
    this.timedOut = timedOut;
  }
}

function detailMessage(body: unknown, fallback: string): string {
  if (typeof body === 'string' && body.trim().length > 0) {
    return body.trim().slice(0, 220);
  }
  if (body !== null && typeof body === 'object') {
    const detail = (body as { detail?: unknown }).detail;
    if (typeof detail === 'string' && detail.trim().length > 0) {
      return detail.trim().slice(0, 220);
    }
    if (detail !== null && typeof detail === 'object') {
      const message = (detail as { message?: unknown }).message;
      if (typeof message === 'string' && message.trim().length > 0) {
        return message.trim().slice(0, 220);
      }
      if (Array.isArray(detail)) {
        return 'The server rejected the request data. Check the fields and try again.';
      }
    }
  }
  return fallback;
}

async function requestJson<T>(
  url: string,
  init: RequestInit,
  timeoutMs: number = REQUEST_TIMEOUT_MS,
): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  let response: Response;
  try {
    response = await fetch(url, { ...init, signal: controller.signal });
  } catch (error) {
    const name = (error as { name?: string } | null)?.name;
    if (name === 'AbortError') {
      throw new ApiError('The server did not answer in time.', 0, null, true);
    }
    throw new ApiError(
      'Cannot reach the server. Check the server address and the Wi-Fi connection.',
      0,
    );
  } finally {
    clearTimeout(timer);
  }

  const text = await response.text().catch(() => '');
  let body: unknown = null;
  if (text.length > 0) {
    try {
      body = JSON.parse(text);
    } catch {
      body = text;
    }
  }

  if (!response.ok) {
    throw new ApiError(
      detailMessage(body, `The server returned an error (${response.status}).`),
      response.status,
      body !== null && typeof body === 'object'
        ? (body as { detail?: unknown }).detail ?? null
        : null,
    );
  }
  return body as T;
}

/** Short, so a slow network never keeps the worker waiting at the page. */
const LOOKUP_TIMEOUT_MS = 4000;

/**
 * Ask the server whether this DO was already processed. Read only and fast;
 * used for the scanner's AR status label. Throws ApiError (status 0 when the
 * server could not be reached).
 */
export function lookupDelivery(
  baseUrl: string,
  doNumber: string,
  supplierName: string | null = null,
): Promise<DeliveryLookup> {
  const params = [`doNumber=${encodeURIComponent(doNumber)}`];
  if (supplierName !== null && supplierName.trim().length > 0) {
    params.push(`supplier=${encodeURIComponent(supplierName.trim())}`);
  }
  return requestJson<DeliveryLookup>(
    `${baseUrl}/api/deliveries/lookup?${params.join('&')}`,
    { method: 'GET', headers: { Accept: 'application/json' } },
    LOOKUP_TIMEOUT_MS,
  );
}

/** Send the extracted delivery order to the backend for PO matching. */
export function verifyDelivery(
  baseUrl: string,
  request: VerifyRequest,
): Promise<VerificationResult> {
  return requestJson<VerificationResult>(`${baseUrl}/api/deliveries/verify`, {
    method: 'POST',
    headers: {
      Accept: 'application/json',
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(request),
  });
}

/**
 * Submit the confirmed delivery with the corrected data and the original
 * photo. The photo is optional: the text data is still sent if the file read
 * fails on the device.
 */
export function confirmDelivery(
  baseUrl: string,
  request: ConfirmRequest,
  imagePath: string | null,
): Promise<DeliveryDetail> {
  const form = new FormData();
  form.append('payload', JSON.stringify(request));
  if (imagePath !== null && imagePath.length > 0) {
    const uri = imagePath.startsWith('file://')
      ? imagePath
      : `file://${imagePath}`;
    form.append('document', {
      uri,
      type: 'image/jpeg',
      name: 'original.jpg',
    } as unknown as Blob);
  }
  return requestJson<DeliveryDetail>(
    `${baseUrl}/api/deliveries/confirm`,
    {
      method: 'POST',
      headers: { Accept: 'application/json' },
      body: form,
    },
    45000,
  );
}

/**
 * The server retries an overloaded AI model for up to 30 s
 * (OCR_LLM_TOTAL_TIMEOUT_S), so wait a little longer than that.
 */
const EXTRACT_TIMEOUT_MS = 45000;

/**
 * Ask the server's AI step to improve the phone's OCR result. Sends the
 * straightened page image, the phone's parsed result and the layout text.
 * Throws ApiError: status 503 means the AI step is not configured, 0 means
 * the server could not be reached.
 */
export function extractDocument(
  baseUrl: string,
  imagePath: string,
  extracted: ExtractedDocument,
  layoutText: string,
): Promise<ExtractedDocument> {
  const form = new FormData();
  const uri = imagePath.startsWith('file://') ? imagePath : `file://${imagePath}`;
  form.append('image', {
    uri,
    type: 'image/jpeg',
    name: 'page.jpg',
  } as unknown as Blob);
  form.append('extracted', JSON.stringify(extracted));
  form.append('layoutText', layoutText);
  return requestJson<ExtractedDocument>(
    `${baseUrl}/api/ocr/extract`,
    {
      method: 'POST',
      headers: { Accept: 'application/json' },
      body: form,
    },
    EXTRACT_TIMEOUT_MS,
  );
}
