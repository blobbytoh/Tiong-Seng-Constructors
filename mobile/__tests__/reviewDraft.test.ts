import { parseDeliveryOrder } from '../src/ocr/parseDeliveryOrder';
import {
  buildExtractedFromDraft,
  createEmptyMaterial,
  createReviewDraft,
  isReviewDraftDirty,
  parseQuantityText,
  validateReviewDraft,
} from '../src/review/reviewDraft';

const SAMPLE_TEXT = [
  'TIONG SENG CONSTRUCTORS PTE LTD',
  'DELIVERY ORDER',
  'DO No: TS-DO-2026-001',
  'Delivery Date: 24/12/2026',
  'PO Ref: PO-4500123',
  'Supplier: ABC Building Materials Pte Ltd',
  'Project: Marina Bay Site',
  'Item Description    Material Code    Qty    UOM',
  '1   CEMENT OPC 50KG   ABC-123   20   BAGS',
  '2   STEEL REBAR 10MM  RB-010    5    TONS',
  'Remarks: Deliver before 10am',
  'Received by: John Tan',
].join('\n');

function makeOriginal() {
  return parseDeliveryOrder({ text: SAMPLE_TEXT });
}

describe('reviewDraft', () => {
  it('builds the same document as the OCR result when nothing is edited', () => {
    const original = makeOriginal();
    const draft = createReviewDraft(original);
    const rebuilt = buildExtractedFromDraft(draft, original);

    expect(rebuilt.fields.doNumber.value).toBe('TS-DO-2026-001');
    expect(rebuilt.fields).toEqual(original.fields);
    expect(rebuilt.materials).toEqual(original.materials);
    expect(rebuilt.missingFields).toEqual(original.missingFields);
    expect(rebuilt.uncertainFields).toEqual(original.uncertainFields);
    expect(rebuilt.otherInformation).toEqual(original.otherInformation);
    expect(rebuilt.rawText).toBe(original.rawText);
  });

  it('marks a corrected field as certain and removes it from uncertain fields', () => {
    const original = parseDeliveryOrder({
      text: [
        'ABC SUPPLIES SDN BHD',
        'DELIVERY NOTE',
        'No: DN-7788',
        'Cement OPC 50kg 25 bags',
      ].join('\n'),
    });
    // The supplier comes from the header fallback, so OCR marks it for review.
    expect(original.fields.supplierName.needsReview).toBe(true);
    expect(original.uncertainFields).toContain('supplierName');

    const draft = createReviewDraft(original);
    draft.fields.supplierName = 'ABC Supplies Sdn Bhd';
    const rebuilt = buildExtractedFromDraft(draft, original);

    expect(rebuilt.fields.supplierName).toMatchObject({
      value: 'ABC Supplies Sdn Bhd',
      confidence: 1,
      needsReview: false,
    });
    expect(rebuilt.uncertainFields).not.toContain('supplierName');
  });

  it('turns an empty field into null and lists it as missing', () => {
    const original = makeOriginal();
    const draft = createReviewDraft(original);
    draft.fields.remarks = '   ';
    const rebuilt = buildExtractedFromDraft(draft, original);

    expect(rebuilt.fields.remarks.value).toBeNull();
    expect(rebuilt.fields.remarks.confidence).toBe(0);
    expect(rebuilt.missingFields).toContain('remarks');
  });

  it('fills a missing field that the employee enters', () => {
    const original = parseDeliveryOrder({
      text: 'DO No: 1001\nCement 5 bags',
    });
    expect(original.fields.remarks.value).toBeNull();
    expect(original.fields.remarks.confidence).toBe(0);

    const draft = createReviewDraft(original);
    draft.fields.remarks = ' Call site before delivery ';
    const rebuilt = buildExtractedFromDraft(draft, original);

    expect(rebuilt.fields.remarks).toMatchObject({
      value: 'Call site before delivery',
      confidence: 1,
      needsReview: false,
    });
    expect(rebuilt.missingFields).not.toContain('remarks');
  });

  it('applies material corrections and clears the OCR review flag', () => {
    const original = parseDeliveryOrder({
      text: 'Cement OPC 50kg 25 bags\nSand 4 m3',
    });
    expect(original.materials[0].needsReview).toBe(true);
    expect(original.materials[1].needsReview).toBe(true);
    const draft = createReviewDraft(original);
    draft.materials[0].quantity = '30';
    draft.materials[0].unit = 'bags';
    draft.materials[0].description = 'Cement OPC 50kg';
    draft.materials[1].quantity = '5';
    draft.materials[1].unit = 'm3';
    draft.materials[1].description = 'Sand';
    const rebuilt = buildExtractedFromDraft(draft, original);

    expect(rebuilt.materials[0]).toMatchObject({
      description: 'Cement OPC 50kg',
      quantity: 30,
      unit: 'bags',
      confidence: 1,
      needsReview: false,
    });
    expect(rebuilt.materials[1]).toMatchObject({
      description: 'Sand',
      quantity: 5,
      unit: 'm3',
      confidence: 1,
      needsReview: false,
    });
    expect(rebuilt.uncertainFields).not.toContain('materials');
  });

  it('keeps invalid quantity text and flags it for review', () => {
    const original = makeOriginal();
    const draft = createReviewDraft(original);
    draft.materials[0].quantity = '12 kg extra';
    const issues = validateReviewDraft(draft);
    const rebuilt = buildExtractedFromDraft(draft, original);

    expect(issues.join(' ')).toContain('Item 1: quantity must be a number');
    expect(rebuilt.materials[0].quantity).toBeNull();
    expect(rebuilt.materials[0].quantityText).toBe('12 kg extra');
    expect(rebuilt.materials[0].needsReview).toBe(true);
    expect(rebuilt.uncertainFields).toContain('materials');
  });

  it('supports adding and removing material rows', () => {
    const original = makeOriginal();
    const draft = createReviewDraft(original);
    const added = createEmptyMaterial();
    draft.materials.push(added);

    expect(validateReviewDraft(draft).join(' ')).toContain('Item 3 is empty');
    added.description = 'Safety helmets blue';
    added.quantity = '3';
    added.unit = 'pieces';
    expect(validateReviewDraft(draft)).toEqual([]);

    const rebuilt = buildExtractedFromDraft(draft, original);
    expect(rebuilt.materials).toHaveLength(3);
    expect(rebuilt.materials[2]).toMatchObject({
      description: 'Safety helmets blue',
      quantity: 3,
      unit: 'pieces',
      confidence: 1,
    });

    draft.materials.pop();
    expect(
      buildExtractedFromDraft(draft, original).materials,
    ).toHaveLength(2);
  });

  it('detects edits for the stale-verification check', () => {
    const original = makeOriginal();
    const draft = createReviewDraft(original);
    expect(isReviewDraftDirty(draft, original)).toBe(false);

    draft.fields.doNumber = 'TS-DO-2026-002';
    expect(isReviewDraftDirty(draft, original)).toBe(true);

    const materialDraft = createReviewDraft(original);
    materialDraft.materials[0].unit = 'kg';
    expect(isReviewDraftDirty(materialDraft, original)).toBe(true);

    const addedDraft = createReviewDraft(original);
    addedDraft.materials.push(createEmptyMaterial());
    expect(isReviewDraftDirty(addedDraft, original)).toBe(true);
  });

  it('parses quantities the employee types', () => {
    expect(parseQuantityText('20')).toBe(20);
    expect(parseQuantityText('2.5')).toBe(2.5);
    expect(parseQuantityText('1,200')).toBe(1200);
    expect(parseQuantityText('0')).toBe(0);
    expect(parseQuantityText('')).toBeNull();
    expect(parseQuantityText('-2')).toBeNull();
    expect(parseQuantityText('ten')).toBeNull();
  });
});
