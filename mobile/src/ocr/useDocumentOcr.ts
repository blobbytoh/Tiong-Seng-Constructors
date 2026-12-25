import { useCallback, useEffect, useRef, useState } from 'react';
import type { CameraPhotoOutput } from 'react-native-vision-camera';
import type { TrackingState } from '../document/types';
import { OCR_LANGUAGE, OCR_MIN_CONFIDENCE, OCR_STABLE_MS } from './config';
import { recognizeDocumentImage } from './ocrEngine';
import { parseDeliveryOrder } from './parseDeliveryOrder';
import { createScanId, prepareScanFiles, writeJsonFile } from './scanStorage';
import type { OcrPhase, StoredRawOcr, StoredScan } from './types';

export interface DocumentOcrController {
  phase: OcrPhase;
  error: string | null;
  scan: StoredScan | null;
  captureNow: () => void;
  scanNext: () => void;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Owns the Phase 5 OCR flow:
 * 1. When the document is locked and stable, capture a still photo.
 * 2. Copy the original photo into app documents.
 * 3. Run ML Kit text recognition asynchronously on the saved image.
 * 4. Keep the raw OCR JSON and the parsed structured JSON on disk.
 *
 * The camera, frame stream and tracker stay mounted and active for the whole
 * process. The OCR work runs on the native ML Kit side and in async JS, not in
 * the frame worklet.
 */
export function useDocumentOcr(
  enabled: boolean,
  trackingState: TrackingState,
  confidence: number,
  photoOutput: CameraPhotoOutput,
): DocumentOcrController {
  const [phase, setPhase] = useState<OcrPhase>('idle');
  const [error, setError] = useState<string | null>(null);
  const [scan, setScan] = useState<StoredScan | null>(null);
  const busyRef = useRef(false);
  const scanRef = useRef<StoredScan | null>(null);
  const runIdRef = useRef(0);

  const captureNow = useCallback(() => {
    if (busyRef.current || scanRef.current !== null) {
      return;
    }
    busyRef.current = true;
    runIdRef.current += 1;
    const runId = runIdRef.current;
    setError(null);
    setPhase('capturing');

    const runCapture = async () => {
      try {
        const photoFile = await photoOutput.capturePhotoToFile(
          { flashMode: 'off', enableShutterSound: false },
          {},
        );
        const scanId = createScanId();
        const paths = await prepareScanFiles(photoFile.filePath, scanId);
        if (runId !== runIdRef.current) {
          return;
        }
        setPhase('recognizing');

        const recognized = await recognizeDocumentImage(paths.imagePath);
        if (runId !== runIdRef.current) {
          return;
        }
        const capturedAt = new Date().toISOString();
        const extracted = parseDeliveryOrder({ text: recognized.text });
        const rawOcr: StoredRawOcr = {
          schemaVersion: 1,
          engine: 'google-ml-kit-text-recognition',
          language: OCR_LANGUAGE,
          scanId,
          capturedAt,
          imagePath: paths.imagePath,
          text: recognized.text,
          blocks: recognized.blocks,
        };
        await writeJsonFile(paths.rawOcrPath, rawOcr);
        await writeJsonFile(paths.extractedPath, extracted);
        if (runId !== runIdRef.current) {
          return;
        }

        const stored: StoredScan = {
          scanId,
          capturedAt,
          imagePath: paths.imagePath,
          rawOcrPath: paths.rawOcrPath,
          extractedPath: paths.extractedPath,
          verificationPath: paths.verificationPath,
          confirmationPath: paths.confirmationPath,
          extracted,
          rawText: recognized.text,
          blockCount: recognized.blocks.length,
        };
        scanRef.current = stored;
        setScan(stored);
        setPhase('done');
      } catch (caught) {
        if (runId !== runIdRef.current) {
          return;
        }
        setError(messageOf(caught).slice(0, 180));
        setPhase('error');
      } finally {
        if (runId === runIdRef.current) {
          busyRef.current = false;
        }
      }
    };
    runCapture().catch(() => undefined);
  }, [photoOutput]);

  const scanNext = useCallback(() => {
    if (busyRef.current) {
      return;
    }
    runIdRef.current += 1;
    scanRef.current = null;
    setScan(null);
    setError(null);
    setPhase('idle');
  }, []);

  // Automatic capture when the document boundary is locked and steady.
  const isStable =
    enabled &&
    trackingState === 'tracking' &&
    confidence >= OCR_MIN_CONFIDENCE;
  useEffect(() => {
    if (!isStable || phase !== 'idle' || scanRef.current !== null) {
      return undefined;
    }
    const timer = setTimeout(() => {
      captureNow();
    }, OCR_STABLE_MS);
    return () => clearTimeout(timer);
  }, [isStable, phase, captureNow]);

  // If the stream stops with no saved scan, clear a leftover error so the
  // next scanning session starts clean. A finished scan stays for review.
  useEffect(() => {
    if (!enabled && phase === 'error' && !busyRef.current) {
      setError(null);
      setPhase('idle');
    }
  }, [enabled, phase]);

  useEffect(
    () => () => {
      runIdRef.current += 1;
    },
    [],
  );

  return { phase, error, scan, captureNow, scanNext };
}
