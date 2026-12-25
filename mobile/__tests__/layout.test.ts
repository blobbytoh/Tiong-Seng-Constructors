import {
  buildLayout,
  isLabelOnly,
  type LayoutSource,
  type LayoutSourceLine,
} from '../src/ocr/layout';
import { parseDeliveryOrder } from '../src/ocr/parseDeliveryOrder';

const CHAR = 9;
const HEIGHT = 18;

/** One ML Kit-style line at (x, y), optionally rotated around the origin. */
function line(text: string, x: number, y: number, angleDeg = 0): LayoutSourceLine {
  const width = text.length * CHAR;
  const points = [
    { x, y },
    { x: x + width, y },
    { x: x + width, y: y + HEIGHT },
    { x, y: y + HEIGHT },
  ];
  const rad = (angleDeg * Math.PI) / 180;
  const corners = points.map(p => ({
    x: p.x * Math.cos(rad) - p.y * Math.sin(rad),
    y: p.x * Math.sin(rad) + p.y * Math.cos(rad),
  }));
  return { text, corners, confidence: 0.95 };
}

/**
 * The sample delivery order as ML Kit tends to return it: one block per
 * column, so the plain `text` lists the left column, then the right column,
 * then each table column top to bottom.
 */
function sampleDeliveryOrder(angleDeg = 0): LayoutSource {
  const l = (text: string, x: number, y: number) => line(text, x, y, angleDeg);
  return {
    blocks: [
      { lines: [l('KRANJI BUILDING SUPPLIES PTE LTD', 60, 60)] },
      { lines: [l('DELIVERY ORDER', 600, 62)] },
      // Left header column: label and value far apart.
      {
        lines: [
          l('DO No:', 60, 170),
          l('PO Ref:', 60, 200),
          l('Project:', 60, 230),
        ],
      },
      {
        lines: [
          l('KBS-DO-2026-0417', 205, 170),
          l('PO-4500871', 205, 200),
          l('Tengah Block 12 Site', 205, 230),
        ],
      },
      // Right header column.
      {
        lines: [
          l('Delivery Date:', 480, 170),
          l('Supplier:', 480, 200),
          l('Vehicle No:', 480, 230),
        ],
      },
      {
        lines: [
          l('23/12/2026', 625, 170),
          l('Kranji Building Supplies Pte Ltd', 625, 200),
          l('XD 4821 K', 625, 230),
        ],
      },
      // Table, one block per column.
      { lines: ['No', '1', '2', '3'].map((t, i) => l(t, 70, 380 + i * 36)) },
      {
        lines: [
          'Item Description',
          'CEMENT OPC 50KG',
          'STEEL REBAR T13 X 12M',
          'PLYWOOD 18MM 4FT X 8FT',
        ].map((t, i) => l(t, 125, 380 + i * 36)),
      },
      {
        lines: ['Material Code', 'KB-CEM-50', 'KB-RB-T13', 'KB-PLY-18'].map(
          (t, i) => l(t, 470, 380 + i * 36),
        ),
      },
      { lines: ['Qty', '40', '2.5', '60'].map((t, i) => l(t, 680, 380 + i * 36)) },
      {
        lines: ['UOM', 'BAGS', 'TONS', 'SHEETS'].map((t, i) =>
          l(t, 730, 380 + i * 36),
        ),
      },
      { lines: [l('Remarks: Unload at Gate 3. Deliver before 10am.', 60, 560)] },
      { lines: [l('Goods received in good order and condition.', 60, 610)] },
      { lines: [l('Received by:', 60, 700)] },
      { lines: [l('Lim Wei Ming', 60, 728)] },
    ],
  };
}

function plainText(source: LayoutSource): string {
  return source.blocks
    .map(block => block.lines.map(item => item.text).join('\n'))
    .join('\n');
}

describe('isLabelOnly', () => {
  it.each(['DO No:', 'Delivery Date', 'Supplier:', 'PO #', 'Received by:'])(
    'treats "%s" as a label',
    text => expect(isLabelOnly(text)).toBe(true),
  );
  it.each(['KBS-DO-2026-0417', 'CEMENT OPC 50KG', 'DO No: 123', 'Thank you for your business'])(
    'treats "%s" as content',
    text => expect(isLabelOnly(text)).toBe(false),
  );
});

