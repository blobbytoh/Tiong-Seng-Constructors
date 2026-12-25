import type {
  ConfirmRequest,
  DeliveryDetail,
  VerificationResult,
  VerifyRequest,
} from './types';

const REQUEST_TIMEOUT_MS = 20000;

export class ApiError extends Error {
  status: number;
  detail: unknown;

  constructor(message: string, status: number, detail: unknown = null) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.detail = detail;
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
      throw new ApiError('The server did not answer in time.', 0);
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
