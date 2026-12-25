import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ApiError,
  confirmDelivery,
  verifyDelivery,
} from '../api/client';
import { DEFAULT_API_BASE_URL } from '../api/config';
import {
  loadServerUrl,
  saveServerUrl as persistServerUrl,
} from '../api/serverSettings';
import type { DeliveryDetail, VerificationResult } from '../api/types';
import type { StoredScan } from '../ocr/types';
import { writeJsonFile } from '../ocr/scanStorage';
import {
  buildExtractedFromDraft,
  createEmptyMaterial,
  createReviewDraft,
  validateReviewDraft,
  type ReviewDraft,
  type ReviewFieldKey,
  type ReviewMaterialField,
} from './reviewDraft';

export type VerificationState =
  | { status: 'loading'; result: VerificationResult | null; error: null }
  | { status: 'done'; result: VerificationResult; error: null }
  | { status: 'error'; result: VerificationResult | null; error: string };

export interface ConfirmationState {
  status: 'idle' | 'submitting' | 'done' | 'error';
  record: DeliveryDetail | null;
  error: string | null;
}

export interface DeliveryReviewController {
  draft: ReviewDraft;
  draftIssues: string[];
  setFieldValue: (key: ReviewFieldKey, value: string) => void;
  setMaterialValue: (
    key: string,
    field: ReviewMaterialField,
    value: string,
  ) => void;
  addMaterial: () => void;
  removeMaterial: (key: string) => void;
  verification: VerificationState;
  isVerificationStale: boolean;
  recheck: () => void;
  acknowledged: boolean;
  setAcknowledged: (value: boolean) => void;
  confirmation: ConfirmationState;
  confirm: () => void;
  serverUrl: string;
  isLoadingServer: boolean;
  serverError: string | null;
  applyServerUrl: (raw: string) => Promise<boolean>;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function isVerificationResult(value: unknown): value is VerificationResult {
  if (value === null || typeof value !== 'object') {
    return false;
  }
  const candidate = value as { matchStatus?: unknown; requiresReview?: unknown };
  return (
    typeof candidate.matchStatus === 'string' &&
    typeof candidate.requiresReview === 'boolean'
  );
}

/**
 * Phase 6 and 7 review state for one scan:
 * - editable copy of the OCR result,
 * - PO verification through the backend,
 * - delivery confirmation with the corrected data and original photo,
 * - local copies of the verification and confirmation results.
 */
export function useDeliveryReview(scan: StoredScan): DeliveryReviewController {
  const [draft, setDraft] = useState<ReviewDraft>(() =>
    createReviewDraft(scan.extracted),
  );
  const draftRef = useRef(draft);
  draftRef.current = draft;

  const [verification, setVerification] = useState<VerificationState>({
    status: 'loading',
    result: null,
    error: null,
  });
  const [verifiedDraftKey, setVerifiedDraftKey] = useState<string | null>(null);
  const [acknowledged, setAcknowledgedState] = useState(false);
  const acknowledgedRef = useRef(false);
  const [confirmation, setConfirmation] = useState<ConfirmationState>({
    status: 'idle',
    record: null,
    error: null,
  });
  const [serverUrl, setServerUrl] = useState(DEFAULT_API_BASE_URL);
  const serverUrlRef = useRef(DEFAULT_API_BASE_URL);
  const [isLoadingServer, setIsLoadingServer] = useState(true);
  const [serverError, setServerError] = useState<string | null>(null);
  const verifyRunRef = useRef(0);
  const confirmBusyRef = useRef(false);
  const isMountedRef = useRef(true);

  useEffect(
    () => () => {
      isMountedRef.current = false;
      verifyRunRef.current += 1;
    },
    [],
  );

  const draftKey = useMemo(() => JSON.stringify(draft), [draft]);
  const draftIssues = useMemo(() => validateReviewDraft(draft), [draft]);
  const isVerificationStale =
    verifiedDraftKey !== null && verifiedDraftKey !== draftKey;

  const runVerification = useCallback(async () => {
    verifyRunRef.current += 1;
    const runId = verifyRunRef.current;
    const currentDraft = draftRef.current;
    const key = JSON.stringify(currentDraft);
    const extracted = buildExtractedFromDraft(currentDraft, scan.extracted);
    setVerification(previous => ({
      status: 'loading',
      result: previous.result,
      error: null,
    }));
    try {
      const result = await verifyDelivery(serverUrlRef.current, {
        scanId: scan.scanId,
        extracted,
      });
      if (!isMountedRef.current || runId !== verifyRunRef.current) {
        return;
      }
      setVerification({ status: 'done', result, error: null });
      setVerifiedDraftKey(key);
      writeJsonFile(scan.verificationPath, result).catch(() => undefined);
    } catch (error) {
      if (!isMountedRef.current || runId !== verifyRunRef.current) {
        return;
      }
      setVerification({
        status: 'error',
        result: null,
        error: messageOf(error),
      });
      setVerifiedDraftKey(null);
    }
  }, [scan.extracted, scan.scanId, scan.verificationPath]);

  // Load the saved server address, then check the document against the POs.
  useEffect(() => {
    let cancelled = false;
    const start = async () => {
      const loaded = await loadServerUrl();
      if (cancelled) {
        return;
      }
      serverUrlRef.current = loaded;
      setServerUrl(loaded);
      setIsLoadingServer(false);
      await runVerification();
    };
    start().catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [runVerification]);

  const clearAcknowledgement = useCallback(() => {
    acknowledgedRef.current = false;
    setAcknowledgedState(false);
  }, []);

  const setFieldValue = useCallback(
    (key: ReviewFieldKey, value: string) => {
      setDraft(previous => ({
        ...previous,
        fields: { ...previous.fields, [key]: value },
      }));
      clearAcknowledgement();
    },
    [clearAcknowledgement],
  );

  const setMaterialValue = useCallback(
    (key: string, field: ReviewMaterialField, value: string) => {
      setDraft(previous => ({
        ...previous,
        materials: previous.materials.map(row =>
          row.key === key ? { ...row, [field]: value } : row,
        ),
      }));
      clearAcknowledgement();
    },
    [clearAcknowledgement],
  );

  const addMaterial = useCallback(() => {
    setDraft(previous => ({
      ...previous,
      materials: [...previous.materials, createEmptyMaterial()],
    }));
    clearAcknowledgement();
  }, [clearAcknowledgement]);

  const removeMaterial = useCallback(
    (key: string) => {
      setDraft(previous => ({
        ...previous,
        materials: previous.materials.filter(row => row.key !== key),
      }));
      clearAcknowledgement();
    },
    [clearAcknowledgement],
  );

  const setAcknowledged = useCallback((value: boolean) => {
    acknowledgedRef.current = value;
    setAcknowledgedState(value);
  }, []);

  const recheck = useCallback(() => {
    runVerification().catch(() => undefined);
  }, [runVerification]);

  const applyServerUrl = useCallback(
    async (raw: string): Promise<boolean> => {
      try {
        const saved = await persistServerUrl(raw);
        serverUrlRef.current = saved;
        setServerUrl(saved);
        setServerError(null);
        await runVerification();
        return true;
      } catch (error) {
        setServerError(messageOf(error));
        return false;
      }
    },
    [runVerification],
  );

  const confirm = useCallback(() => {
    if (confirmBusyRef.current) {
      return;
    }
    const currentDraft = draftRef.current;
    const issues = validateReviewDraft(currentDraft);
    if (issues.length > 0) {
      setConfirmation({ status: 'error', record: null, error: issues[0] });
      return;
    }
    confirmBusyRef.current = true;
    setConfirmation({ status: 'submitting', record: null, error: null });

    const run = async () => {
      const key = JSON.stringify(currentDraft);
      const extracted = buildExtractedFromDraft(currentDraft, scan.extracted);
      try {
        // Check the edited data against the POs again before saving.
        const fresh = await verifyDelivery(serverUrlRef.current, {
          scanId: scan.scanId,
          extracted,
        });
        if (!isMountedRef.current) {
          return;
        }
        setVerification({ status: 'done', result: fresh, error: null });
        setVerifiedDraftKey(key);
        writeJsonFile(scan.verificationPath, fresh).catch(() => undefined);

        if (fresh.requiresReview && !acknowledgedRef.current) {
          setConfirmation({
            status: 'error',
            record: null,
            error:
              'Review the flagged items and tick the acknowledgement before you confirm.',
          });
          return;
        }

        const record = await confirmDelivery(
          serverUrlRef.current,
          {
            scanId: scan.scanId,
            capturedAt: scan.capturedAt,
            extracted: scan.extracted,
            correctedExtracted: extracted,
            rawText: scan.rawText,
            acknowledgeDiscrepancies: acknowledgedRef.current,
          },
          scan.imagePath,
        );
        if (!isMountedRef.current) {
          return;
        }
        setConfirmation({ status: 'done', record, error: null });
        writeJsonFile(scan.confirmationPath, record).catch(() => undefined);
      } catch (error) {
        if (!isMountedRef.current) {
          return;
        }
        let message = messageOf(error);
        if (error instanceof ApiError && error.status === 409) {
          const detail = error.detail as
            | { message?: unknown; verification?: unknown }
            | null;
          if (detail && isVerificationResult(detail.verification)) {
            setVerification({
              status: 'done',
              result: detail.verification,
              error: null,
            });
          }
          if (detail && typeof detail.message === 'string') {
            message = detail.message;
          }
        }
        setConfirmation({ status: 'error', record: null, error: message });
      } finally {
        confirmBusyRef.current = false;
      }
    };
    run().catch(() => {
      confirmBusyRef.current = false;
    });
  }, [scan]);

  return {
    draft,
    draftIssues,
    setFieldValue,
    setMaterialValue,
    addMaterial,
    removeMaterial,
    verification,
    isVerificationStale,
    recheck,
    acknowledged,
    setAcknowledged,
    confirmation,
    confirm,
    serverUrl,
    isLoadingServer,
    serverError,
    applyServerUrl,
  };
}
