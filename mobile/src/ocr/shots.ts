import { OCR_MIN_SHARPNESS } from './config';

/** What the native rectify step reports for one photo. */
export interface ShotRectification {
  ok: boolean;
  error: string;
  outputPath: string;
  enhancedPath: string;
  width: number;
  height: number;
  confidence: number;
  sharpness: number;
}

export interface CapturedShot {
  /** The original photo from the camera. */
  photoPath: string;
  /** Null when the native rectify step is not available. */
  rectification: ShotRectification | null;
}

export interface ShotChoice {
  /** The sharpest straightened photo, or null when none could be straightened. */
  best: CapturedShot | null;
  /** A second sharp straightened photo for fusion, or null. */
  second: CapturedShot | null;
  /** True when even the best straightened photo is too blurry to read. */
  tooBlurry: boolean;
}

function sharpnessOf(shot: CapturedShot): number {
  return shot.rectification?.ok ? shot.rectification.sharpness : -1;
}

/** The quick scan stops once a photo has a page and is sharp enough to read. */
export function isSharpEnough(rectification: ShotRectification | null): boolean {
  return (
    rectification !== null &&
    rectification.ok &&
    rectification.sharpness >= OCR_MIN_SHARPNESS
  );
}

export function chooseShots(shots: CapturedShot[]): ShotChoice {
  const usable = shots
    .filter(shot => shot.rectification?.ok === true)
    .sort((a, b) => sharpnessOf(b) - sharpnessOf(a));
  const best = usable[0] ?? null;
  const candidate = usable[1] ?? null;
  const second =
    candidate !== null && sharpnessOf(candidate) >= OCR_MIN_SHARPNESS
      ? candidate
      : null;
  return {
    best,
    second,
    tooBlurry: best !== null && sharpnessOf(best) < OCR_MIN_SHARPNESS,
  };
}
