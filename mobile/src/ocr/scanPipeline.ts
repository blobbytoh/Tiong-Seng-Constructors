import type { TextRecognitionResult } from 'react-native-vision-camera-mlkit';
import type { AiExtractionResult } from './aiExtraction';
import { OCR_BURST_GAP_MS, OCR_BURST_MAX, OCR_LANGUAGE } from './config';
import { fuseReadings, type FusionResult } from './fusion';
import { buildLayout, type LayoutResult, type LayoutSource } from './layout';
import { parseDeliveryOrder } from './parseDeliveryOrder';
import type { ScanPaths } from './scanStorage';
import {
  chooseShots,
  isSharpEnough,
  type CapturedShot,
  type ShotRectification,
} from './shots';
import type {
  ExtractedDocument,
  StoredOcrPass,
  StoredRawOcr,
  StoredScan,
} from './types';

/**
 * The capture flow has two stages.
 *
 * Quick scan (runQuickScan), while the employee holds the phone:
 * 1. Take one photo, straighten it natively (crop, de-skew, enhance) and score
 *    its sharpness. Only when it is blurry or no page was found is one more
 *    photo taken (up to OCR_BURST_MAX). If every photo is too blurry, stop
 *    with a "hold steady" error.
 * 2. OCR the enhanced copy (fusing a second readable photo if there is one).
 * 3. Rebuild layout rows and parse the delivery order fields. The DO number
 *    is then enough to ask the server whether the DO was already processed.
 *
 * Completion (completeScan), only when the employee chooses to process it.
 * The photo is already taken, so the phone can be lowered:
 * 4. Ask the server's AI step to check and fill the result.
 * 5. Save ocr-raw.json and extracted.json, and return the stored scan.
 *
 * Every dependency is passed in, so the flow can be tested without a device.
 */

export const BLURRY_MESSAGE =
  'Image is blurry. Hold the phone steady and scan again.';

export interface ScanPipelineDeps {
  takePhoto: () => Promise<string>;
  /** Null when the native rectify step is not available in this build. */
  rectify:
    | ((input: string, output: string, enhanced: string) => Promise<ShotRectification>)
    | null;
  recognize: (imagePath: string) => Promise<TextRecognitionResult>;
  ensureScanDirectory: (scanId: string) => Promise<string>;
  prepareScanFiles: (photoPath: string, scanId: string) => Promise<ScanPaths>;
  writeJson: (path: string, value: unknown) => Promise<void>;
  improveWithAi: (
    imagePath: string,
    device: ExtractedDocument,
    layoutText: string,
  ) => Promise<AiExtractionResult>;
  createScanId: () => string;
  now: () => string;
  wait: (ms: number) => Promise<void>;
  /** Called when the flow moves from taking photos to reading them. */
  onRecognizing?: () => void;
  /** Returns false when the run was cancelled; the flow then stops quietly. */
  isCurrent?: () => boolean;
}

export type QuickScanDeps = Omit<ScanPipelineDeps, 'improveWithAi' | 'writeJson'>;
export type CompleteScanDeps = Pick<
  ScanPipelineDeps,
  'improveWithAi' | 'writeJson' | 'isCurrent'
>;

/** What the quick scan read. Enough to look the DO up and, later, finish it. */
export interface QuickScan {
  scanId: string;
  capturedAt: string;
  paths: ScanPaths;
  shots: CapturedShot[];
  /** The straightened page, or null when no page was found. */
  pageRect: ShotRectification | null;
  /** The colour image the AI step should see. */
  aiImagePath: string;
  recognized: TextRecognitionResult;
  passes: StoredOcrPass[];
  fusion: FusionResult | null;
  layout: LayoutResult;
  layoutText: string;
  /** The phone's own parse of the page. */
  device: ExtractedDocument;
}

