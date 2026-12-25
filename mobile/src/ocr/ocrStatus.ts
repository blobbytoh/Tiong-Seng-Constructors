import type { ScannerStatus } from '../camera/scannerStatus';
import type { TrackingState } from '../document/types';
import type { OcrPhase, StoredScan } from './types';

export interface OcrStatusInput {
  phase: OcrPhase;
  error: string | null;
  scan: StoredScan | null;
  isStreamEnabled: boolean;
  isTrackingActive: boolean;
  trackingState: TrackingState;
}

export function summarizeScan(scan: StoredScan): string {
  const { extracted } = scan;
  const parts: string[] = [];
  parts.push(
    extracted.fields.doNumber.value !== null
      ? `DO ${extracted.fields.doNumber.value}`
      : 'DO not found',
  );
  parts.push(
    extracted.materials.length === 1
      ? '1 item'
      : `${extracted.materials.length} items`,
  );
  if (extracted.missingFields.length > 0) {
    parts.push(`${extracted.missingFields.length} missing`);
  }
  if (extracted.uncertainFields.length > 0) {
    parts.push(`${extracted.uncertainFields.length} to review`);
  }
  return parts.join(' · ');
}

export function summarizeScanDetail(scan: StoredScan): string {
  const { extracted } = scan;
  const supplier = extracted.fields.supplierName.value ?? 'Supplier not found';
  const date = extracted.fields.deliveryDate.value ?? 'Date not found';
  return `${supplier} · ${date}`;
}

export function getOcrStatus({
  phase,
  error,
  scan,
  isStreamEnabled,
  isTrackingActive,
  trackingState,
}: OcrStatusInput): ScannerStatus {
  if (phase === 'error') {
    return {
      tone: 'bad',
      title: 'OCR failed',
      detail:
        error ?? 'The document was not read. Keep the page steady and try again.',
    };
  }

  if (!isStreamEnabled) {
    return {
      tone: 'muted',
      title: 'OCR paused',
      detail: 'OCR starts when the camera stream is active.',
    };
  }

  switch (phase) {
    case 'capturing':
      return {
        tone: 'wait',
        title: 'Capturing document',
        detail: 'Taking a clear still image for OCR.',
      };
    case 'recognizing':
      return {
        tone: 'wait',
        title: 'Reading document',
        detail: 'Reading the DO number. Almost done, keep the page in view.',
      };
    case 'checking':
      return {
        tone: 'wait',
        title: 'Checking DO',
        detail: 'Asking the server whether this DO was already processed.',
      };
    case 'status':
      return {
        tone: 'good',
        title: 'DO checked',
        detail: 'The label on the page shows its status.',
      };
    case 'processing':
      return {
        tone: 'wait',
        title: 'Processing DO',
        detail: 'Reading all details. You can lower the phone.',
      };
    case 'done':
      if (scan !== null) {
        return {
          tone: 'good',
          title: 'Document read',
          detail: summarizeScanDetail(scan),
        };
      }
      return {
        tone: 'good',
        title: 'Document read',
        detail: 'OCR finished.',
      };
    case 'idle':
      break;
  }

  if (isTrackingActive && trackingState === 'tracking') {
    return {
      tone: 'wait',
      title: 'Ready to read document',
      detail: 'Document locked. Tap the scan button to read it.',
    };
  }
  return {
    tone: 'muted',
    title: 'OCR waiting for document',
    detail: 'Lock the document boundary to start OCR.',
  };
}
