/**
 * Rebuilds reading order from ML Kit line boxes.
 *
 * ML Kit's `text` concatenates blocks, and it splits table columns and
 * side-by-side "Label: value" pairs into separate blocks. The parser matches
 * line by line, so it then misses most fields and table rows. This module uses
 * each line's position instead:
 *
 * 1. Undo page rotation and skew with the median text angle.
 * 2. Group lines into visual rows by vertical overlap.
 * 3. Split each row into segments at wide horizontal gaps (columns).
 * 4. Attach a value to a label-only segment, from the right or from below.
 * 5. Keep material table rows whole so the parser sees one item per line.
 *
 * The result is a list of logical lines that the existing parser understands.
 * It is pure TypeScript so it can be tested without a device.
 */

/** The parts of an ML Kit result this module needs. */
export interface LayoutSourceLine {
  text: string;
  corners: { x: number; y: number }[];
  bounds?: { left: number; top: number; width: number; height: number };
  confidence?: number | null;
}

export interface LayoutSource {
  blocks: { lines: LayoutSourceLine[] }[];
}

export interface LayoutLine {
  text: string;
  left: number;
  right: number;
  top: number;
  bottom: number;
  /** ML Kit line confidence (Android only), or null. */
  confidence: number | null;
}

export interface LayoutSegment {
  text: string;
  left: number;
  right: number;
  top: number;
  bottom: number;
  confidence: number | null;
}

/**
 * A materials table read by column. `header` holds the header cell texts;
 * each row has one cell per header column ('' when empty). Wrapped text is
 * already appended to the cell it belongs to.
 */
export interface LayoutTable {
  header: string[];
  rows: string[][];
}

export interface LayoutResult {
  /** Logical lines in reading order, ready for parseDeliveryOrder. */
  lines: string[];
  /** Tables found below a header row, read by column. */
  tables: LayoutTable[];
  /** Visual rows, each a list of segments ordered left to right. */
  rows: LayoutSegment[][];
  /** Page rotation that was undone, in degrees. */
  rotationDeg: number;
  /** Median line height in page pixels. Small values mean small text. */
  medianLineHeight: number;
  /** Lowest ML Kit confidence per output line, or null when unknown. */
  lineConfidences: (number | null)[];
}

function median(values: number[]): number {
  if (values.length === 0) {
    return 0;
  }
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1
    ? sorted[middle]
    : (sorted[middle - 1] + sorted[middle]) / 2;
}

function lineAngleDeg(corners: { x: number; y: number }[]): number | null {
  if (corners.length < 2) {
    return null;
  }
  const [a, b] = corners;
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  if (Math.abs(dx) + Math.abs(dy) < 1) {
    return null;
  }
  return (Math.atan2(dy, dx) * 180) / Math.PI;
}

function cornersOf(line: LayoutSourceLine): { x: number; y: number }[] {
  if (line.corners && line.corners.length >= 4) {
    return line.corners;
  }
  const b = line.bounds;
  if (!b) {
    return [];
  }
  return [
    { x: b.left, y: b.top },
    { x: b.left + b.width, y: b.top },
    { x: b.left + b.width, y: b.top + b.height },
    { x: b.left, y: b.top + b.height },
  ];
}

/**
 * Flatten ML Kit blocks into lines and undo rotation. The angle is the median
 * direction of the text baselines, so a page photographed sideways or slightly
 * skewed still produces horizontal rows.
 */
