/**
 * On-device OCR accuracy: layout reconstruction + delivery order parser,
 * scored against known truth.
 *
 * Fixtures:
 * - fixtures/ocr/synthetic/<id>/: layout.json (text and boxes from a
 *   rendered sample, in ML Kit's shape) + truth.json. Regenerate with
 *   `python tools/ocr-eval/generate_samples.py`.
 * - fixtures/ocr/device/<id>/: ocr-raw.json exported from the app's
 *   review screen (dev builds: "Export scan") + a hand-written truth.json.
 *
 * The test prints a per-field recall table and fails below the target.
 */
import { buildLayout, type LayoutSource } from '../src/ocr/layout';
import { parseDeliveryOrder } from '../src/ocr/parseDeliveryOrder';
import {
  scoreExtraction,
  summarize,
  type SampleScore,
  type Truth,
} from '../src/ocr/eval/scoreExtraction';

// The app's tsconfig has no Node types; these are the calls this test uses.
const fs = require('fs') as {
  existsSync(path: string): boolean;
  readdirSync(path: string): string[];
  readFileSync(path: string, encoding: 'utf8'): string;
};
const path = require('path') as { join(...parts: string[]): string };

const TARGET = 0.85;
const FIXTURES = path.join('__tests__', 'fixtures', 'ocr');

interface Fixture {
  id: string;
  source: LayoutSource & { text?: string };
  truth: Truth;
}

function loadFixtures(kind: 'synthetic' | 'device', file: string): Fixture[] {
  const dir = path.join(FIXTURES, kind);
  if (!fs.existsSync(dir)) {
    return [];
  }
  return fs
    .readdirSync(dir)
    .filter(name => fs.existsSync(path.join(dir, name, 'truth.json')))
    .sort()
    .map(name => ({
      id: `${kind}/${name}`,
      source: JSON.parse(fs.readFileSync(path.join(dir, name, file), 'utf8')),
      truth: JSON.parse(fs.readFileSync(path.join(dir, name, 'truth.json'), 'utf8')),
    }));
}

function runFixture(fixture: Fixture): SampleScore {
  const layout = buildLayout(fixture.source);
  const text =
    fixture.source.text ??
    fixture.source.blocks.flatMap(block => block.lines.map(line => line.text)).join('\n');
  const extracted = parseDeliveryOrder({
    text,
    layoutLines: layout.lines,
    layoutTables: layout.tables,
  });
  return scoreExtraction(fixture.truth, extracted);
}

function report(label: string, scores: SampleScore[]): number {
  const { overall, byItem } = summarize(scores);
  const lines = [`${label}: ${(overall * 100).toFixed(1)}% of items correct`];
  for (const [name, entry] of Object.entries(byItem)) {
    lines.push(
      `  ${name.padEnd(22)} ${String(entry.correct).padStart(3)}/${String(entry.total).padEnd(3)} ${(
        (entry.correct / entry.total) *
        100
      ).toFixed(0)}%`,
    );
  }
  for (const score of scores) {
    const misses = score.items.filter(item => !item.correct);
    lines.push(`  ${score.id}: ${score.correct}/${score.total}`);
    for (const miss of misses.slice(0, 6)) {
      lines.push(`      ✗ ${miss.name}: expected "${miss.expected}", got "${miss.actual}"`);
    }
  }
  console.log(lines.join('\n'));
  return overall;
}

describe('OCR accuracy on sample delivery orders', () => {
  const synthetic = loadFixtures('synthetic', 'layout.json');
  const device = loadFixtures('device', 'ocr-raw.json');

  it('has synthetic fixtures', () => {
    expect(synthetic.length).toBeGreaterThan(0);
  });

  it(`reads at least ${TARGET * 100}% of items from rendered samples`, () => {
    const overall = report('Synthetic samples', synthetic.map(runFixture));
    expect(overall).toBeGreaterThanOrEqual(TARGET);
  });

  (device.length > 0 ? it : it.skip)(
    `reads at least ${TARGET * 100}% of items from phone scans`,
    () => {
      const overall = report('Phone scans', device.map(runFixture));
      expect(overall).toBeGreaterThanOrEqual(TARGET);
    },
  );
});
