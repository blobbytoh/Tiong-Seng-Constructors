/** Phase 5 OCR settings. */
export const OCR_LANGUAGE = 'LATIN' as const;

/** Minimum tracking confidence before the scan button is enabled. */
export const OCR_MIN_CONFIDENCE = 0.7;

/** Still image capture priority. Same 16:9 aspect as the frame stream. */
export const OCR_PHOTO_QUALITY = 0.9;

/** Maximum number of unassigned OCR lines kept in otherInformation. */
export const OCR_MAX_OTHER_LINES = 10;

/**
 * Highest number of photos the quick scan takes per button press. The second
 * is taken only when the first is blurry or no page was found in it, so a
 * steady hand waits for one photo.
 */
export const OCR_BURST_MAX = 2;

/** Pause between burst photos so hand shake differs between them. */
export const OCR_BURST_GAP_MS = 120;

/**
 * Sharpness is the variance of the Laplacian on the straightened page at a
 * 1200 px long edge (native rectify step). These first values are estimates:
 * check the `sharpness` stored in ocr-raw.json on real scans and tune them.
 */
/**
 * Below this the photo is too blurry to read: the quick scan takes one more
 * photo, and if that is blurry too the employee is asked to retry.
 */
export const OCR_MIN_SHARPNESS = 60;
