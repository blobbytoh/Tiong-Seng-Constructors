import type { TextRecognitionResult } from 'react-native-vision-camera-mlkit';

export type OcrPhase = 'idle' | 'capturing' | 'recognizing' | 'done' | 'error';

export interface ExtractedField<T = string> {
  /** null means the document did not clearly contain this field. */
  value: T | null;
  /** 0..1. Zero when the value is null. */
  confidence: number;
  /** True when the value exists but should be checked by the employee. */
  needsReview: boolean;
  /** OCR lines that support the value, kept for verification. */
  evidence: string[];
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

export interface StoredRawOcr {
  schemaVersion: 1;
  engine: string;
  language: string;
  scanId: string;
  capturedAt: string;
  imagePath: string;
  text: string;
  blocks: TextRecognitionResult['blocks'];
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
}
