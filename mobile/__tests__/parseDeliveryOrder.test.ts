import { fixCodeDigits, parseDeliveryOrder } from '../src/ocr/parseDeliveryOrder';

describe('parseDeliveryOrder', () => {
  it('extracts fields and a materials table from a common delivery order layout', () => {
    const result = parseDeliveryOrder({
      text: [
        'TIONG SENG CONSTRUCTORS PTE LTD',
        'DELIVERY ORDER',
        'DO No: TS-DO-2026-001',
        'Delivery Date: 24/12/2026',
        'PO Ref: PO-4500123',
        'Supplier: ABC Building Materials Pte Ltd',
        'Project: Marina Bay Site',
        'Deliver To: 123 Marina Boulevard, Singapore',
        '',
        'Item Description    Material Code    Qty    UOM    Unit Price',
        '1   CEMENT OPC 50KG   ABC-123   20   BAGS   10.00',
        '2   STEEL REBAR 10MM  RB-010    5    TONS   900.00',
        '3   PVC PIPE 20MM X 4M  PP-204   15   LENGTHS  8.50',
        '',
        'Remarks: Deliver before 10am',
        'Received by: John Tan',
      ].join('\n'),
    });

    expect(result.schemaVersion).toBe(1);
    expect(result.fields.doNumber.value).toBe('TS-DO-2026-001');
    expect(result.fields.doNumber.confidence).toBeGreaterThanOrEqual(0.75);
    expect(result.fields.poReference.value).toBe('PO-4500123');
    expect(result.fields.deliveryDate.value).toBe('2026-12-24');
    expect(result.fields.supplierName.value).toBe(
      'ABC Building Materials Pte Ltd',
    );
    expect(result.fields.projectOrLocation.value).toBe('Marina Bay Site');
    expect(result.fields.remarks.value).toBe('Deliver before 10am');
    expect(result.fields.receivingAcknowledgement.value).toBe('John Tan');

    expect(result.materials).toHaveLength(3);
    expect(result.materials[0]).toMatchObject({
      description: 'CEMENT OPC 50KG',
      code: 'ABC-123',
      quantity: 20,
      unit: 'bags',
      needsReview: false,
    });
    expect(result.materials[1]).toMatchObject({
      description: 'STEEL REBAR 10MM',
      code: 'RB-010',
      quantity: 5,
      unit: 'tons',
    });
    expect(result.materials[2]).toMatchObject({
      description: 'PVC PIPE 20MM X 4M',
      code: 'PP-204',
      quantity: 15,
      unit: 'lengths',
    });
    expect(result.missingFields).toEqual([]);
    expect(result.uncertainFields).toEqual([]);
  });

  it('handles labels on separate lines, named dates and items without a table header', () => {
    const result = parseDeliveryOrder({
      text: [
        'ABC SUPPLIES SDN BHD',
        'DELIVERY NOTE',
        'No: DN-7788',
        'Delivery Date',
        '24 Dec 2026',
        'Purchase Order',
        'PO/2026/118',
        'Attention: Site Office',
        'Lot 5, Jurong Industrial Estate',
        'Remarks: None',
        'Cement OPC 50kg 25 bags',
        'Ready-mix concrete grade 30 4 m3',
      ].join('\n'),
    });

    expect(result.fields.doNumber.value).toBe('DN-7788');
    expect(result.fields.deliveryDate.value).toBe('2026-12-24');
    expect(result.fields.poReference.value).toBe('PO/2026/118');
    expect(result.fields.supplierName.value).toBe('ABC SUPPLIES SDN BHD');
    expect(result.fields.supplierName.needsReview).toBe(true);
    expect(result.fields.remarks.value).toBeNull();
    expect(result.missingFields).toContain('remarks');

    expect(result.materials).toHaveLength(2);
    expect(result.materials[0]).toMatchObject({
      description: 'Cement OPC 50kg',
      quantity: 25,
      unit: 'bags',
    });
    expect(result.materials[1]).toMatchObject({
      description: 'Ready-mix concrete grade 30',
      quantity: 4,
      unit: 'm3',
    });
    expect(result.materials[0].needsReview).toBe(true);
    expect(result.uncertainFields).toContain('materials');
  });

  it('leaves missing fields empty instead of inventing values', () => {
    const result = parseDeliveryOrder({
      text: 'DELIVERY ORDER\nPlease see attached papers.',
    });

    expect(result.fields.doNumber.value).toBeNull();
    expect(result.fields.supplierName.value).toBeNull();
    expect(result.fields.deliveryDate.value).toBeNull();
    expect(result.fields.poReference.value).toBeNull();
    expect(result.fields.projectOrLocation.value).toBeNull();
    expect(result.fields.remarks.value).toBeNull();
    expect(result.fields.receivingAcknowledgement.value).toBeNull();
    expect(result.materials).toEqual([]);
    expect(result.missingFields).toEqual(
      expect.arrayContaining([
        'doNumber',
        'supplierName',
        'deliveryDate',
        'poReference',
        'projectOrLocation',
        'remarks',
        'receivingAcknowledgement',
        'materials',
      ]),
    );
  });

  it('accepts month/day when the second number cannot be a month', () => {
    const result = parseDeliveryOrder({
      text: [
        'Supplier: Delta Hardware Pte Ltd',
        'DO No: 9988',
        'PO No: 7711',
        'Delivery Date: 12/25/2026',
        'Sand 10 m3',
      ].join('\n'),
    });

    expect(result.fields.deliveryDate.value).toBe('2026-12-25');
    expect(result.fields.doNumber.value).toBe('9988');
    expect(result.fields.poReference.value).toBe('7711');
    expect(result.materials).toHaveLength(1);
    expect(result.materials[0]).toMatchObject({
      description: 'Sand',
      quantity: 10,
      unit: 'm3',
    });
  });

  it('collects multi-line remarks and a good-order acknowledgement', () => {
    const result = parseDeliveryOrder({
      text: [
        'DO No: 1001',
        'Remarks:',
        'Call site before delivery',
        'Gate code 1234',
        'Received in good order',
      ].join('\n'),
    });

    expect(result.fields.remarks.value).toBe(
      'Call site before delivery Gate code 1234',
    );
    expect(result.fields.remarks.needsReview).toBe(true);
    expect(result.fields.receivingAcknowledgement.value).toBe(
      'Received in good order',
    );
  });
});

describe('fixCodeDigits', () => {
  it('fixes digit look-alikes inside code parts', () => {
    expect(fixCodeDigits('SB-MI2')).toBe('SB-M12');
    expect(fixCodeDigits('PVC-I1O')).toBe('PVC-110');
  });

  it('leaves letters-only parts and normal codes alone', () => {
    expect(fixCodeDigits('SAND-W')).toBe('SAND-W');
    expect(fixCodeDigits('OPC-50')).toBe('OPC-50');
    expect(fixCodeDigits('RB-T13-12')).toBe('RB-T13-12');
    expect(fixCodeDigits('WP-20L')).toBe('WP-20L');
  });
});
