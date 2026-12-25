import { ApiError, extractDocument } from '../api/client';
import type { AiExtractionOutcome, ExtractedDocument } from './types';

export interface AiExtractionResult {
  extracted: ExtractedDocument;
  outcome: AiExtractionOutcome;
}

type ExtractFn = typeof extractDocument;

function isExtractedDocument(value: unknown): value is ExtractedDocument {
  if (value === null || typeof value !== 'object') {
    return false;
  }
  const doc = value as Partial<ExtractedDocument>;
  return (
    doc.fields !== undefined &&
    typeof doc.fields === 'object' &&
    Array.isArray(doc.materials)
  );
}

/**
 * Run the server's AI extraction step. It never throws: on any problem the
 * phone's own result comes back with an outcome that explains why, so the
 * review screen can tell the employee to check every field.
 */
export async function improveWithAi(
  baseUrl: string,
  imagePath: string,
  device: ExtractedDocument,
  layoutText: string,
  extract: ExtractFn = extractDocument,
): Promise<AiExtractionResult> {
  try {
    const result = await extract(baseUrl, imagePath, device, layoutText);
    if (!isExtractedDocument(result)) {
      return {
        extracted: device,
        outcome: { status: 'failed', message: 'The server returned an unexpected result.' },
      };
    }
    return {
      // The server does not echo the raw OCR text back in every case.
      extracted: { ...result, rawText: result.rawText || device.rawText },
      outcome: { status: 'improved', message: null },
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (error instanceof ApiError) {
      if (error.status === 503) {
        return { extracted: device, outcome: { status: 'unavailable', message } };
      }
      // A timeout means the server was reached but the AI step was slow
      // (usually an overloaded model). It is not an offline result.
      if (error.timedOut) {
        return {
          extracted: device,
          outcome: { status: 'failed', message: 'it took too long, the AI service may be busy' },
        };
      }
      if (error.status === 0) {
        return { extracted: device, outcome: { status: 'offline', message } };
      }
    }
    return { extracted: device, outcome: { status: 'failed', message } };
  }
}
