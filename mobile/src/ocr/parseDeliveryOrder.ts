import { OCR_MAX_OTHER_LINES } from './config';
import type { LayoutTable } from './layout';
import type {
  ExtractedDocument,
  ExtractedField,
  ExtractedMaterial,
} from './types';

export interface DeliveryOrderParseInput {
  /** ML Kit's plain text. Kept as rawText for verification. */
  text: string;
  /**
   * Logical lines rebuilt from ML Kit line positions (see ocr/layout.ts).
   * When present, fields are read from these lines instead of `text`.
   */
  layoutLines?: string[];
  /** Materials tables read by column (see ocr/layout.ts). */
  layoutTables?: LayoutTable[];
}

const CORE_FIELD_KEYS = [
  'doNumber',
  'supplierName',
  'deliveryDate',
  'poReference',
  'projectOrLocation',
  'remarks',
  'receivingAcknowledgement',
] as const;

type CoreFieldKey = (typeof CORE_FIELD_KEYS)[number];

function clamp01(value: number): number {
  return Math.min(1, Math.max(0, value));
}

function collapse(value: string): string {
  return value.replace(/\s+/g, ' ').trim();
}

function cleanValue(value: string): string {
  return collapse(value)
    .replace(/^[\s:;#\-–—|]+/, '')
    .replace(/[\s|]+$/, '')
    .trim();
}

function isInformative(value: string): boolean {
  return /[A-Za-z0-9]/.test(value);
}

function isPlaceholder(value: string): boolean {
  return !/[A-Za-z0-9]/.test(value);
}

function toField<T>(
  value: T | null,
  confidence: number,
  evidence: string[] = [],
): ExtractedField<T> {
  const safeConfidence = value === null ? 0 : clamp01(confidence);
  return {
    value,
    confidence: safeConfidence,
    needsReview: value !== null && safeConfidence < 0.75,
    evidence,
  };
}

interface RawMatch {
  value: string | null;
  confidence: number;
  evidence: string[];
  consumed: number[];
}

function emptyMatch(): RawMatch {
  return { value: null, confidence: 0, evidence: [], consumed: [] };
}

const DATE_TOKEN_PATTERN =
  /^\d{1,4}[./-]\d{1,2}[./-]\d{1,4}$/;

function extractIdentifier(text: string): string | null {
  if (!text) {
    return null;
  }
  const tokens = text.match(/[A-Za-z0-9][A-Za-z0-9./-]*/g) ?? [];
  for (const rawToken of tokens) {
    const token = rawToken.replace(/[.,;:]+$/, '');
    if (token.length < 2 || !/\d/.test(token)) {
      continue;
    }
    if (DATE_TOKEN_PATTERN.test(token)) {
      continue;
    }
    if (/^(?:no|number|ref|reference|date)$/i.test(token)) {
      continue;
    }
    if (/^\d{1,2}\.\d{1,2}$/.test(token)) {
      continue;
    }
    return token;
  }
  return null;
}

/** A line that starts a new labelled field. Used to stop multi-line values. */
const FIELD_LABEL_PATTERN =
  /\b(?:supplier|vendor|seller|delivery\s*(?:date|order|note)|date\s*of\s*delivery|date|d\.?o\.?|p\.?o\.?|purchase\s*order|order\s*(?:no|number|date|ref)|project|job\s*site|site|location|deliver\s*to|delivery\s*address|ship\s*to|address|remarks?|notes?|comments?|received\s*by|signature|prepared\s*by|checked\s*by|approved\s*by|total|subtotal|gst|tax|page\s*\d)\b/i;

function isNextLineFieldLabel(line: string): boolean {
  if (
    /^(?:delivery\s*date|date\s*of\s*delivery|date|supplier|vendor|project|site|location|deliver\s*to|ship\s*to|address|remarks?|notes?|received\s*by|signature|page)\b/i.test(
      line,
    )
  ) {
    return true;
  }
  return /\b(?:delivery\s*date|purchase\s*order|order\s*(?:no|number|date)|delivery\s*(?:order|note)|do\s*no|po\s*no)\s*[:-]/i.test(
    line,
  );
}

function extractIdentifierField(
  lines: string[],
  used: Set<number>,
  patterns: RegExp[],
): RawMatch {
  let emptyLabel: RawMatch | null = null;
  for (let index = 0; index < lines.length; index += 1) {
    if (used.has(index)) {
      continue;
    }
    const line = lines[index];
    for (const pattern of patterns) {
      const match = pattern.exec(line);
      if (!match) {
        continue;
      }
      const rest = cleanValue(line.slice(match.index + match[0].length));
      // Skip "PO Date: ..." style lines for number fields.
      if (/^date\b/i.test(rest)) {
        continue;
      }
      const token = extractIdentifier(rest);
      if (token) {
        return {
          value: token,
          confidence: 0.9,
          evidence: [line],
          consumed: [index],
        };
      }
      const nextIndex = index + 1;
      if (nextIndex < lines.length && !used.has(nextIndex)) {
        const nextLine = lines[nextIndex];
        if (!/^date\b/i.test(nextLine) && !isNextLineFieldLabel(nextLine)) {
          const nextToken = extractIdentifier(nextLine);
          if (nextToken) {
            return {
              value: nextToken,
              confidence: 0.62,
              evidence: [line, nextLine],
              consumed: [index, nextIndex],
            };
          }
        }
      }
      if (emptyLabel === null) {
        emptyLabel = {
          value: null,
          confidence: 0,
          evidence: [line],
          consumed: [index],
        };
      }
    }
  }
  return emptyLabel ?? emptyMatch();
}

const DO_PATTERNS = [
  /\b(?:delivery\s*order|delivery\s*note)\s*(?:no\.?|number|#)?\b/i,
  /\b(?:D\/O|DN|D\.N\.)\s*(?:no\.?|number|#)?\s*[:#-]/i,
  /\b(?:ticket|docket)\s*(?:no\.?|number|#)\s*[:#-]?/i,
  /\bD\.?\s?O\.?\s*(?:no\.?|number|#)\b/i,
  /(?:^|[^\w-])DO\b(?=\s*[:#]\s*\S*\d|\s+[A-Za-z0-9/-]*\d)/,
  /(?:^|[^\w-])DO\s*[:#]/,
];

const PO_PATTERNS = [
  /\bpurchase\s*order\s*(?:no\.?|number|#|ref\.?|reference)?\b/i,
  /\b(?:cust(?:omer)?\.?\s*(?:po|p\/o|order)|P\/O)\s*(?:no\.?|number|#|ref\.?)?\s*[:#-]?/i,
  /\byour\s*(?:ref(?:erence)?|order)\s*(?:no\.?|#)?\s*[:#-]?/i,
  /\bP\.?\s?O\.?\s*(?:no\.?|number|#|ref\.?|reference)\b/i,
  /(?:^|[^\w-])PO\b(?=\s*[:#]\s*\S*\d|\s+[A-Za-z0-9/-]*\d)/,
  /\border\s*(?:no\.?|number|ref\.?|reference)\b/i,
  /\bour\s*order\b/i,
];

const SUPPLIER_PATTERNS = [
  /\b(?:supplier|vendor|seller|sold\s*by|issued\s*by|supplied\s*by)\s*(?:name)?\s*[:-]?/i,
  /^\s*(?:from|company)\s*[:-]/i,
];

function isSupplierValue(value: string): boolean {
  if (!/[A-Za-z]{2,}/.test(value)) {
    return false;
  }
  if (value.length > 120) {
    return false;
  }
  return !/\b(?:delivery\s*(?:order|note)|purchase\s*order|invoice|quotation|date|page\s*\d|do\s*no|po\s*no)\b/i.test(
    value,
  );
}

function extractSupplier(lines: string[], used: Set<number>): RawMatch {
  const found = extractLabeledText(lines, used, SUPPLIER_PATTERNS, isSupplierValue, 1);
  if (found.value !== null) {
    return found;
  }
  // Header fallback: the first line of a delivery order is often the
  // supplier's company name. Keep it as a low-confidence candidate.
  const headerIndexes = Math.min(lines.length, 4);
  for (let index = 0; index < headerIndexes; index += 1) {
    if (used.has(index)) {
      continue;
    }
    const line = lines[index];
    if (
      line.length < 3 ||
      line.length > 90 ||
      !isSupplierValue(line) ||
      isNextLineFieldLabel(line) ||
      /\b(?:tiong\s*seng|deliver\s*to|bill\s*to|ship\s*to)\b/i.test(line) ||
      /@|https?:\/\/|\b(?:tel|fax|phone)\b/i.test(line)
    ) {
      continue;
    }
    const hasCompanySuffix =
      /\b(?:pte\.?\s*ltd|sdn\.?\s*bhd|bhd|co\.?,?\s*ltd|ltd|llc|inc|trading|supplies|supply|hardware|enterprise|construction|building|materials?)\b/i.test(
        line,
      );
    if (!hasCompanySuffix) {
      // Do not guess a supplier from an arbitrary first line.
      continue;
    }
    return {
      value: line,
      confidence: 0.6,
      evidence: [line],
      consumed: [index],
    };
  }
  return found;
}

function extractLabeledText(
  lines: string[],
  used: Set<number>,
  patterns: RegExp[],
  validator: (value: string) => boolean,
  maxNextLines: number,
): RawMatch {
  let emptyLabel: RawMatch | null = null;
  for (let index = 0; index < lines.length; index += 1) {
    if (used.has(index)) {
      continue;
    }
    const line = lines[index];
    for (const pattern of patterns) {
      const match = pattern.exec(line);
      if (!match) {
        continue;
      }
      const rest = cleanValue(line.slice(match.index + match[0].length));
      if (isInformative(rest) && !isPlaceholder(rest) && validator(rest)) {
        return {
          value: rest,
          confidence: 0.88,
          evidence: [line],
          consumed: [index],
        };
      }
      const parts: string[] = [];
      const consumed = [index];
      for (let offset = 1; offset <= maxNextLines; offset += 1) {
        const nextIndex = index + offset;
        if (nextIndex >= lines.length || used.has(nextIndex)) {
          break;
        }
        const nextLine = lines[nextIndex];
        if (
          !isInformative(nextLine) ||
          isPlaceholder(nextLine) ||
          isNextLineFieldLabel(nextLine) ||
          !validator(nextLine)
        ) {
          break;
        }
        parts.push(nextLine);
        consumed.push(nextIndex);
      }
      if (parts.length > 0) {
        return {
          value: collapse(parts.join(', ')),
          confidence: 0.64,
          evidence: [line, ...parts],
          consumed,
        };
      }
      if (emptyLabel === null) {
        emptyLabel = {
          value: null,
          confidence: 0,
          evidence: [line],
          consumed: [index],
        };
      }
    }
  }
  return emptyLabel ?? emptyMatch();
}

const MONTHS: Record<string, number> = {
  jan: 1,
  feb: 2,
  mar: 3,
  apr: 4,
  may: 5,
  jun: 6,
  jul: 7,
  aug: 8,
  sep: 9,
  oct: 10,
  nov: 11,
  dec: 12,
};

function expandYear(year: number): number {
  if (year >= 100) {
    return year;
  }
  return year < 70 ? 2000 + year : 1900 + year;
}

function isValidDateParts(year: number, month: number, day: number): boolean {
  if (year < 1990 || year > 2100 || month < 1 || month > 12 || day < 1) {
    return false;
  }
  const isLeap = (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
  const days = [31, isLeap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  return day <= days[month - 1];
}

function makeIsoDate(year: number, month: number, day: number): string | null {
  if (!isValidDateParts(year, month, day)) {
    return null;
  }
  return `${String(year).padStart(4, '0')}-${String(month).padStart(
    2,
    '0',
  )}-${String(day).padStart(2, '0')}`;
}

function findDateInLine(
  line: string,
): { iso: string; raw: string } | null {
  const isoMatch = line.match(/\b(\d{4})[./-](\d{1,2})[./-](\d{1,2})\b/);
  if (isoMatch) {
    const iso = makeIsoDate(
      Number(isoMatch[1]),
      Number(isoMatch[2]),
      Number(isoMatch[3]),
    );
    if (iso) {
      return { iso, raw: isoMatch[0] };
    }
  }

  const numericMatch = line.match(
    /\b(\d{1,2})[./-](\d{1,2})[./-](\d{2,4})\b/,
  );
  if (numericMatch) {
    const first = Number(numericMatch[1]);
    const second = Number(numericMatch[2]);
    const year = expandYear(Number(numericMatch[3]));
    // Default to day/month (common in Singapore). Swap if the second number
    // cannot be a month, which means the text used month/day.
    const day = second > 12 && first <= 12 ? second : first;
    const month = second > 12 && first <= 12 ? first : second;
    const iso = makeIsoDate(year, month, day);
    if (iso) {
      return { iso, raw: numericMatch[0] };
    }
  }

  const dayMonthName = line.match(
    /\b(\d{1,2})(?:st|nd|rd|th)?(?:\s+|\s*[-./]\s*)(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Sept|Oct|Nov|Dec)[a-z]*\.?,?(?:\s+|\s*[-./]\s*)(\d{4}|\d{2})\b/i,
  );
  if (dayMonthName) {
    const month = MONTHS[dayMonthName[2].slice(0, 3).toLowerCase()];
    const iso = makeIsoDate(
      expandYear(Number(dayMonthName[3])),
      month,
      Number(dayMonthName[1]),
    );
    if (iso) {
      return { iso, raw: dayMonthName[0] };
    }
  }

  const monthNameDay = line.match(
    /\b(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Sept|Oct|Nov|Dec)[a-z]*\.?\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+(\d{4})\b/i,
  );
  if (monthNameDay) {
    const month = MONTHS[monthNameDay[1].slice(0, 3).toLowerCase()];
    const iso = makeIsoDate(
      Number(monthNameDay[3]),
      month,
      Number(monthNameDay[2]),
    );
    if (iso) {
      return { iso, raw: monthNameDay[0] };
    }
  }

  return null;
}

const DELIVERY_DATE_PATTERNS = [
  /\b(?:delivery\s*date|date\s*of\s*delivery|delivered\s*on|delivery\s*on|date\s*delivered)\b/i,
];

function extractDateField(lines: string[], used: Set<number>): RawMatch {
  // 1. A delivery-specific label is the strongest signal.
  for (let index = 0; index < lines.length; index += 1) {
    if (used.has(index)) {
      continue;
    }
    const line = lines[index];
    for (const pattern of DELIVERY_DATE_PATTERNS) {
      const match = pattern.exec(line);
      if (!match) {
        continue;
      }
      const sameLine = findDateInLine(line);
      if (sameLine) {
        return {
          value: sameLine.iso,
          confidence: 0.88,
          evidence: [line],
          consumed: [index],
        };
      }
      const nextIndex = index + 1;
      if (nextIndex < lines.length && !used.has(nextIndex)) {
        const nextLine = lines[nextIndex];
        const nextDate = findDateInLine(nextLine);
        if (nextDate && !/\b(?:po|p\.?o\.?|order|invoice)\s*date\b/i.test(nextLine)) {
          return {
            value: nextDate.iso,
            confidence: 0.64,
            evidence: [line, nextLine],
            consumed: [index, nextIndex],
          };
        }
      }
    }
  }

  // 2. Any other "date" label. PO/order/invoice dates are weaker candidates.
  for (let index = 0; index < lines.length; index += 1) {
    if (used.has(index)) {
      continue;
    }
    const line = lines[index];
    if (!/\bdate\b/i.test(line)) {
      continue;
    }
    const isOtherDate = /\b(?:po|p\.?o\.?|purchase\s*order|order|invoice|quotation|quote)\s*date\b/i.test(
      line,
    );
    const sameLine = findDateInLine(line);
    if (sameLine) {
      return {
        value: sameLine.iso,
        confidence: isOtherDate ? 0.52 : 0.78,
        evidence: [line],
        consumed: [index],
      };
    }
    const nextIndex = index + 1;
    if (nextIndex < lines.length && !used.has(nextIndex)) {
      const nextLine = lines[nextIndex];
      const nextDate = findDateInLine(nextLine);
      if (nextDate) {
        return {
          value: nextDate.iso,
          confidence: isOtherDate ? 0.45 : 0.6,
          evidence: [line, nextLine],
          consumed: [index, nextIndex],
        };
      }
    }
  }

  // 3. Last resort: the first date near the top of the page.
  const headerLimit = Math.min(lines.length, 8);
  for (let index = 0; index < headerLimit; index += 1) {
    if (used.has(index)) {
      continue;
    }
    const date = findDateInLine(lines[index]);
    if (date) {
      return {
        value: date.iso,
        confidence: 0.42,
        evidence: [lines[index]],
        consumed: [index],
      };
    }
  }
  return emptyMatch();
}

const PROJECT_PATTERNS = [
  /\b(?:project\s*name|job\s*site|site\s*name|delivery\s*location|delivery\s*address|shipping\s*address)\s*(?:name)?\s*[:-]?/i,
  /\b(?:project|site|location|address|job|consignee)\s*[:-]/i,
  /^\s*(?:deliver\s*to|ship\s*to)\b\s*[:-]?/i,
];

function isLocationValue(value: string): boolean {
  if (!/[A-Za-z]{2,}/.test(value) || value.length > 160) {
    return false;
  }
  return !/\b(?:delivery\s*order|purchase\s*order|invoice|remarks?|signature)\b/i.test(
    value,
  );
}

const REMARKS_REST_LABEL =
  /^(?:remarks?|notes?|total|subtotal|gst|tax|discount|received\b|signature|prepared|checked|approved|authori[sz]ed|supplier|vendor|purchase\s*order|delivery\s*(?:date|order|note)|do\s*no|po\s*no|page\s*\d)\b/i;

function extractRemarks(lines: string[], used: Set<number>): RawMatch {
  const pattern = /\b(?:remarks?|notes?|comments?|special\s*instructions?)\s*[:-]?/i;
  let emptyLabel: RawMatch | null = null;
  for (let index = 0; index < lines.length; index += 1) {
    if (used.has(index)) {
      continue;
    }
    const line = lines[index];
    const match = pattern.exec(line);
    if (!match) {
      continue;
    }
    const rest = cleanValue(line.slice(match.index + match[0].length));
    const isEmptyRemark = /^(?:none|nil|n\/a|na|-+)$/i.test(rest);
    if (isEmptyRemark) {
      if (emptyLabel === null) {
        emptyLabel = {
          value: null,
          confidence: 0,
          evidence: [line],
          consumed: [index],
        };
      }
      continue;
    }
    if (
      isInformative(rest) &&
      !isPlaceholder(rest) &&
      !REMARKS_REST_LABEL.test(rest)
    ) {
      return {
        value: rest,
        confidence: 0.86,
        evidence: [line],
        consumed: [index],
      };
    }
    const parts: string[] = [];
    const consumed = [index];
    const stopPattern =
      /\b(?:total|subtotal|gst|tax|discount|received|signature|signed|prepared|checked|approved|authori[sz]ed|page\s*\d|supplier|vendor|purchase\s*order|delivery\s*(?:order|date)|p\.?o\.?\s*no|d\.?o\.?\s*no)\b/i;
    for (let offset = 1; offset <= 3; offset += 1) {
      const nextIndex = index + offset;
      if (nextIndex >= lines.length || used.has(nextIndex)) {
        break;
      }
      const nextLine = lines[nextIndex];
      if (
        !isInformative(nextLine) ||
        isPlaceholder(nextLine) ||
        stopPattern.test(nextLine) ||
        isNextLineFieldLabel(nextLine)
      ) {
        break;
      }
      parts.push(nextLine);
      consumed.push(nextIndex);
    }
    if (parts.length > 0) {
      return {
        value: collapse(parts.join(' ')),
        confidence: 0.62,
        evidence: [line, ...parts],
        consumed,
      };
    }
    if (emptyLabel === null) {
      emptyLabel = {
        value: null,
        confidence: 0,
        evidence: [line],
        consumed: [index],
      };
    }
  }
  return emptyLabel ?? emptyMatch();
}

function extractAcknowledgement(lines: string[], used: Set<number>): RawMatch {
  const goodOrderPattern =
    /\breceived\s+in\s+good\s+order(?:\s+and\s+condition)?\b/i;
  for (let index = 0; index < lines.length; index += 1) {
    if (used.has(index)) {
      continue;
    }
    const match = goodOrderPattern.exec(lines[index]);
    if (match) {
      return {
        value: collapse(match[0]),
        confidence: 0.85,
        evidence: [lines[index]],
        consumed: [index],
      };
    }
  }

  const labelPattern =
    /\b(?:received\s*by|received\s*from|goods\s*received\s*by|received\s+(?:and\s+)?checked\s*by|acknowledge(?:d|ment)?\s*(?:by|received)?|signature)\s*[:-]?/i;
  let emptyLabel: RawMatch | null = null;
  for (let index = 0; index < lines.length; index += 1) {
    if (used.has(index)) {
      continue;
    }
    const line = lines[index];
    const match = labelPattern.exec(line);
    if (!match) {
      continue;
    }
    const rest = cleanValue(line.slice(match.index + match[0].length));
    if (isInformative(rest) && !isPlaceholder(rest) && !FIELD_LABEL_PATTERN.test(rest)) {
      return {
        value: rest,
        confidence: 0.82,
        evidence: [line],
        consumed: [index],
      };
    }
    const nextIndex = index + 1;
    if (nextIndex < lines.length && !used.has(nextIndex)) {
      const nextLine = lines[nextIndex];
      if (
        /[A-Za-z]{2,}/.test(nextLine) &&
        !isPlaceholder(nextLine) &&
        !isNextLineFieldLabel(nextLine)
      ) {
        return {
          value: nextLine,
          confidence: 0.55,
          evidence: [line, nextLine],
          consumed: [index, nextIndex],
        };
      }
    }
    if (emptyLabel === null) {
      emptyLabel = {
        value: null,
        confidence: 0,
        evidence: [line],
        consumed: [index],
      };
    }
  }
  return emptyLabel ?? emptyMatch();
}

// ---------------------------------------------------------------------------
// Materials
// ---------------------------------------------------------------------------

const UNIT_WORDS =
  'pcs?|pieces?|units?|nos?|ea|each|bags?|box|boxes|rolls?|sheets?|shts?|lens?|lgths?|pkts?|btls?|bottles?|pairs?|sets?|bundles?|packs?|packets?|dozen|dzn|kg|tons?|tonnes?|m2|m3|sqm|cum|lm|litres?|ltrs?|l|lengths?|bars?|coils?|pails?|drums?|sacks?|tins?|tubes?|cartons?|ctn|m';

const QTY_UNIT_PATTERN = new RegExp(
  `(?:^|[^A-Za-z0-9.])(\\d{1,3}(?:,\\d{3})*(?:\\.\\d+)?|\\d+(?:\\.\\d+)?)\\s+(${UNIT_WORDS})(?![A-Za-z0-9])\\.?`,
  'i',
);

const UNIT_TOKEN_PATTERN = new RegExp(`^(?:${UNIT_WORDS})\\.?$`, 'i');

const UNIT_ALIASES: Record<string, string> = {
  pc: 'pcs',
  pcs: 'pcs',
  piece: 'pcs',
  pieces: 'pcs',
  unit: 'units',
  units: 'units',
  no: 'nos',
  nos: 'nos',
  ea: 'ea',
  each: 'ea',
  bag: 'bags',
  bags: 'bags',
  box: 'boxes',
  boxes: 'boxes',
  roll: 'rolls',
  rolls: 'rolls',
  sheet: 'sheets',
  sheets: 'sheets',
  pair: 'pairs',
  pairs: 'pairs',
  set: 'sets',
  sets: 'sets',
  bundle: 'bundles',
  bundles: 'bundles',
  pack: 'packs',
  packs: 'packs',
  packet: 'packets',
  packets: 'packets',
  len: 'lengths',
  lens: 'lengths',
  lgth: 'lengths',
  lgths: 'lengths',
  sht: 'sheets',
  shts: 'sheets',
  pkt: 'packets',
  pkts: 'packets',
  btl: 'bottles',
  btls: 'bottles',
  bottle: 'bottles',
  bottles: 'bottles',
  length: 'lengths',
  lengths: 'lengths',
  bar: 'bars',
  bars: 'bars',
  coil: 'coils',
  coils: 'coils',
  pail: 'pails',
  pails: 'pails',
  drum: 'drums',
  drums: 'drums',
  sack: 'sacks',
  sacks: 'sacks',
  tin: 'tins',
  tins: 'tins',
  tube: 'tubes',
  tubes: 'tubes',
  carton: 'cartons',
  cartons: 'cartons',
  ctn: 'cartons',
  ton: 'tons',
  tons: 'tons',
  tonne: 'tonnes',
  tonnes: 'tonnes',
  litre: 'litres',
  litres: 'litres',
  ltr: 'litres',
  ltrs: 'litres',
  l: 'l',
  m: 'm',
  m2: 'm2',
  m3: 'm3',
  sqm: 'm2',
  cum: 'm3',
  lm: 'lm',
  kg: 'kg',
  dozen: 'dozen',
  dzn: 'dozen',
};

export function normalizeUnit(raw: string): string {
  const key = raw.toLowerCase().replace(/\.+$/, '');
  return UNIT_ALIASES[key] ?? key;
}

function looksLikeMaterialHeader(line: string): boolean {
  const lower = line.toLowerCase();
  let score = 0;
  if (/\b(?:description|particulars|items?|materials?|products?)\b/.test(lower)) {
    score += 1;
  }
  if (/\b(?:qty|quantity)\b/.test(lower)) {
    score += 1;
  }
  if (/\b(?:uom|unit)\b/.test(lower)) {
    score += 1;
  }
  if (
    /\b(?:code|item\s*code|material\s*code|part\s*(?:no|number)|catalog(?:ue)?|model|spec(?:ification)?s?|drawing)\b/.test(
      lower,
    )
  ) {
    score += 1;
  }
  return score >= 2;
}

const MATERIAL_STOP_PATTERN =
  /\b(?:remarks?|notes?|comments?|total|subtotal|gst|tax|discount|grand\s*total|received\s*by|goods\s*received|signature|signed\s*by|prepared\s*by|checked\s*by|approved\s*by|authori[sz]ed\s*by|delivery\s*date|purchase\s*order|delivery\s*(?:order|note)|do\s*no|po\s*no|page\s*\d)\b/i;

function isNonMaterialLine(line: string): boolean {
  if (!/[A-Za-z]{2,}/.test(line)) {
    return true;
  }
  if (/^page\s+\d+/i.test(line) || /^continued\b/i.test(line)) {
    return true;
  }
  if (/^[\s\-_=|*#.]+$/.test(line)) {
    return true;
  }
  return false;
}

function normalizeQty(qtyText: string): number | null {
  const value = Number(qtyText.replace(/,/g, ''));
  return Number.isFinite(value) ? value : null;
}

function isNumericToken(token: string): boolean {
  return /^\d{1,3}(?:,\d{3})*(?:\.\d+)?$/.test(token) || /^\d+(?:\.\d+)?$/.test(token);
}

function isCodeLikeToken(token: string): boolean {
  if (token.length < 3 || token.length > 28) {
    return false;
  }
  if (!/[A-Za-z]/.test(token) || !/\d/.test(token)) {
    return false;
  }
  if (DATE_TOKEN_PATTERN.test(token)) {
    return false;
  }
  // Package measurements such as 50KG, 20MM, 4M are descriptions, not codes.
  if (/^\d+(?:\.\d+)?(?:kg|g|mm|cm|m|m2|m3|l|ml|pcs)$/i.test(token)) {
    return false;
  }
  return /^[A-Za-z0-9][A-Za-z0-9./-]*$/.test(token);
}

const QTY_LINE_STOP =
  /\b(?:supplier|vendor|delivery\s*date|date\s*of\s*delivery|purchase\s*order|delivery\s*(?:order|note)|do\s*no|po\s*no|remarks?|notes?|address|tel|fax|phone|email|invoice|page\s*\d)\b/i;

function parseMaterialLine(
  rawLine: string,
  inTable: boolean,
): ExtractedMaterial | null {
  const line = collapse(rawLine);
  if (line.length < 3 || isNonMaterialLine(line)) {
    return null;
  }
  if (!inTable && QTY_LINE_STOP.test(line)) {
    return null;
  }

  const qtyMatch = line.match(QTY_UNIT_PATTERN);
  let quantityText: string | null = null;
  let quantity: number | null = null;
  let unit: string | null = null;
  let stripped = line;

  if (qtyMatch) {
    quantityText = qtyMatch[1];
    quantity = normalizeQty(qtyMatch[1]);
    unit = normalizeUnit(qtyMatch[2]);
    stripped = line.replace(qtyMatch[0], ' ');
  } else {
    // Token fallback: a unit word next to a number, for example "20BAGS"
    // split by OCR or "20 bags" matched late.
    const tokens = line.split(/\s+/);
    for (let index = 0; index < tokens.length; index += 1) {
      const token = tokens[index].replace(/[.,;:]+$/, '');
      if (!UNIT_TOKEN_PATTERN.test(token)) {
        continue;
      }
      const previous = index > 0 ? tokens[index - 1].replace(/[.,;:]+$/, '') : '';
      const next = index + 1 < tokens.length ? tokens[index + 1].replace(/[.,;:]+$/, '') : '';
      if (previous && isNumericToken(previous)) {
        quantityText = previous;
        quantity = normalizeQty(previous);
        unit = normalizeUnit(token);
        stripped = line.replace(previous, ' ').replace(token, ' ');
        break;
      }
      if (next && isNumericToken(next)) {
        quantityText = next;
        quantity = normalizeQty(next);
        unit = normalizeUnit(token);
        stripped = line.replace(token, ' ').replace(next, ' ');
        break;
      }
    }
  }

  if (!inTable && (quantity === null || unit === null)) {
    // Outside a detected table, require a quantity and a unit.
    return null;
  }

  const tokens = stripped.split(/\s+/).filter(Boolean);
  let startIndex = 0;
  // Drop a leading table row number when the row looks like a table line.
  if (
    inTable &&
    tokens.length >= 4 &&
    /^\d{1,3}[.)]?$/.test(tokens[0]) &&
    Number(tokens[0].replace(/[.)]/g, '')) <= 99
  ) {
    startIndex = 1;
  }
  const workingTokens = tokens.slice(startIndex).map(token =>
    token.replace(/^[|:;]+|[|:;]+$/g, ''),
  );

  const codeTokens: string[] = [];
  const descriptionTokens: string[] = [];
  for (const rawToken of workingTokens) {
    const token = rawToken.replace(/[.,;:]+$/, '');
    if (!token || /^[–—=_|*#-]+$/.test(token)) {
      continue;
    }
    if (isNumericToken(token)) {
      if (inTable || /[.,]/.test(token)) {
        continue;
      }
      // Keep free-form grade or size numbers such as "grade 30".
      descriptionTokens.push(token);
      continue;
    }
    if (UNIT_TOKEN_PATTERN.test(token)) {
      continue;
    }
    if (isCodeLikeToken(token)) {
      codeTokens.push(token);
      continue;
    }
    // Skip OCR noise that is only punctuation or a stray symbol.
    if (!/[A-Za-z0-9]/.test(token)) {
      continue;
    }
    descriptionTokens.push(token);
  }

  const description = collapse(descriptionTokens.join(' '));
  const descriptionValid = /[A-Za-z]{2,}/.test(description);
  const code = codeTokens[0] ?? null;
  let specification: string | null = codeTokens[1] ?? null;
  const specKeywordMatch = line.match(
    /\b(?:spec(?:ification)?|model|grade|type)\s*[:#-]?\s*([A-Za-z0-9][A-Za-z0-9./-]{1,24})/i,
  );
  if (specKeywordMatch) {
    const specValue = specKeywordMatch[1].replace(/[.,;:]+$/, '');
    if (specValue && specValue !== code) {
      specification = specValue;
    }
  }

  if (!descriptionValid && code === null) {
    return null;
  }
  if (quantity === null && unit === null && code === null) {
    return null;
  }
  if (!inTable) {
    if (quantity === null || unit === null) {
      return null;
    }
    if (!descriptionValid && code === null) {
      return null;
    }
  }

  let confidence: number;
  if (inTable) {
    if (quantity !== null && unit !== null && descriptionValid) {
      confidence = code !== null ? 0.9 : 0.85;
    } else if (descriptionValid && quantity !== null) {
      confidence = 0.64;
    } else if (descriptionValid && unit !== null) {
      confidence = 0.58;
    } else {
      confidence = 0.5;
    }
  } else {
    confidence = code !== null || descriptionValid ? 0.62 : 0.5;
  }
  confidence = clamp01(confidence);

  return {
    description: descriptionValid ? description : null,
    code,
    specification,
    quantity,
    quantityText,
    unit,
    rawText: line,
    confidence,
    needsReview: confidence < 0.75,
  };
}

interface TableRoles {
  description: number;
  code: number;
  quantity: number;
  unit: number;
  specification: number;
}

/** Map header cells to what each column holds; -1 when absent. */
function tableRoles(header: string[]): TableRoles {
  const find = (pattern: RegExp, skip: number[] = []) =>
    header.findIndex((cell, index) => !skip.includes(index) && pattern.test(cell));
  // "Qty Delivered" beats "Qty Ordered" when both are present.
  let quantity = find(/\b(?:qty|quantity|qnty)\b.*\b(?:deliver|supplied|sent)/i);
  if (quantity < 0) {
    quantity = find(/\b(?:qty|quantity|qnty)\b/i);
  }
  const unit = find(/\b(?:uom|unit|u\/m|units)\b/i, [quantity]);
  const code = find(
    /\b(?:code|part\s*(?:no|number)|sku|catalog(?:ue)?|model|item\s*(?:no|code))\b/i,
    [quantity, unit],
  );
  let description = find(
    /\b(?:description|particulars|materials?|products?|goods|details?)\b/i,
    [quantity, unit, code],
  );
  if (description < 0) {
    description = find(/^\s*items?\s*$/i, [quantity, unit, code]);
  }
  const specification = find(/\b(?:size|spec(?:ification)?s?|dimensions?|grade)\b/i, [
    quantity,
    unit,
    code,
    description,
  ]);
  return { description, code, quantity, unit, specification };
}

/** Undo common OCR digit confusions in a cell that should be a number. */
function fixDigits(cell: string): string {
  return cell.replace(/[A-Za-z0-9.,]+/g, token => {
    const digits = token.replace(/[^0-9]/g, '').length;
    if (digits === 0 || digits < token.replace(/[.,]/g, '').length / 2) {
      return token;
    }
    return token
      .replace(/[Oo]/g, '0')
      .replace(/[Il|]/g, '1')
      .replace(/S/g, '5')
      .replace(/B/g, '8');
  });
}

const DIGIT_LOOKALIKES: Record<string, string> = { O: '0', o: '0', I: '1', l: '1', S: '5', B: '8' };

/**
 * Fix digit look-alikes inside an item code, one dash- or slash-separated
 * part at a time: "SB-MI2" -> "SB-M12", "PVC-I1O" -> "PVC-110". A part is
 * changed only when it already holds a digit and everything after its first
 * character is a digit or a look-alike, so words such as "SAND" stay.
 */
export function fixCodeDigits(code: string): string {
  return code
    .split(/([-/])/)
    .map(part => {
      if (!/\d/.test(part) || part.length < 2) {
        return part;
      }
      const map = (text: string) => text.replace(/[OoIlSB]/g, ch => DIGIT_LOOKALIKES[ch]);
      if (/^[0-9OoIlSB]+$/.test(part)) {
        return map(part);
      }
      const tail = part.slice(1);
      return /^[0-9OoIlSB]+$/.test(tail) ? part[0] + map(tail) : part;
    })
    .join('');
}

function parseTableRow(
  cells: string[],
  roles: TableRoles,
): ExtractedMaterial | null {
  const cell = (index: number) => (index >= 0 ? collapse(cells[index] ?? '') : '');
  const description = cell(roles.description);
  const codeCell = cell(roles.code).split(' ')[0];
  let code: string | null = codeCell ? fixCodeDigits(codeCell) : null;
  const qtyCell = fixDigits(cell(roles.quantity));
  const qtyMatch = qtyCell.match(/\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?/);
  const quantityText = qtyMatch ? qtyMatch[0] : null;
  const quantity = quantityText !== null ? normalizeQty(quantityText) : null;

  let unit: string | null = null;
  const unitCell = cell(roles.unit).replace(/[.,;:]+$/, '');
  if (unitCell && /^[A-Za-z][A-Za-z0-9³²]{0,7}$/.test(unitCell)) {
    unit = normalizeUnit(unitCell.replace('³', '3').replace('²', '2'));
  } else {
    // "20 BAGS" in one quantity cell.
    const trailing = qtyCell.replace(quantityText ?? '', ' ').trim().split(/\s+/)[0] ?? '';
    if (trailing && UNIT_TOKEN_PATTERN.test(trailing)) {
      unit = normalizeUnit(trailing);
    }
  }

  const descriptionValid = /[A-Za-z]{2,}/.test(description);
  if (code === null && descriptionValid) {
    // Without a code column, a code-like first word of the description.
    const first = description.split(' ')[0];
    if (roles.code < 0 && isCodeLikeToken(first) && /[-/]/.test(first)) {
      code = first;
    }
  }
  if (!descriptionValid && code === null) {
    return null;
  }
  if (quantity === null && unit === null && code === null) {
    return null;
  }

  let confidence: number;
  if (quantity !== null && unit !== null && descriptionValid) {
    confidence = code !== null || roles.code < 0 ? 0.9 : 0.85;
  } else if (descriptionValid && quantity !== null) {
    confidence = 0.64;
  } else if (descriptionValid && unit !== null) {
    confidence = 0.58;
  } else {
    confidence = 0.5;
  }
  const rawText = cells.filter(Boolean).join('  ');
  return {
    description: descriptionValid ? description : null,
    code,
    specification: cell(roles.specification) || null,
    quantity,
    quantityText,
    unit,
    rawText,
    confidence,
    needsReview: confidence < 0.75,
  };
}

/** Materials from tables read by column, or null when no table fits. */
function parseTableMaterials(tables: LayoutTable[]): ExtractedMaterial[] | null {
  const materials: ExtractedMaterial[] = [];
  let usable = false;
  for (const table of tables) {
    const roles = tableRoles(table.header);
    if (roles.quantity < 0 || (roles.description < 0 && roles.code < 0)) {
      continue;
    }
    usable = true;
    for (const row of table.rows) {
      const material = parseTableRow(row, roles);
      if (material !== null) {
        materials.push(material);
      }
    }
  }
  return usable ? materials : null;
}

/**
 * When the layout step read a usable table by column, mark the table's
 * lines as used and return its materials. Returns null otherwise.
 */
function reserveTableLines(
  lines: string[],
  used: Set<number>,
  tables: LayoutTable[],
): ExtractedMaterial[] | null {
  const materials = tables.length > 0 ? parseTableMaterials(tables) : null;
  if (materials === null) {
    return null;
  }
  const headerIndex = lines.findIndex(line => looksLikeMaterialHeader(line));
  if (headerIndex < 0) {
    return null;
  }
  used.add(headerIndex);
  for (let index = headerIndex + 1; index < lines.length; index += 1) {
    if (MATERIAL_STOP_PATTERN.test(lines[index])) {
      break;
    }
    used.add(index);
  }
  return materials;
}

function parseMaterials(
  lines: string[],
  used: Set<number>,
): { materials: ExtractedMaterial[]; consumed: number[] } {
  const materials: ExtractedMaterial[] = [];
  const consumed = new Set<number>();
  const seen = new Set<string>();

  const add = (material: ExtractedMaterial | null, index: number) => {
    if (material === null) {
      return;
    }
    const key = material.rawText.toLowerCase().replace(/\s+/g, ' ');
    if (seen.has(key)) {
      return;
    }
    seen.add(key);
    materials.push(material);
    consumed.add(index);
  };

  let headerIndex = -1;
  for (let index = 0; index < lines.length; index += 1) {
    if (!used.has(index) && looksLikeMaterialHeader(lines[index])) {
      headerIndex = index;
      break;
    }
  }

  if (headerIndex >= 0) {
    used.add(headerIndex);
    consumed.add(headerIndex);
    for (let index = headerIndex + 1; index < lines.length; index += 1) {
      if (used.has(index)) {
        continue;
      }
      const line = lines[index];
      if (looksLikeMaterialHeader(line)) {
        used.add(index);
        consumed.add(index);
        continue;
      }
      if (MATERIAL_STOP_PATTERN.test(line)) {
        break;
      }
      if (isNonMaterialLine(line)) {
        continue;
      }
      add(parseMaterialLine(line, true), index);
    }
  }

  if (materials.length === 0) {
    // No table header, or the table was not parsed. Scan every remaining line
    // for a description with an explicit quantity and unit.
    for (let index = 0; index < lines.length; index += 1) {
      if (used.has(index) || consumed.has(index)) {
        continue;
      }
      const line = lines[index];
      if (looksLikeMaterialHeader(line) || MATERIAL_STOP_PATTERN.test(line)) {
        continue;
      }
      if (isNonMaterialLine(line)) {
        continue;
      }
      add(parseMaterialLine(line, false), index);
    }
  }

  return { materials, consumed: [...consumed] };
}

// ---------------------------------------------------------------------------
// Public parser
// ---------------------------------------------------------------------------

export function parseDeliveryOrder(
  input: DeliveryOrderParseInput,
): ExtractedDocument {
  const rawText = input.text ?? '';
  const sourceLines =
    input.layoutLines !== undefined && input.layoutLines.length > 0
      ? input.layoutLines
      : rawText.split(/\r?\n/);
  const lines = sourceLines
    .map(cleanValue)
    .filter(line => line.length > 0);

  const used = new Set<number>();
  const markUsed = (match: RawMatch) => {
    for (const index of match.consumed) {
      used.add(index);
    }
  };

  // Table rows never hold header fields. Reserve them first, so a "Remarks"
  // column header cannot pull material rows into the remarks field.
  const table = reserveTableLines(lines, used, input.layoutTables ?? []);

  const doMatch = extractIdentifierField(lines, used, DO_PATTERNS);
  markUsed(doMatch);

  const poMatch = extractIdentifierField(lines, used, PO_PATTERNS);
  markUsed(poMatch);

  const dateMatch = extractDateField(lines, used);
  markUsed(dateMatch);

  const supplierMatch = extractSupplier(lines, used);
  markUsed(supplierMatch);

  const projectMatch = extractLabeledText(
    lines,
    used,
    PROJECT_PATTERNS,
    isLocationValue,
    2,
  );
  markUsed(projectMatch);

  const remarksMatch = extractRemarks(lines, used);
  markUsed(remarksMatch);

  const ackMatch = extractAcknowledgement(lines, used);
  markUsed(ackMatch);

  let materials: ExtractedMaterial[];
  if (table !== null) {
    materials = table;
  } else {
    const parsed = parseMaterials(lines, used);
    materials = parsed.materials;
    for (const index of parsed.consumed) {
      used.add(index);
    }
  }

  const fields: ExtractedDocument['fields'] = {
    doNumber: toField(doMatch.value, doMatch.confidence, doMatch.evidence),
    supplierName: toField(
      supplierMatch.value,
      supplierMatch.confidence,
      supplierMatch.evidence,
    ),
    deliveryDate: toField(
      dateMatch.value,
      dateMatch.confidence,
      dateMatch.evidence,
    ),
    poReference: toField(poMatch.value, poMatch.confidence, poMatch.evidence),
    projectOrLocation: toField(
      projectMatch.value,
      projectMatch.confidence,
      projectMatch.evidence,
    ),
    remarks: toField(
      remarksMatch.value,
      remarksMatch.confidence,
      remarksMatch.evidence,
    ),
    receivingAcknowledgement: toField(
      ackMatch.value,
      ackMatch.confidence,
      ackMatch.evidence,
    ),
  };

  const otherInformation: ExtractedField<string>[] = [];
  const seenOther = new Set<string>();
  for (let index = 0; index < lines.length; index += 1) {
    if (used.has(index) || otherInformation.length >= OCR_MAX_OTHER_LINES) {
      continue;
    }
    const line = lines[index];
    if (!/[A-Za-z]{3,}/.test(line)) {
      continue;
    }
    if (/^page\s+\d+/i.test(line) || /^continued\b/i.test(line)) {
      continue;
    }
    const key = line.toLowerCase();
    if (seenOther.has(key)) {
      continue;
    }
    seenOther.add(key);
    otherInformation.push(toField(line, 0.5, [line]));
  }

  const missingFields: string[] = [];
  const uncertainFields: string[] = [];
  for (const key of CORE_FIELD_KEYS) {
    const extracted = fields[key as CoreFieldKey];
    if (extracted.value === null) {
      missingFields.push(key);
    } else if (extracted.needsReview) {
      uncertainFields.push(key);
    }
  }
  if (materials.length === 0) {
    missingFields.push('materials');
  } else if (materials.some(material => material.needsReview)) {
    uncertainFields.push('materials');
  }

  return {
    schemaVersion: 1,
    fields,
    materials,
    otherInformation,
    missingFields,
    uncertainFields,
    rawText,
  };
}