export class ScanCancelled extends Error {
  constructor() {
    super('Scan cancelled');
    this.name = 'ScanCancelled';
  }
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

async function takeBurst(
  deps: QuickScanDeps,
  directory: string,
): Promise<CapturedShot[]> {
  const shots: CapturedShot[] = [];
  const count = deps.rectify === null ? 1 : Math.max(1, OCR_BURST_MAX);
  for (let index = 0; index < count; index += 1) {
    if (index > 0) {
      await deps.wait(OCR_BURST_GAP_MS);
    }
    const photoPath = await deps.takePhoto();
    let rectification: ShotRectification | null = null;
    if (deps.rectify !== null) {
      try {
        rectification = await deps.rectify(
          photoPath,
          `${directory}/shot-${index}-page.jpg`,
          `${directory}/shot-${index}-ocr.jpg`,
        );
      } catch (error) {
        rectification = {
          ok: false,
          error: messageOf(error).slice(0, 160),
          outputPath: '',
          enhancedPath: '',
          width: 0,
          height: 0,
          confidence: 0,
          sharpness: 0,
        };
      }
    }
    shots.push({ photoPath, rectification });
    if (isSharpEnough(rectification)) {
      break;
    }
  }
  return shots;
}

function sizeOf(recognized: TextRecognitionResult): { width: number; height: number } {
  let width = 0;
  let height = 0;
  for (const block of recognized.blocks ?? []) {
    for (const line of block.lines ?? []) {
      for (const point of line.corners ?? []) {
        width = Math.max(width, point.x);
        height = Math.max(height, point.y);
      }
    }
  }
  return { width, height };
}

function cancelCheck(isCurrent: (() => boolean) | undefined): () => void {
  return () => {
    if (isCurrent !== undefined && !isCurrent()) {
      throw new ScanCancelled();
    }
  };
}

/** Stage 1: photo, straightening, OCR and parsing. No server call. */
export async function runQuickScan(deps: QuickScanDeps): Promise<QuickScan> {
  const check = cancelCheck(deps.isCurrent);

  const scanId = deps.createScanId();
  const directory = await deps.ensureScanDirectory(scanId);
  const shots = await takeBurst(deps, directory);
  check();

  const choice = chooseShots(shots);
  if (choice.tooBlurry) {
    throw new Error(BLURRY_MESSAGE);
  }
  // Without a straightened page, fall back to the first full photo.
  const primary = choice.best ?? shots[0];
  const paths = await deps.prepareScanFiles(primary.photoPath, scanId);
  check();
  deps.onRecognizing?.();

  const primaryRect = choice.best?.rectification ?? null;
  // When no page was found, the native step still writes a downscaled copy
  // of the whole photo. ML Kit refuses the full camera photo (over 4 MP).
  const fallbackRect =
    primaryRect === null
      ? (shots.find(shot => shot.rectification?.enhancedPath)?.rectification ?? null)
      : null;
  const readRect = primaryRect ?? fallbackRect;
  const primaryImage = readRect !== null ? readRect.enhancedPath : paths.imagePath;
  const recognized = await deps.recognize(primaryImage);
  check();
  const primarySize =
    readRect !== null
      ? { width: readRect.width, height: readRect.height }
      : sizeOf(recognized);
  const passes: StoredOcrPass[] = [
    {
      imagePath: primaryImage,
      sharpness: readRect?.sharpness ?? null,
      ...primarySize,
      text: recognized.text,
      blocks: recognized.blocks,
    },
  ];

  let source: LayoutSource = recognized;
  let fusion: FusionResult | null = null;
  const secondRect = choice.second?.rectification ?? null;
  if (secondRect !== null) {
    try {
      const secondReading = await deps.recognize(secondRect.enhancedPath);
      check();
      passes.push({
        imagePath: secondRect.enhancedPath,
        sharpness: secondRect.sharpness,
        width: secondRect.width,
        height: secondRect.height,
        text: secondReading.text,
        blocks: secondReading.blocks,
      });
      fusion = fuseReadings(
        { source: recognized, ...primarySize },
        { source: secondReading, width: secondRect.width, height: secondRect.height },
      );
      source = fusion.source;
    } catch (error) {
      if (error instanceof ScanCancelled) {
        throw error;
      }
      // The second pass only adds lines; the first reading is enough.
    }
  }

  // Rebuild reading order from line positions, so table rows and
  // side-by-side "Label: value" pairs reach the parser intact.
  const layout = buildLayout(source);
  const device = parseDeliveryOrder({
    text: recognized.text,
    layoutLines: layout.lines,
    layoutTables: layout.tables,
  });

  return {
    scanId,
    capturedAt: deps.now(),
    paths,
    shots,
    pageRect: primaryRect,
    // The colour page is clearer for the AI step than the enhanced grey copy.
    aiImagePath: readRect !== null ? readRect.outputPath : paths.imagePath,
    recognized,
    passes,
    fusion,
    layout,
    layoutText: layout.lines.join('\n'),
    device,
  };
}

/** Stage 2: the server AI step, then save the files for review. */
export async function completeScan(
  quick: QuickScan,
  deps: CompleteScanDeps,
): Promise<StoredScan> {
  const check = cancelCheck(deps.isCurrent);
  const { paths, recognized, layout } = quick;

  const ai = await deps.improveWithAi(quick.aiImagePath, quick.device, quick.layoutText);
  check();

  const rawOcr: StoredRawOcr = {
    schemaVersion: 2,
    engine: 'google-ml-kit-text-recognition',
    language: OCR_LANGUAGE,
    scanId: quick.scanId,
    capturedAt: quick.capturedAt,
    imagePath: paths.imagePath,
    text: recognized.text,
    layoutLines: layout.lines,
    layoutRotationDeg: layout.rotationDeg,
    blocks: quick.fusion !== null ? quick.fusion.source.blocks : recognized.blocks,
    passes: quick.passes,
    shots: quick.shots.map(shot => ({
      photoPath: shot.photoPath,
      straightened: shot.rectification?.ok === true,
      sharpness: shot.rectification?.ok ? shot.rectification.sharpness : null,
    })),
    fusion:
      quick.fusion !== null
        ? { replaced: quick.fusion.replaced, added: quick.fusion.added }
        : null,
    deviceExtracted: quick.device,
    aiExtraction: ai.outcome,
  };
  await deps.writeJson(paths.rawOcrPath, rawOcr);
  await deps.writeJson(paths.extractedPath, ai.extracted);
  check();

  return {
    scanId: quick.scanId,
    capturedAt: quick.capturedAt,
    imagePath: paths.imagePath,
    rawOcrPath: paths.rawOcrPath,
    extractedPath: paths.extractedPath,
    verificationPath: paths.verificationPath,
    confirmationPath: paths.confirmationPath,
    extracted: ai.extracted,
    rawText: layout.lines.length > 0 ? quick.layoutText : recognized.text,
    blockCount: recognized.blocks.length,
    rectifiedImagePath: quick.pageRect !== null ? quick.pageRect.outputPath : null,
    aiExtraction: ai.outcome,
  };
}

/** Both stages in one go. */
export async function runScanPipeline(deps: ScanPipelineDeps): Promise<StoredScan> {
  return completeScan(await runQuickScan(deps), deps);
}