export function normalizeLines(source: LayoutSource): {
  lines: LayoutLine[];
  rotationDeg: number;
} {
  const raw: { line: LayoutSourceLine; corners: { x: number; y: number }[] }[] =
    [];
  const angles: number[] = [];
  for (const block of source.blocks ?? []) {
    for (const line of block.lines ?? []) {
      const text = (line.text ?? '').replace(/\s+/g, ' ').trim();
      const corners = cornersOf(line);
      if (!text || corners.length < 4) {
        continue;
      }
      raw.push({ line: { ...line, text }, corners });
      // Long lines give a more reliable angle than single characters.
      if (text.length >= 4) {
        const angle = lineAngleDeg(corners);
        if (angle !== null) {
          angles.push(angle);
        }
      }
    }
  }

  // Circular median is overkill here: snap each angle to its nearest
  // quarter turn first, take the most common quarter, then the median skew.
  const quarterCounts = new Map<number, number>();
  for (const angle of angles) {
    const quarter = ((Math.round(angle / 90) % 4) + 4) % 4;
    quarterCounts.set(quarter, (quarterCounts.get(quarter) ?? 0) + 1);
  }
  let quarter = 0;
  let best = -1;
  for (const [key, count] of quarterCounts) {
    if (count > best) {
      best = count;
      quarter = key;
    }
  }
  const skews = angles
    .map(angle => angle - quarter * 90)
    .map(angle => ((((angle + 180) % 360) + 360) % 360) - 180)
    .filter(angle => Math.abs(angle) < 30);
  const skew = median(skews);
  const rotationDeg = quarter * 90 + (Math.abs(skew) > 0.5 ? skew : 0);

  const radians = (-rotationDeg * Math.PI) / 180;
  const cos = Math.cos(radians);
  const sin = Math.sin(radians);
  const lines: LayoutLine[] = raw.map(({ line, corners }) => {
    const rotated = corners.map(point => ({
      x: point.x * cos - point.y * sin,
      y: point.x * sin + point.y * cos,
    }));
    const xs = rotated.map(point => point.x);
    const ys = rotated.map(point => point.y);
    return {
      text: line.text,
      left: Math.min(...xs),
      right: Math.max(...xs),
      top: Math.min(...ys),
      bottom: Math.max(...ys),
      confidence:
        typeof line.confidence === 'number' ? line.confidence : null,
    };
  });
  return { lines, rotationDeg };
}

function verticalOverlap(
  a: { top: number; bottom: number },
  b: { top: number; bottom: number },
): number {
  const overlap = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
  const smaller = Math.min(a.bottom - a.top, b.bottom - b.top);
  if (smaller <= 0) {
    return 0;
  }
  return overlap / smaller;
}

/** Group lines into visual rows, top to bottom, each sorted left to right. */
export function buildRows(lines: LayoutLine[]): LayoutLine[][] {
  const sorted = [...lines].sort(
    (a, b) => (a.top + a.bottom) / 2 - (b.top + b.bottom) / 2,
  );
  const rows: { lines: LayoutLine[]; top: number; bottom: number }[] = [];
  for (const line of sorted) {
    let target: (typeof rows)[number] | null = null;
    // Only the last few rows can overlap a line further down the page.
    for (let index = rows.length - 1; index >= Math.max(0, rows.length - 3); index -= 1) {
      const row = rows[index];
      if (verticalOverlap(row, line) >= 0.5) {
        target = row;
        break;
      }
    }
    if (target === null) {
      rows.push({ lines: [line], top: line.top, bottom: line.bottom });
      continue;
    }
    target.lines.push(line);
    // Use the median edges so one tall line does not swallow the next row.
    target.top = median(target.lines.map(item => item.top));
    target.bottom = median(target.lines.map(item => item.bottom));
  }
  return rows.map(row => row.lines.sort((a, b) => a.left - b.left));
}

function charWidth(line: LayoutLine): number {
  return (line.right - line.left) / Math.max(1, line.text.length);
}

function minConfidence(
  values: (number | null)[],
): number | null {
  const known = values.filter((value): value is number => value !== null);
  return known.length > 0 ? Math.min(...known) : null;
}

/** Split a row into segments wherever the horizontal gap is wide. */
function segmentRow(row: LayoutLine[], gapThreshold: number): LayoutSegment[] {
  const segments: LayoutSegment[] = [];
  let current: LayoutLine[] = [];
  const flush = () => {
    if (current.length === 0) {
      return;
    }
    segments.push({
      text: current.map(item => item.text).join(' '),
      left: Math.min(...current.map(item => item.left)),
      right: Math.max(...current.map(item => item.right)),
      top: Math.min(...current.map(item => item.top)),
      bottom: Math.max(...current.map(item => item.bottom)),
      confidence: minConfidence(current.map(item => item.confidence)),
    });
    current = [];
  };
  for (const line of row) {
    const previous = current[current.length - 1];
    if (previous && line.left - previous.right > gapThreshold) {
      flush();
    }
    current.push(line);
  }
  flush();
  return segments;
}

const KNOWN_LABEL =
  /^(?:d\/?o|d\.o\.|dn|delivery\s*(?:order|note|date|address|location)|do|p\/?o|p\.o\.|po|purchase\s*order|cust(?:omer)?\s*(?:po|order)|order|our\s*ref|your\s*ref|ref(?:erence)?|date|supplier|vendor|from|project|site|job(?:\s*site)?|location|deliver\s*to|ship\s*to|consignee|attn|attention|remarks?|notes?|received\s*by|ticket|vehicle|truck|driver)\b/i;