describe('buildLayout', () => {
  it('pairs labels with values from the next column and from the row below', () => {
    const layout = buildLayout(sampleDeliveryOrder());
    expect(layout.lines).toEqual(
      expect.arrayContaining([
        'DO No: KBS-DO-2026-0417',
        'Delivery Date: 23/12/2026',
        'PO Ref: PO-4500871',
        'Supplier: Kranji Building Supplies Pte Ltd',
        'Project: Tengah Block 12 Site',
        'Received by: Lim Wei Ming',
      ]),
    );
  });

  it('keeps each table row on one line', () => {
    const layout = buildLayout(sampleDeliveryOrder());
    const row = layout.lines.find(text => text.includes('CEMENT OPC 50KG'));
    expect(row?.replace(/\s+/g, ' ')).toBe('1 CEMENT OPC 50KG KB-CEM-50 40 BAGS');
  });

  it('undoes a rotated page', () => {
    const layout = buildLayout(sampleDeliveryOrder(90));
    expect(Math.round(layout.rotationDeg)).toBe(90);
    expect(layout.lines).toContain('DO No: KBS-DO-2026-0417');
  });

  it('undoes a slight skew', () => {
    const layout = buildLayout(sampleDeliveryOrder(4));
    expect(layout.lines).toContain('PO Ref: PO-4500871');
  });

  it('appends a wrapped description to the description cell above', () => {
    const source: LayoutSource = {
      blocks: [
        { lines: [line('Description', 100, 100), line('Qty', 500, 100), line('UOM', 560, 100)] },
        { lines: [line('UPVC PIPE 100MM', 100, 140), line('24', 500, 140), line('LENGTHS', 560, 140)] },
        { lines: [line('CLASS E WITH SOCKET', 100, 164)] },
        { lines: [line('Remarks: none', 100, 220)] },
      ],
    };
    const layout = buildLayout(source);
    const row = layout.lines.find(text => text.includes('UPVC'));
    expect(row?.replace(/\s+/g, ' ')).toBe(
      'UPVC PIPE 100MM CLASS E WITH SOCKET 24 LENGTHS',
    );
    expect(layout.tables).toEqual([
      {
        header: ['Description', 'Qty', 'UOM'],
        rows: [['UPVC PIPE 100MM CLASS E WITH SOCKET', '24', 'LENGTHS']],
      },
    ]);
  });
});

describe('parseDeliveryOrder with layout lines', () => {
  const source = sampleDeliveryOrder();
  const text = plainText(source);

  it('recovers every field that the plain-text path misses', () => {
    const before = parseDeliveryOrder({ text });
    const after = parseDeliveryOrder({
      text,
      layoutLines: buildLayout(source).lines,
    });

    expect(after.fields.doNumber.value).toBe('KBS-DO-2026-0417');
    expect(after.fields.deliveryDate.value).toBe('2026-12-23');
    expect(after.fields.poReference.value).toBe('PO-4500871');
    expect(after.fields.supplierName.value).toBe(
      'Kranji Building Supplies Pte Ltd',
    );
    expect(after.fields.projectOrLocation.value).toBe('Tengah Block 12 Site');
    expect(after.fields.receivingAcknowledgement.value).not.toBeNull();
    expect(after.materials).toHaveLength(3);
    expect(after.materials[0]).toMatchObject({
      description: 'CEMENT OPC 50KG',
      code: 'KB-CEM-50',
      quantity: 40,
      unit: 'bags',
    });
    expect(after.materials[1]).toMatchObject({ quantity: 2.5, unit: 'tons' });

    // The plain-text path is the current behaviour and finds much less.
    const found = (doc: typeof before) =>
      Object.values(doc.fields).filter(field => field.value !== null).length +
      doc.materials.filter(m => m.quantity !== null && m.unit !== null).length;
    expect(found(after)).toBeGreaterThan(found(before));
    // Raw ML Kit text is still kept for verification.
    expect(after.rawText).toBe(text);
  });
});
