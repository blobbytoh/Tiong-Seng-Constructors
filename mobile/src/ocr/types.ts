import type { TextRecognitionResult } from 'react-native-vision-camera-mlkit';
import type { LayoutSource } from './layout';

/**
 * idle → capturing → recognizing (quick scan, phone held on the page)
 *      → checking (asking the server about the DO number)
 *      → status (AR label shown; the worker may choose to process)
 *      → processing (server AI step; the phone can be lowered)
 *      → done (review screen opens)
 * Any step can end in error.
 */
export type OcrPhase =
  | 'idle'
  | 'capturing'
  | 'recognizing'
  | 'checking'
  | 'status'
  | 'processing'
  | 'done'
  | 'error';

/** Which reader produced a value: the phone, the AI fallback, or both. */
export type ExtractionSource = 'device' | 'llm' | 'both';

export interface ExtractedField<T = string> {
  /** null means the document did not clearly contain this field. */
  value: T | null;
  /** 0..1. Zero when the value is null. */
  confidence: number;
  /** True when the value exists but should be checked by the employee. */
  needsReview: boolean;
  /** OCR lines that support the value, kept for verification. */
  evidence: string[];
  /** Set when the AI fallback ran. */
  source?: ExtractionSource;
}

export interface ExtractedMaterial {
  description: string | null;
  code: string | null;
  specification: string | null;
  quantity: number | null;
  quantityText: string | null;
  unit: string | null;
  rawText: string;
  confidence: number;
  needsReview: boolean;
  /** Set when the AI fallback ran. */
  source?: ExtractionSource;
}

export interface ExtractedDocument {
  schemaVersion: 1;
  fields: {
    doNumber: ExtractedField<string>;
    supplierName: ExtractedField<string>;
    deliveryDate: ExtractedField<string>;
    poReference: ExtractedField<string>;
    projectOrLocation: ExtractedField<string>;
    remarks: ExtractedField<string>;
    receivingAcknowledgement: ExtractedField<string>;
  };
  materials: ExtractedMaterial[];
  otherInformation: ExtractedField<string>[];
  /** Names of fields that were not found. The parser does not invent values. */
  missingFields: string[];
  /** Names of fields or materials that need a manual check. */
  uncertainFields: string[];
  /** Raw OCR text used for this extraction. */
  rawText: string;
}

/** One OCR run on one straightened photo (schema version 2). */
export interface StoredOcrPass {
  /** The image ML Kit read. */
  imagePath: string;
  /** Laplacian variance of the straightened page, or null if not straightened. */
  sharpness: number | null;
  width: number;
  height: number;
  text: string;
  blocks: TextRecognitionResult['blocks'];
}

export interface StoredRawOcr {
  /** 1: one OCR pass on the full photo. 2: straightened passes plus fusion. */
  schemaVersion: 1 | 2;
  engine: string;
  language: string;
  scanId: string;
  capturedAt: string;
  imagePath: string;
  text: string;
  /** Logical lines rebuilt from line positions (ocr/layout.ts). */
  layoutLines?: string[];
  /** Page rotation the layout step undid, in degrees. */
  layoutRotationDeg?: number;
  /** Lines used for the layout step: one pass, or two passes fused. */
  blocks: TextRecognitionResult['blocks'] | LayoutSource['blocks'];
  /** Each OCR pass (schema version 2). */
  passes?: StoredOcrPass[];
  /** Burst photos taken and their sharpness (schema version 2). */
  shots?: { photoPath: string; straightened: boolean; sharpness: number | null }[];
  fusion?: { replaced: number; added: number } | null;
  /** The phone's own result before the AI step (schema version 2). */
  deviceExtracted?: ExtractedDocument;
  aiExtraction?: AiExtractionOutcome;
}

export interface StoredScan {
  scanId: string;
  capturedAt: string;
  imagePath: string;
  rawOcrPath: string;
  extractedPath: string;
  verificationPath: string;
  confirmationPath: string;
  extracted: ExtractedDocument;
  rawText: string;
  blockCount: number;
  /** Straightened, cropped page sent to OCR. Null if cropping failed. */
  rectifiedImagePath?: string | null;
  /** Outcome of the server's AI extraction step. */
  aiExtraction?: AiExtractionOutcome;
}

/**
 * improved: the AI result was merged in.
 * unavailable: the server has the AI step turned off or no key.
 * failed / offline: the AI step or the server could not be reached.
 * The phone's own result is used in every case except improved.
 */
export interface AiExtractionOutcome {
  status: 'improved' | 'unavailable' | 'failed' | 'offline';
  message: string | null;
}
