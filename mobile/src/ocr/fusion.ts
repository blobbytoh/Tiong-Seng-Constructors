import type { LayoutSource, LayoutSourceLine } from './layout';

/**
 * Merges two OCR readings of the same page.
 *
 * Both images are straightened by the native rectify step, so a line sits at
 * nearly the same place on both. Positions are compared as fractions of the
 * page size, which absorbs small size differences between the two warps.
 *
 * - A line found in both readings keeps the better one (higher ML Kit
 *   confidence, or the longer text when confidence is unknown).
 * - A line found in only one reading is added. This is where the second
 *   photo helps: glare or a blur patch on one photo is rarely in the same
 *   place on the other.
 *
 * The output uses the primary page's pixel coordinates.
 */

export interface PageReading {
  source: LayoutSource;
  width: number;
  height: number;
}

interface NormalizedLine {
  line: LayoutSourceLine;
  left: number;
  top: number;
  right: number;
  bottom: number;
}

/** Two boxes count as the same line when this share of the smaller box overlaps. */
const SAME_LINE_OVERLAP = 0.6;

function normalize(reading: PageReading): NormalizedLine[] {
  const result: NormalizedLine[] = [];
  const width = reading.width > 0 ? reading.width : 1;
  const height = reading.height > 0 ? reading.height : 1;
  for (const block of reading.source.blocks ?? []) {
    for (const line of block.lines ?? []) {
      const corners = line.corners ?? [];
      if (corners.length < 4 || !line.text?.trim()) {
        continue;
      }
      const xs = corners.map(point => point.x / width);
      const ys = corners.map(point => point.y / height);
      result.push({
        line,
        left: Math.min(...xs),
        right: Math.max(...xs),
        top: Math.min(...ys),
        bottom: Math.max(...ys),
      });
    }
  }
  return result;
}

function overlapOfSmaller(a: NormalizedLine, b: NormalizedLine): number {
  const width = Math.min(a.right, b.right) - Math.max(a.left, b.left);
  const height = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
  if (width <= 0 || height <= 0) {
    return 0;
  }
  const areaA = (a.right - a.left) * (a.bottom - a.top);
  const areaB = (b.right - b.left) * (b.bottom - b.top);
  const smaller = Math.min(areaA, areaB);
  return smaller > 0 ? (width * height) / smaller : 0;
}

function isBetter(candidate: LayoutSourceLine, current: LayoutSourceLine): boolean {
  const a = candidate.confidence;
  const b = current.confidence;
  if (typeof a === 'number' && typeof b === 'number' && Math.abs(a - b) > 0.02) {
    return a > b;
  }
  // Without a clear confidence difference, more recognized characters wins.
  const lengthA = candidate.text.replace(/\s+/g, '').length;
  const lengthB = current.text.replace(/\s+/g, '').length;
  return lengthA > lengthB;
}

function toPrimaryPixels(
  item: NormalizedLine,
  primary: PageReading,
  secondary: PageReading,
): LayoutSourceLine {
  const sx = primary.width / (secondary.width || 1);
  const sy = primary.height / (secondary.height || 1);
  return {
    ...item.line,
    corners: (item.line.corners ?? []).map(point => ({
      x: point.x * sx,
      y: point.y * sy,
    })),
    bounds: undefined,
  };
}

export interface FusionResult {
  source: LayoutSource;
  /** Lines in the primary reading replaced by a better secondary line. */
  replaced: number;
  /** Lines only the secondary reading found. */
  added: number;
}

export function fuseReadings(
  primary: PageReading,
  secondary: PageReading,
): FusionResult {
  const primaryLines = normalize(primary);
  const secondaryLines = normalize(secondary);
  const chosen: LayoutSourceLine[] = primaryLines.map(item => item.line);
  let replaced = 0;
  let added = 0;

  for (const candidate of secondaryLines) {
    let bestIndex = -1;
    let bestOverlap = 0;
    primaryLines.forEach((item, index) => {
      const overlap = overlapOfSmaller(item, candidate);
      if (overlap > bestOverlap) {
        bestOverlap = overlap;
        bestIndex = index;
      }
    });
    const converted = toPrimaryPixels(candidate, primary, secondary);
    if (bestIndex >= 0 && bestOverlap >= SAME_LINE_OVERLAP) {
      if (isBetter(converted, chosen[bestIndex])) {
        chosen[bestIndex] = converted;
        replaced += 1;
      }
      continue;
    }
    if (bestOverlap > 0.15) {
      // Partly overlapping but not the same line: likely split differently.
      // Adding it would duplicate text, so skip it.
      continue;
    }
    chosen.push(converted);
    added += 1;
  }

  return {
    source: { blocks: chosen.map(line => ({ lines: [line] })) },
    replaced,
    added,
  };
}