/**
 * A segment that names a field but carries no value, such as "DO No:" or
 * "Delivery Date". Its value is in the next column or on the next row.
 */
export function isLabelOnly(text: string): boolean {
  const trimmed = text.trim();
  if (trimmed.length === 0 || trimmed.length > 32) {
    return false;
  }
  if (/\d/.test(trimmed.replace(/\b(?:no|#)\b/gi, ''))) {
    return false;
  }
  if (/[:#]\s*$/.test(trimmed)) {
    return /^[A-Za-z][A-Za-z ./&'()-]*[:#]\s*$/.test(trimmed);
  }
  // A bare title such as "DELIVERY ORDER" names the document, not a field.
  if (/^(?:delivery\s*(?:order|note)|purchase\s*order|tax\s*invoice|invoice)$/i.test(trimmed)) {
    return false;
  }
  return (
    KNOWN_LABEL.test(trimmed) &&
    /^[A-Za-z][A-Za-z ./&'()-]*$/.test(trimmed) &&
    trimmed.split(/\s+/).length <= 4
  );
}

function joinLabel(label: string, value: string): string {
  const cleanLabel = label.trim().replace(/[:#]\s*$/, '');
  return `${cleanLabel}: ${value.trim()}`;
}

/** Header words that mark the start of a materials table. */
export function looksLikeTableHeader(text: string): boolean {
  const lower = text.toLowerCase();
  let score = 0;
  if (/\b(?:description|particulars|items?|materials?|products?)\b/.test(lower)) {
    score += 1;
  }
  if (/\b(?:qty|quantity|qty\.)\b/.test(lower)) {
    score += 1;
  }
  if (/\b(?:uom|unit|u\/m)\b/.test(lower)) {
    score += 1;
  }
  if (/\b(?:code|part\s*(?:no|number)|size|spec(?:ification)?s?|model)\b/.test(lower)) {
    score += 1;
  }
  return score >= 2;
}

const TABLE_END =
  /\b(?:remarks?|notes?|comments?|total|subtotal|gst|tax|grand\s*total|received\s*by|goods\s*received|received\s+in\s+good|signature|signed\s*by|prepared\s*by|checked\s*by|approved\s*by|authori[sz]ed|terms?\s*(?:and|&)\s*conditions)\b/i;

function horizontalOverlap(
  a: { left: number; right: number },
  b: { left: number; right: number },
): number {
  const overlap = Math.min(a.right, b.right) - Math.max(a.left, b.left);
  const smaller = Math.min(a.right - a.left, b.right - b.left);
  return smaller > 0 ? overlap / smaller : 0;
}

const ROW_NUMBER_HEADER = /^(?:s\/?\s*n\.?|s\.\s*no\.?|sr\.?\s*no\.?|no\.?|#|item(?:\s*no\.?)?|line)$/i;
const QTY_HEADER = /\b(?:qty|quantity|qnty)\b/i;

interface TableColumns {
  header: LayoutLine[];
  /** Left edge of each column; the first is -Infinity. */
  starts: number[];
  rowNumberColumn: number;
  qtyColumn: number;
}

/**
 * Where column `index` starts: the widest empty vertical strip between the
 * previous header cell and this one, across all body rows. Headers can be
 * left-aligned or centred over their cells, so the midpoint between two
 * header cells is only the fallback.
 */
function columnStart(header: LayoutLine[], index: number, body: LayoutLine[]): number {
  const low = header[index - 1].right;
  const high = header[index].left;
  if (high <= low) {
    return (low + high) / 2;
  }
  // Lines covering the whole strip are cells ML Kit merged; ignore them.
  const spans = body
    .filter(line => !(line.left <= low && line.right >= high))
    .map(line => [Math.max(low, line.left), Math.min(high, line.right)] as const)
    .filter(([from, to]) => to > from)
    .sort((a, b) => a[0] - b[0]);
  let bestFrom = low;
  let bestWidth = -1;
  let cursor = low;
  for (const [from, to] of spans) {
    if (from > cursor && from - cursor > bestWidth) {
      bestWidth = from - cursor;
      bestFrom = cursor;
    }
    cursor = Math.max(cursor, to);
  }
  if (high > cursor && high - cursor > bestWidth) {
    bestWidth = high - cursor;
    bestFrom = cursor;
  }
  return bestWidth > 0 ? bestFrom + bestWidth / 2 : (low + high) / 2;
}

function tableColumns(headerLines: LayoutLine[], body: LayoutLine[]): TableColumns {
  const header = [...headerLines].sort((a, b) => a.left - b.left);
  const starts = header.map((_, index) =>
    index === 0 ? -Infinity : columnStart(header, index, body),
  );
  return {
    header,
    starts,
    rowNumberColumn: header.findIndex(line => ROW_NUMBER_HEADER.test(line.text.trim())),
    qtyColumn: header.findIndex(line => QTY_HEADER.test(line.text)),
  };
}

function columnOf(columns: TableColumns, x: number): number {
  let column = 0;
  for (let index = 0; index < columns.starts.length; index += 1) {
    if (columns.starts[index] <= x) {
      column = index;
    }
  }
  return column;
}

/**
 * ML Kit sometimes reads two neighbouring cells as one line, for example a
 * description and its quantity. Split such a line at the space nearest each
 * column edge it crosses, estimating x positions from the character width.
 */
function splitAcrossColumns(line: LayoutLine, columns: TableColumns): LayoutLine[] {
  const width = line.right - line.left;
  const length = line.text.length;
  if (length < 2 || width <= 0) {
    return [line];
  }
  const step = width / length;
  const cuts: number[] = [];
  for (const start of columns.starts) {
    if (start <= line.left + step * 1.5 || start >= line.right - step * 1.5) {
      continue;
    }
    const guess = Math.round((start - line.left) / step);
    let best = -1;
    for (let offset = 0; offset <= 3 && best < 0; offset += 1) {
      for (const candidate of [guess - offset, guess + offset]) {
        if (candidate > 0 && candidate < length && line.text[candidate] === ' ') {
          best = candidate;
          break;
        }
      }
    }
    if (best > 0 && !cuts.includes(best)) {
      cuts.push(best);
    }
  }
  if (cuts.length === 0) {
    return [line];
  }
  cuts.sort((a, b) => a - b);
  const pieces: LayoutLine[] = [];
  let from = 0;
  for (const cut of [...cuts, length]) {
    const text = line.text.slice(from, cut).trim();
    if (text) {
      pieces.push({
        ...line,
        text,
        left: line.left + from * step,
        right: line.left + cut * step,
      });
    }
    from = cut + 1;
  }
  return pieces;
}

function tableCells(row: LayoutLine[], columns: TableColumns): string[] {
  const cells = columns.header.map(() => '');
  const pieces = row
    .flatMap(line => splitAcrossColumns(line, columns))
    .sort((a, b) => a.top - b.top || a.left - b.left);
  for (const piece of pieces) {
    const column = columnOf(columns, piece.left);
    cells[column] = cells[column] ? `${cells[column]} ${piece.text}` : piece.text;
  }
  return cells;
}

/** A table row that only continues the wrapped text of the row above. */
function isContinuation(cells: string[], columns: TableColumns): boolean {
  if (columns.rowNumberColumn >= 0 && cells[columns.rowNumberColumn] !== '') {
    return false;
  }
  if (columns.qtyColumn >= 0) {
    return !/\d/.test(cells[columns.qtyColumn]);
  }
  return !/\d/.test(cells.join(' '));
}

function cellsText(cells: string[]): string {
  return cells.filter(Boolean).join('  ');
}

/**
 * Build logical lines from an ML Kit result.
 *
 * Header area: each column segment becomes its own line, and label-only
 * segments are joined with their value ("DO No: KBS-1").
 * Table area: each visual row stays one line, so description, code, quantity
 * and unit stay together. A row with no number is a wrapped description and
 * is appended to the row above.
 */
export function buildLayout(source: LayoutSource): LayoutResult {
  const { lines: normalized, rotationDeg } = normalizeLines(source);
  const medianLineHeight = median(
    normalized.map(line => line.bottom - line.top),
  );
  if (normalized.length === 0) {
    return {
      lines: [],
      tables: [],
      rows: [],
      rotationDeg,
      medianLineHeight,
      lineConfidences: [],
    };
  }
  const medianChar = median(normalized.map(charWidth)) || 8;
  const gapThreshold = Math.max(medianChar * 3, medianLineHeight * 1.2);
  const visualRows = buildRows(normalized);
  const rows = visualRows.map(row => segmentRow(row, gapThreshold));

  const output: string[] = [];
  const confidences: (number | null)[] = [];
  const consumed = new Set<LayoutSegment>();
  const tables: LayoutTable[] = [];
  let inTable = false;
  let tableRowHasNumber = false;
  let columns: TableColumns | null = null;
  let table: LayoutTable | null = null;
  // Output line index of the last table row, for wrapped text.
  let tableRowLine = -1;

  for (let rowIndex = 0; rowIndex < rows.length; rowIndex += 1) {
    const row = rows[rowIndex];
    const rowText = row.map(segment => segment.text).join('  ');

    if (!inTable && looksLikeTableHeader(rowText)) {
      inTable = true;
      tableRowHasNumber = true;
      output.push(rowText);
      confidences.push(minConfidence(row.map(segment => segment.confidence)));
      const body: LayoutLine[] = [];
      for (let next = rowIndex + 1; next < visualRows.length; next += 1) {
        if (TABLE_END.test(rows[next].map(segment => segment.text).join('  '))) {
          break;
        }
        body.push(...visualRows[next]);
      }
      columns =
        visualRows[rowIndex].length >= 2 ? tableColumns(visualRows[rowIndex], body) : null;
      table = columns !== null ? { header: columns.header.map(line => line.text), rows: [] } : null;
      if (table !== null) {
        tables.push(table);
      }
      tableRowLine = -1;
      continue;
    }
    if (inTable) {
      if (TABLE_END.test(rowText)) {
        inTable = false;
        columns = null;
        table = null;
      } else if (columns !== null && table !== null) {
        const cells = tableCells(visualRows[rowIndex], columns);
        const rowConfidence = minConfidence(row.map(segment => segment.confidence));
        const previousCells = table.rows[table.rows.length - 1];
        if (previousCells !== undefined && tableRowLine >= 0 && isContinuation(cells, columns)) {
          cells.forEach((cell, index) => {
            if (cell) {
              previousCells[index] = previousCells[index] ? `${previousCells[index]} ${cell}` : cell;
            }
          });
          output[tableRowLine] = cellsText(previousCells);
          confidences[tableRowLine] = minConfidence([confidences[tableRowLine], rowConfidence]);
          continue;
        }
        table.rows.push(cells);
        output.push(cellsText(cells));
        confidences.push(rowConfidence);
        tableRowLine = output.length - 1;
        continue;
      } else {
        const hasNumber = /\d/.test(rowText);
        const previous = output.length - 1;
        // A row with no digits right after a priced row is wrapped text.
        if (!hasNumber && tableRowHasNumber && previous >= 0 && output.length > 0) {
          output[previous] = `${output[previous]} ${rowText}`;
          confidences[previous] = minConfidence([
            confidences[previous],
            ...row.map(segment => segment.confidence),
          ]);
          continue;
        }
        tableRowHasNumber = hasNumber;
        output.push(rowText);
        confidences.push(minConfidence(row.map(segment => segment.confidence)));
        continue;
      }
    }

    for (let segIndex = 0; segIndex < row.length; segIndex += 1) {
      const segment = row[segIndex];
      if (consumed.has(segment)) {
        continue;
      }
      if (isLabelOnly(segment.text)) {
        // Value to the right, in the same row.
        const right = row[segIndex + 1];
        if (right && !consumed.has(right) && !isLabelOnly(right.text)) {
          consumed.add(right);
          output.push(joinLabel(segment.text, right.text));
          confidences.push(minConfidence([segment.confidence, right.confidence]));
          continue;
        }
        // Value below, in the same column, within the next two rows.
        let below: LayoutSegment | null = null;
        for (
          let next = rowIndex + 1;
          next < Math.min(rows.length, rowIndex + 3) && below === null;
          next += 1
        ) {
          for (const candidate of rows[next]) {
            if (
              !consumed.has(candidate) &&
              !isLabelOnly(candidate.text) &&
              // A "Label: value" line below is its own field.
              !/^[A-Za-z][A-Za-z ./#&'()-]{1,30}:\s*\S/.test(candidate.text) &&
              horizontalOverlap(segment, candidate) >= 0.3
            ) {
              below = candidate;
              break;
            }
          }
        }
        if (below !== null) {
          consumed.add(below);
          output.push(joinLabel(segment.text, below.text));
          confidences.push(minConfidence([segment.confidence, below.confidence]));
          continue;
        }
      }
      output.push(segment.text);
      confidences.push(segment.confidence);
    }
  }

  return {
    lines: output,
    tables,
    rows,
    rotationDeg,
    medianLineHeight,
    lineConfidences: confidences,
  };
}
