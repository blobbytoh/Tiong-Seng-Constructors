import type {
  ExtractedDocument,
  ExtractedField,
  ExtractedMaterial,
} from '../ocr/types';

export const REVIEW_FIELD_KEYS = [
  'doNumber',
  'supplierName',
  'deliveryDate',
  'poReference',
  'projectOrLocation',
  'remarks',
  'receivingAcknowledgement',
] as const;

export type ReviewFieldKey = (typeof REVIEW_FIELD_KEYS)[number];

export const REVIEW_FIELD_LABELS: Record<ReviewFieldKey, string> = {
  doNumber: 'DO number',
  supplierName: 'Supplier',
  deliveryDate: 'Delivery date',
  poReference: 'PO reference',
  projectOrLocation: 'Project / location',
  remarks: 'Remarks',
  receivingAcknowledgement: 'Received by',
};

export type ReviewMaterialField =
  | 'description'
  | 'code'
  | 'specification'
  | 'quantity'
  | 'unit';

export interface ReviewMaterialDraft {
  key: string;
  description: string;
  code: string;
  specification: string;
  quantity: string;
  unit: string;
}

/** Editable copy of the OCR result for the review page. */
export interface ReviewDraft {
  fields: Record<ReviewFieldKey, string>;
  materials: ReviewMaterialDraft[];
}

let materialKeyCounter = 0;

function newMaterialKey(): string {
  materialKeyCounter += 1;
  return `material-${materialKeyCounter}`;
}

export function createEmptyMaterial(): ReviewMaterialDraft {
  return {
    key: newMaterialKey(),
    description: '',
    code: '',
    specification: '',
    quantity: '',
    unit: '',
  };
}

function trimmedOrNull(value: string): string | null {
  const trimmed = value.trim();
  return trimmed.length === 0 ? null : trimmed;
}

/** Parse an employee-typed quantity. Returns null for empty or invalid text. */
export function parseQuantityText(value: string): number | null {
  const trimmed = value.trim().replace(/,/g, '');
  if (trimmed.length === 0 || !/^\d+(?:\.\d+)?$/.test(trimmed)) {
    return null;
  }
  const parsed = Number(trimmed);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : null;
}

function originalQuantityText(material: ExtractedMaterial): string {
  if (material.quantity !== null) {
    return String(material.quantity);
  }
  return material.quantityText ?? '';
}

export function createReviewDraft(extracted: ExtractedDocument): ReviewDraft {
  const fields = {} as Record<ReviewFieldKey, string>;
  for (const key of REVIEW_FIELD_KEYS) {
    fields[key] = extracted.fields[key].value ?? '';
  }
  return {
    fields,
    materials: extracted.materials.map(material => ({
      key: newMaterialKey(),
      description: material.description ?? '',
      code: material.code ?? '',
      specification: material.specification ?? '',
      quantity: originalQuantityText(material),
      unit: material.unit ?? '',
    })),
  };
}

/** Problems that must be fixed before the employee can confirm. */
export function validateReviewDraft(draft: ReviewDraft): string[] {
  const issues: string[] = [];
  draft.materials.forEach((material, index) => {
    const label = `Item ${index + 1}`;
    const quantityText = material.quantity.trim();
    if (quantityText.length > 0 && parseQuantityText(quantityText) === null) {
      issues.push(`${label}: quantity must be a number of 0 or more.`);
    }
    const hasContent = [
      material.description,
      material.code,
      material.specification,
      material.unit,
      quantityText,
    ].some(value => value.trim().length > 0);
    if (!hasContent) {
      issues.push(`${label} is empty. Remove it or add details.`);
      return;
    }
    if (
      material.description.trim().length === 0 &&
      material.code.trim().length === 0
    ) {
      issues.push(`${label} needs a description or a code.`);
    }
  });
  return issues;
}

/**
 * Build the final extracted document from the review draft.
 *
 * Corrected fields get confidence 1 and lose their review flag. Fields that
 * were not changed keep their OCR confidence and flags. Empty values stay
 * null; the app never fills a value that the employee did not enter.
 */
export function buildExtractedFromDraft(
  draft: ReviewDraft,
  original: ExtractedDocument,
): ExtractedDocument {
  const missingFields: string[] = [];
  const uncertainFields: string[] = [];
  const fields = {} as ExtractedDocument['fields'];

  for (const key of REVIEW_FIELD_KEYS) {
    const originalField: ExtractedField<string> = original.fields[key];
    const value = trimmedOrNull(draft.fields[key]);
    const changed = value !== originalField.value;
    const nextField: ExtractedField<string> = {
      value,
      confidence: value === null ? 0 : changed ? 1 : originalField.confidence,
      needsReview: value !== null && !changed && originalField.needsReview,
      evidence: originalField.evidence,
    };
    fields[key] = nextField;
    if (value === null) {
      missingFields.push(key);
    } else if (nextField.needsReview) {
      uncertainFields.push(key);
    }
  }

  const materials: ExtractedMaterial[] = draft.materials.map(
    (row, index): ExtractedMaterial => {
      const originalMaterial = original.materials[index];
      const description = trimmedOrNull(row.description);
      const code = trimmedOrNull(row.code);
      const specification = trimmedOrNull(row.specification);
      const unit = trimmedOrNull(row.unit);
      const quantityText = trimmedOrNull(row.quantity);
      const quantity =
        quantityText === null ? null : parseQuantityText(quantityText);
      const changed =
        originalMaterial === undefined ||
        description !== (originalMaterial.description ?? null) ||
        code !== (originalMaterial.code ?? null) ||
        specification !== (originalMaterial.specification ?? null) ||
        unit !== (originalMaterial.unit ?? null) ||
        (quantityText ?? '') !== originalQuantityText(originalMaterial);
      const invalidQuantity = quantityText !== null && quantity === null;
      const needsReview = changed
        ? invalidQuantity
        : originalMaterial.needsReview;
      const composedText = [
        description,
        code,
        quantityText,
        unit,
      ]
        .filter((part): part is string => part !== null)
        .join(' ');
      return {
        description,
        code,
        specification,
        quantity,
        quantityText: quantity !== null ? String(quantity) : quantityText,
        unit,
        rawText:
          !changed && originalMaterial !== undefined
            ? originalMaterial.rawText
            : composedText,
        confidence: changed ? 1 : originalMaterial.confidence,
        needsReview,
      };
    },
  );

  if (materials.length === 0) {
    missingFields.push('materials');
  } else if (materials.some(material => material.needsReview)) {
    uncertainFields.push('materials');
  }

  return {
    schemaVersion: 1,
    fields,
    materials,
    otherInformation: original.otherInformation,
    missingFields,
    uncertainFields,
    rawText: original.rawText,
  };
}

export function isReviewDraftDirty(
  draft: ReviewDraft,
  original: ExtractedDocument,
): boolean {
  const baseline = createReviewDraft(original);
  if (REVIEW_FIELD_KEYS.some(key => draft.fields[key] !== baseline.fields[key])) {
    return true;
  }
  if (draft.materials.length !== baseline.materials.length) {
    return true;
  }
  return draft.materials.some((row, index) => {
    const base = baseline.materials[index];
    return (
      row.description !== base.description ||
      row.code !== base.code ||
      row.specification !== base.specification ||
      row.quantity !== base.quantity ||
      row.unit !== base.unit
    );
  });
}
