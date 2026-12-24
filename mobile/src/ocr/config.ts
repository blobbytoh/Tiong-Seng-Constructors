/** Phase 5 OCR settings. */
export const OCR_LANGUAGE = 'LATIN' as const;

/** OCR starts automatically after the document stays locked this long. */
export const OCR_STABLE_MS = 1200;

/** Minimum tracking confidence before an automatic still capture. */
export const OCR_MIN_CONFIDENCE = 0.7;

/** Still image capture priority. Same 16:9 aspect as the frame stream. */
export const OCR_PHOTO_QUALITY = 0.9;

/** Maximum number of unassigned OCR lines kept in otherInformation. */
export const OCR_MAX_OTHER_LINES = 10;
