import type { ExtractedDocument } from '../ocr/types';

export interface VerifyRequest {
  scanId: string;
  extracted: ExtractedDocument;
}

export interface PurchaseOrderSummary {
  id: number;
  poNumber: string;
  supplierName: string;
  projectName: string;
  status: string;
}

export interface SupplierMatch {
  similarity: number;
  status: 'matched' | 'uncertain' | 'unmatched';
}

export interface MatchedItem {
  extractedIndex: number;
  description: string | null;
  code: string | null;
  specification: string | null;
  deliveredQuantity: number | null;
  unit: string | null;
  poItemId: number | null;
  poItemDescription: string | null;
  matchScore: number;
  status: 'matched' | 'uncertain' | 'unmatched';
  expectedQuantity: number | null;
  previouslyDelivered: number | null;
  remainingQuantity: number | null;
  quantityStatus: 'match' | 'short' | 'over' | 'unknown' | 'unit_mismatch';
  notes: string[];
}

export interface MissingPoItem {
  poItemId: number;
  description: string;
  remainingQuantity: number;
  unit: string;
}

export interface Discrepancy {
  code: string;
  severity: 'info' | 'warning' | 'error';
  field: string | null;
  message: string;
  requiresReview: boolean;
}

export interface VerificationResult {
  scanId: string;
  verifiedAt: string;
  matchStatus: 'matched' | 'uncertain' | 'unmatched';
  matchScore: number;
  matchedPurchaseOrder: PurchaseOrderSummary | null;
  supplierMatch: SupplierMatch;
  items: MatchedItem[];
  missingFromDelivery: MissingPoItem[];
  discrepancies: Discrepancy[];
  missingInformation: string[];
  requiresReview: boolean;
  canAutoApprove: boolean;
  recommendedAction: 'confirm' | 'review';
  summary: string;
}

export interface ConfirmRequest {
  scanId: string;
  capturedAt: string | null;
  extracted: ExtractedDocument;
  correctedExtracted: ExtractedDocument;
  rawText: string | null;
  acknowledgeDiscrepancies: boolean;
}

export interface DeliveryItemOut {
  id: number;
  extractedIndex: number;
  description: string | null;
  code: string | null;
  specification: string | null;
  quantity: number | null;
  unit: string | null;
  rawText: string | null;
  needsReview: boolean;
  poItemId: number | null;
  matchStatus: string;
  matchScore: number;
  quantityStatus: string;
}

export interface DeliverySummary {
  id: number;
  scanId: string;
  doNumber: string | null;
  supplierName: string | null;
  deliveryDate: string | null;
  status: 'confirmed' | 'flagged' | 'rejected' | string;
  matchStatus: 'matched' | 'uncertain' | 'unmatched' | string;
  matchScore: number;
  requiresReview: boolean;
  acknowledged: boolean;
  matchedPoId: number | null;
  matchedPoNumber: string | null;
  discrepancyCount: number;
  reviewFlagCount: number;
  poUpdateApplied: boolean;
  documentAvailable: boolean;
  createdAt: string;
}

/** Whether a DO number was already saved (GET /api/deliveries/lookup). */
export type LookupStatus = 'processed' | 'needs_review' | 'rejected' | 'unprocessed';

export interface DeliveryLookup {
  status: LookupStatus;
  doNumber: string | null;
  delivery: DeliverySummary | null;
}

export interface DeliveryDetail extends DeliverySummary {
  projectOrLocation: string | null;
  matchedPoSupplier: string | null;
  matchedPoProject: string | null;
  matchedPoStatus: string | null;
  extracted: ExtractedDocument | null;
  correctedExtracted: ExtractedDocument | null;
  verification: VerificationResult | null;
  items: DeliveryItemOut[];
  rawText: string | null;
  resolutionNote: string | null;
  resolvedAt: string | null;
}
