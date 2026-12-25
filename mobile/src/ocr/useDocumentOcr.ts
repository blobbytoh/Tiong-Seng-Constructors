import { useCallback, useEffect, useRef, useState } from 'react';
import type { CameraPhotoOutput } from 'react-native-vision-camera';
import type { Quad, TrackingState } from '../document/types';
import type { DocumentTracker } from '@tiongseng/document-tracker';
import { loadServerUrl } from '../api/serverSettings';
import { improveWithAi } from './aiExtraction';
import { OCR_MIN_CONFIDENCE } from './config';
import { canProcess, checkDoStatus, type DoStatus } from './doStatus';
import { recognizeDocumentImage } from './ocrEngine';
import {
  completeScan,
  runQuickScan,
  ScanCancelled,
  type QuickScan,
} from './scanPipeline';
import {
  createScanId,
  ensureScanDirectory,
  prepareScanFiles,
  writeJsonFile,
} from './scanStorage';
import type { OcrPhase, StoredScan } from './types';

/** The AR status label is cleared once the page has been out of view this long. */
export const STATUS_CLEAR_AFTER_LOST_MS = 1000;

export interface DocumentOcrController {
  phase: OcrPhase;
  error: string | null;
  scan: StoredScan | null;
  /** What the server said about the last quick scan's DO, during status/processing. */
  doStatus: DoStatus | null;
  /** True when the scan button may start a capture. */
  canCapture: boolean;
  /**
   * Start a quick scan. `hintCorners` are the tracked document corners
   * (normalized 0..1 in frame space) at the moment the button was pressed.
   */
  captureNow: (hintCorners?: Quad | null) => void;
  /** Run the AI step on the quick scan's photo and open the review screen. */
  processNow: () => void;
  /** "Not now": clear the status label and wait for the next scan. */
  dismissStatus: () => void;
  scanNext: () => void;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Owns the scan flow. Nothing starts until the employee presses the scan
 * button:
 *
 * 1. Quick scan (ocr/scanPipeline.ts runQuickScan): one photo, straightened
 *    and read on the phone. About a second of holding still.
 * 2. Check: the DO number is looked up on the server. The result is shown as
 *    an AR label on the page (processed, needs review, unprocessed...).
 * 3. Only if the worker taps Process: the server AI step runs on the photo
 *    already taken (completeScan), then the review screen opens.
 *
 * The camera, frame stream and tracker stay mounted and active throughout.
 */
export function useDocumentOcr(
  enabled: boolean,
  trackingState: TrackingState,
  confidence: number,
  photoOutput: CameraPhotoOutput,
  tracker: DocumentTracker | null = null,
): DocumentOcrController {
  const [phase, setPhase] = useState<OcrPhase>('idle');
  const [error, setError] = useState<string | null>(null);
  const [scan, setScan] = useState<StoredScan | null>(null);
  const [doStatus, setDoStatus] = useState<DoStatus | null>(null);
  const busyRef = useRef(false);
  const scanRef = useRef<StoredScan | null>(null);
  const quickRef = useRef<QuickScan | null>(null);
  const statusRef = useRef<DoStatus | null>(null);
  const runIdRef = useRef(0);
  const hintCornersRef = useRef<Quad | null>(null);
  const trackerRef = useRef<DocumentTracker | null>(tracker);
  trackerRef.current = tracker;

  const clearStatus = useCallback(() => {
    quickRef.current = null;
    statusRef.current = null;
    setDoStatus(null);
  }, []);

  const captureNow = useCallback((hintCorners: Quad | null = null) => {
    if (busyRef.current || scanRef.current !== null) {
      return;
    }
    busyRef.current = true;
    hintCornersRef.current = hintCorners;
    runIdRef.current += 1;
    const runId = runIdRef.current;
    const isCurrent = () => runId === runIdRef.current;
    clearStatus();
    setError(null);
    setPhase('capturing');

    const runCapture = async () => {
      try {
        const rectifier = trackerRef.current;
        const quick = await runQuickScan({
          takePhoto: async () => {
            const photo = await photoOutput.capturePhotoToFile(
              { flashMode: 'off', enableShutterSound: false },
              {},
            );
            return photo.filePath;
          },
          rectify:
            rectifier !== null && typeof rectifier.rectifyDocument === 'function'
              ? (input, output, enhanced) =>
                  rectifier.rectifyDocument(input, output, enhanced)
              : null,
          recognize: recognizeDocumentImage,
          ensureScanDirectory,
          prepareScanFiles,
          createScanId: () => createScanId(),
          now: () => new Date().toISOString(),
          wait: ms => new Promise(resolve => setTimeout(resolve, ms)),
          onRecognizing: () => {
            if (isCurrent()) {
              setPhase('recognizing');
            }
          },
          isCurrent,
        });
        if (!isCurrent()) {
          return;
        }
        quickRef.current = quick;
        setPhase('checking');
        const status = await checkDoStatus(await loadServerUrl(), quick.device);
        if (!isCurrent()) {
          return;
        }
        statusRef.current = status;
        setDoStatus(status);
        setPhase('status');
      } catch (caught) {
        if (caught instanceof ScanCancelled || !isCurrent()) {
          return;
        }
        quickRef.current = null;
        setError(messageOf(caught).slice(0, 180));
        setPhase('error');
      } finally {
        if (isCurrent()) {
          busyRef.current = false;
        }
      }
    };
    runCapture().catch(() => undefined);
  }, [photoOutput, clearStatus]);

  const processNow = useCallback(() => {
    const quick = quickRef.current;
    const status = statusRef.current;
    if (busyRef.current || quick === null || status === null || !canProcess(status.kind)) {
      return;
    }
    busyRef.current = true;
    runIdRef.current += 1;
    const runId = runIdRef.current;
    const isCurrent = () => runId === runIdRef.current;
    setError(null);
    setPhase('processing');

    const runProcess = async () => {
      try {
        const stored = await completeScan(quick, {
          improveWithAi: async (imagePath, device, layoutText) =>
            improveWithAi(await loadServerUrl(), imagePath, device, layoutText),
          writeJson: writeJsonFile,
          isCurrent,
        });
        if (!isCurrent()) {
          return;
        }
        scanRef.current = stored;
        setScan(stored);
        setPhase('done');
      } catch (caught) {
        if (caught instanceof ScanCancelled || !isCurrent()) {
          return;
        }
        setError(messageOf(caught).slice(0, 180));
        setPhase('error');
      } finally {
        if (isCurrent()) {
          busyRef.current = false;
        }
      }
    };
    runProcess().catch(() => undefined);
  }, []);

  const dismissStatus = useCallback(() => {
    if (busyRef.current) {
      return;
    }
    runIdRef.current += 1;
    clearStatus();
    setPhase(current => (current === 'status' ? 'idle' : current));
  }, [clearStatus]);

  const scanNext = useCallback(() => {
    if (busyRef.current) {
      return;
    }
    runIdRef.current += 1;
    scanRef.current = null;
    clearStatus();
    setScan(null);
    setError(null);
    setPhase('idle');
  }, [clearStatus]);

  // The scan button is enabled only while the boundary is locked, so the
  // capture can be cropped to the document. While a status label shows, a
  // new press scans the next page and replaces the label.
  const canCapture =
    enabled &&
    trackingState === 'tracking' &&
    confidence >= OCR_MIN_CONFIDENCE &&
    (phase === 'idle' || phase === 'status') &&
    scan === null;

  // The label belongs to the page that was scanned. Once that page has been
  // out of view for a moment (moved away, or another DO put in its place),
  // clear it so it never sits on the wrong document.
  const isPageGone = trackingState === 'lost' || trackingState === 'searching';
  useEffect(() => {
    if (phase !== 'status') {
      return undefined;
    }
    if (!enabled) {
      dismissStatus();
      return undefined;
    }
    if (!isPageGone) {
      return undefined;
    }
    const timer = setTimeout(dismissStatus, STATUS_CLEAR_AFTER_LOST_MS);
    return () => clearTimeout(timer);
  }, [phase, enabled, isPageGone, dismissStatus]);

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

  return {
    phase,
    error,
    scan,
    doStatus,
    canCapture,
    captureNow,
    processNow,
    dismissStatus,
    scanNext,
  };
}
