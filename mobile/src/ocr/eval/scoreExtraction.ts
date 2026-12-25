import { normalizeUnit } from '../parseDeliveryOrder';
import type { ExtractedDocument, ExtractedMaterial } from '../types';

/**
 * Scores a parsed delivery order against the known truth of a sample.
 * Only used by the accuracy test (mobile/__tests__/ocrAccuracy.test.ts);
 * the app does not import it.
 *
 * Every header field and every material cell (description, code, quantity,
 * unit) counts as one item. Accuracy = correct items / all items.
 */

export interface TruthMaterial {
  description: string;
  code: string | null;
  quantity: number;
  unit: string;
}

export interface Truth {
  id: string;
  fields: {
    doNumber: string;
    supplierName: string;
    deliveryDate: string;
    /** null when the document has no PO reference. */
    poReference: string | null;
    projectOrLocation: string;
  };
  materials: TruthMaterial[];
}

export const SCORED_FIELDS = [
  'doNumber',
  'supplierName',
  'deliveryDate',
  'poReference',
  'projectOrLocation',
] as const;
export type ScoredField = (typeof SCORED_FIELDS)[number];
export const MATERIAL_PARTS = ['description', 'code', 'quantity', 'unit'] as const;
export type MaterialPart = (typeof MATERIAL_PARTS)[number];

export interface ScoreItem {
  name: ScoredField | `material.${MaterialPart}`;
  correct: boolean;
  expected: string;
  actual: string;
}

export interface SampleScore {
  id: string;
  items: ScoreItem[];
  correct: number;
  total: number;
}

function compact(value: string | null | undefined): string {
  return (value ?? '').toUpperCase().replace(/[\s.,:;'"()]+/g, '');
}

function tokens(value: string | null | undefined): string[] {
  return (value ?? '')
    .toLowerCase()
    .split(/[^a-z0-9/.]+/)
    .filter(Boolean);
}

/** Share of the expected words found in the actual text (order ignored). */
function wordRecall(expected: string, actual: string | null | undefined): number {
  const want = tokens(expected);
  if (want.length === 0) {
    return actual ? 0 : 1;
  }
  const have = new Set(tokens(actual));
  return want.filter(word => have.has(word)).length / want.length;
}

/** Extra words in the actual text, as a share of its length. */
function wordNoise(expected: string, actual: string | null | undefined): number {
  const have = tokens(actual);
  if (have.length === 0) {
    return 0;
  }
  const want = new Set(tokens(expected));
  return have.filter(word => !want.has(word)).length / have.length;
}

function textMatches(expected: string, actual: string | null | undefined): boolean {
  return wordRecall(expected, actual) >= 0.8 && wordNoise(expected, actual) <= 0.34;
}

function fieldCorrect(name: ScoredField, expected: string | null, actual: string | null): boolean {
  if (expected === null) {
    return actual === null || actual.trim() === '';
  }
  switch (name) {
    case 'doNumber':
    case 'poReference':
      return compact(actual) === compact(expected);
    case 'deliveryDate':
      return actual === expected;
    default:
      return textMatches(expected, actual);
  }
}

function unitKey(value: string | null | undefined): string {
  return normalizeUnit(compact(value).replace('³', '3'));
}

function materialSimilarity(truth: TruthMaterial, actual: ExtractedMaterial): number {
  if (truth.code && compact(actual.code) === compact(truth.code)) {
    return 2;
  }
  const raw = `${actual.code ?? ''} ${actual.description ?? ''} ${actual.rawText ?? ''}`;
  return wordRecall(truth.description, raw);
}

function materialItems(truth: TruthMaterial[], actual: ExtractedMaterial[]): ScoreItem[] {
  const items: ScoreItem[] = [];
  const used = new Set<number>();
  for (const expected of truth) {
    let bestIndex = -1;
    let bestScore = 0.5; // below this, the row was not found
    actual.forEach((candidate, index) => {
      if (used.has(index)) {
        return;
      }
      const score = materialSimilarity(expected, candidate);
      if (score > bestScore) {
        bestScore = score;
        bestIndex = index;
      }
    });
    const match = bestIndex >= 0 ? actual[bestIndex] : null;
    if (bestIndex >= 0) {
      used.add(bestIndex);
    }
    const description = match?.description ?? null;
    items.push(
      {
        name: 'material.description',
        correct: match !== null && textMatches(expected.description, description),
        expected: expected.description,
        actual: description ?? '∅',
      },
      {
        name: 'material.code',
        correct:
          match !== null &&
          (expected.code === null
            ? !match.code
            : compact(match.code) === compact(expected.code) ||
              // A code read as the first word of the description still counts.
              compact(description).startsWith(compact(expected.code))),
        expected: expected.code ?? '∅',
        actual: match?.code ?? '∅',
      },
      {
        name: 'material.quantity',
        correct: match !== null && match.quantity === expected.quantity,
        expected: String(expected.quantity),
        actual: match?.quantity === null || match === null ? '∅' : String(match.quantity),
      },
      {
        name: 'material.unit',
        correct: match !== null && unitKey(match.unit) === unitKey(expected.unit),
        expected: expected.unit,
        actual: match?.unit ?? '∅',
      },
    );
  }
  return items;
}

export function scoreExtraction(truth: Truth, extracted: ExtractedDocument): SampleScore {
  const items: ScoreItem[] = SCORED_FIELDS.map(name => {
    const expected = truth.fields[name];
    const actual = extracted.fields[name]?.value ?? null;
    return {
      name,
      correct: fieldCorrect(name, expected, actual),
      expected: expected ?? '∅',
      actual: actual ?? '∅',
    };
  });
  items.push(...materialItems(truth.materials, extracted.materials));
  const correct = items.filter(item => item.correct).length;
  return { id: truth.id, items, correct, total: items.length };
}

/** Per-item recall across samples, for the report table. */
export function summarize(scores: SampleScore[]): {
  overall: number;
  byItem: Record<string, { correct: number; total: number }>;
} {
  const byItem: Record<string, { correct: number; total: number }> = {};
  let correct = 0;
  let total = 0;
  for (const score of scores) {
    correct += score.correct;
    total += score.total;
    for (const item of score.items) {
      const entry = (byItem[item.name] ??= { correct: 0, total: 0 });
      entry.total += 1;
      entry.correct += item.correct ? 1 : 0;
    }
  }
  return { overall: total > 0 ? correct / total : 0, byItem };
}
