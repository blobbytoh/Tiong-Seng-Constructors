import { ApiError, lookupDelivery } from '../api/client';
import type { DeliverySummary } from '../api/types';
import type { ExtractedDocument } from './types';

/**
 * What the quick scan found out about a DO:
 * - processed / needs_review / rejected: the server already has this DO.
 * - unprocessed: the server has no DO with this number.
 * - unclear: the phone could not read a DO number.
 * - offline: the server could not be asked.
 */
export type DoStatusKind =
  | 'processed'
  | 'needs_review'
  | 'rejected'
  | 'unprocessed'
  | 'unclear'
  | 'offline';

export interface DoStatus {
  kind: DoStatusKind;
  /** The DO number read on the page, or saved on the server when found. */
  doNumber: string | null;
  supplierName: string | null;
  /** The saved delivery, when the server already has this DO. */
  delivery: DeliverySummary | null;
  /** Why the server could not be asked (offline only). */
  message: string | null;
}

type LookupFn = typeof lookupDelivery;

/**
 * Real DO numbers have at least this many letters and digits. A shorter read
 * (for example a stray quantity) is too weak to look up: it could match the
 * wrong saved DO, so it counts as unclear.
 */
export const MIN_DO_NUMBER_CHARS = 4;

function usableDoNumber(value: string | null): string | null {
  const trimmed = value?.trim() ?? '';
  const alphanumeric = trimmed.replace(/[^A-Za-z0-9]/g, '');
  return alphanumeric.length >= MIN_DO_NUMBER_CHARS ? trimmed : null;
}

/** True when the worker may choose to process this DO now. */
export function canProcess(kind: DoStatusKind): boolean {
  return kind === 'unprocessed' || kind === 'unclear' || kind === 'offline';
}

/** Ask the server about the DO number the phone read. Never throws. */
export async function checkDoStatus(
  baseUrl: string,
  device: ExtractedDocument,
  lookup: LookupFn = lookupDelivery,
): Promise<DoStatus> {
  const doNumber = usableDoNumber(device.fields.doNumber.value);
  const supplierName = device.fields.supplierName.value?.trim() || null;
  const base = { doNumber, supplierName, delivery: null, message: null };
  if (doNumber === null) {
    return { ...base, kind: 'unclear' };
  }
  try {
    const result = await lookup(baseUrl, doNumber, supplierName);
    if (result.status === 'unprocessed' || result.delivery === null) {
      return { ...base, kind: 'unprocessed' };
    }
    return {
      ...base,
      kind: result.status,
      doNumber: result.delivery.doNumber ?? doNumber,
      delivery: result.delivery,
    };
  } catch (error) {
    const message =
      error instanceof ApiError || error instanceof Error
        ? error.message
        : String(error);
    return { ...base, kind: 'offline', message };
  }
}

/**
 * Plain ASCII only: Skia draws the AR label with one system font and has no
 * glyph fallback, so symbols such as a tick could show as empty boxes.
 */
export interface StatusLabel {
  /** Big text on the AR pill. */
  title: string;
  /** Smaller second line, usually the DO number. */
  subtitle: string | null;
  color: string;
}

export const STATUS_COLORS: Record<DoStatusKind | 'checking', string> = {
  processed: '#22c55e',
  needs_review: '#f59e0b',
  rejected: '#ef4444',
  unprocessed: '#f97316',
  unclear: '#64748b',
  offline: '#64748b',
  checking: '#38bdf8',
};

/** AR label text for a status; `null` status means the lookup is running. */
export function statusLabelFor(status: DoStatus | null): StatusLabel {
  if (status === null) {
    return { title: 'CHECKING...', subtitle: null, color: STATUS_COLORS.checking };
  }
  const subtitle = status.doNumber;
  switch (status.kind) {
    case 'processed':
      return { title: 'PROCESSED', subtitle, color: STATUS_COLORS.processed };
    case 'needs_review':
      return { title: 'NEEDS REVIEW', subtitle, color: STATUS_COLORS.needs_review };
    case 'rejected':
      return { title: 'REJECTED', subtitle, color: STATUS_COLORS.rejected };
    case 'unprocessed':
      return { title: 'UNPROCESSED', subtitle, color: STATUS_COLORS.unprocessed };
    case 'unclear':
      return { title: 'DO NUMBER UNCLEAR', subtitle: null, color: STATUS_COLORS.unclear };
    case 'offline':
      return { title: "CAN'T CHECK - OFFLINE", subtitle, color: STATUS_COLORS.offline };
  }
}

function shortDate(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return iso.slice(0, 10);
  }
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  return `${date.getDate()} ${months[date.getMonth()]}`;
}

/** One line for the info card under a DO the server already has. */
export function savedDeliveryLine(delivery: DeliverySummary): string {
  const parts = [`Recorded on ${shortDate(delivery.createdAt)}`];
  if (delivery.matchedPoNumber !== null) {
    parts.push(`PO ${delivery.matchedPoNumber}`);
  } else {
    parts.push('No PO matched');
  }
  if (delivery.status === 'flagged') {
    parts.push(
      delivery.reviewFlagCount === 1
        ? '1 flag for the office'
        : `${delivery.reviewFlagCount} flags for the office`,
    );
  }
  return parts.join(' · ');
}
