import React, { useCallback, useEffect, useRef, useState } from 'react';
import { AppState, BackHandler, Linking, StyleSheet, View } from 'react-native';
import {
  CommonResolutions,
  useCameraDevice,
  useCameraPermission,
  usePhotoOutput,
  type CameraRef,
} from 'react-native-vision-camera';
import { ContinuousScannerCamera } from '../camera/ContinuousScannerCamera';
import { useContinuousFrameStream } from '../camera/useContinuousFrameStream';
import { DocumentBoundaryOverlay } from '../components/DocumentBoundaryOverlay';
import { ScannerGate } from '../components/ScannerGate';
import { ScannerHud } from '../components/ScannerHud';
import { mapTrackingToView } from '../document/previewMapping';
import { useDocumentTracking } from '../document/useDocumentTracking';
import { OCR_PHOTO_QUALITY } from '../ocr/config';
import { statusLabelFor } from '../ocr/doStatus';
import { useDocumentOcr } from '../ocr/useDocumentOcr';
import { DeliveryReviewScreen } from './DeliveryReviewScreen';

/**
 * The whole scanning session lives on this screen.
 *
 * The screen controls only session intent (foreground, permission, user
 * pause). It does not run CV code and it never unmounts the camera when a
 * frame arrives or processing is slow.
 */
export function ScannerScreen() {
  const { hasPermission, canRequestPermission, requestPermission } =
    useCameraPermission();
  const device = useCameraDevice('back');

  const [appState, setAppState] = useState(AppState.currentState);
  const [isPausedByUser, setIsPausedByUser] = useState(false);
  const [isPreviewLive, setIsPreviewLive] = useState(false);
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [interruption, setInterruption] = useState<string | null>(null);
  const [isReviewOpen, setIsReviewOpen] = useState(false);
  const cameraRef = useRef<CameraRef>(null);

  const isForeground = appState === 'active';
  // The review page pauses the stream, so tracking resets cleanly and the
  // camera starts fresh for the next document.
  const isStreamEnabled =
    hasPermission &&
    device != null &&
    isForeground &&
    !isPausedByUser &&
    !isReviewOpen;

  const tracking = useDocumentTracking(isStreamEnabled);
  const { frameOutput, telemetry } = useContinuousFrameStream(
    isStreamEnabled,
    tracking.tracker,
    tracking.handleObservation,
  );
  // Still-image output for OCR. It shares the same mounted camera session as
  // the live frame stream, so OCR never stops the preview or tracking.
  const photoOutput = usePhotoOutput({
    // Full-sensor 4:3 stills give the most pixels per character for OCR.
    targetResolution: CommonResolutions.UHD_4_3,
    containerFormat: 'jpeg',
    quality: OCR_PHOTO_QUALITY,
    qualityPrioritization: 'quality',
  });
  const ocr = useDocumentOcr(
    isStreamEnabled,
    tracking.snapshot.state,
    tracking.snapshot.confidence,
    photoOutput,
    tracking.tracker,
  );
  const isOcrActive =
    ocr.phase === 'capturing' || ocr.phase === 'recognizing';
  // The AR label stays on the scanned page from the lookup until the worker
  // dismisses it, scans again, or the page leaves the view.
  const statusLabel =
    ocr.phase === 'checking'
      ? statusLabelFor(null)
      : (ocr.phase === 'status' || ocr.phase === 'processing') && ocr.doStatus !== null
        ? statusLabelFor(ocr.doStatus)
        : null;
  const { scan: ocrScan, scanNext: ocrScanNext } = ocr;

  // OCR finished: open the review page with the full document data.
  useEffect(() => {
    if (ocr.phase === 'done' && ocrScan !== null) {
      setIsReviewOpen(true);
    }
  }, [ocr.phase, ocrScan]);

  // Close the review page and get ready for the next document.
  const handleScanNext = useCallback(() => {
    setIsReviewOpen(false);
    ocrScanNext();
  }, [ocrScanNext]);

  // The Android back button closes the review page instead of the app.
  useEffect(() => {
    if (!isReviewOpen) {
      return undefined;
    }
    const subscription = BackHandler.addEventListener(
      'hardwareBackPress',
      () => {
        handleScanNext();
        return true;
      },
    );
    return () => subscription.remove();
  }, [isReviewOpen, handleScanNext]);

  // Four corner conversions are cheap; recomputing each render also covers
  // the moment when the preview becomes live after the first camera start.
  const viewQuad = isPreviewLive
    ? mapTrackingToView(tracking.snapshot, cameraRef.current)
    : null;
  const isTrackingActive =
    isStreamEnabled && isPreviewLive && telemetry.phase === 'streaming';

  // The OS camera is released in the background and reopened on return.
  useEffect(() => {
    const subscription = AppState.addEventListener('change', setAppState);
    return () => subscription.remove();
  }, []);

  // Ask once on first launch. A denial moves the UI to the settings gate.
  const didAutoRequestRef = useRef(false);
  useEffect(() => {
    if (!canRequestPermission || didAutoRequestRef.current) {
      return;
    }
    didAutoRequestRef.current = true;
    requestPermission().catch(() => undefined);
  }, [canRequestPermission, requestPermission]);

  const handleRequestPermission = useCallback(() => {
    requestPermission().catch(() => undefined);
  }, [requestPermission]);

  const handleOpenSettings = useCallback(() => {
    Linking.openSettings().catch(() => undefined);
  }, []);

  const handlePreviewStarted = useCallback(() => {
    setIsPreviewLive(true);
    setCameraError(null);
  }, []);

  const handlePreviewStopped = useCallback(() => {
    setIsPreviewLive(false);
  }, []);

  const handleSessionStarted = useCallback(() => {
    setCameraError(null);
    setInterruption(null);
  }, []);

  const handleSessionStopped = useCallback(() => {
    setIsPreviewLive(false);
  }, []);

  const handleCameraError = useCallback((error: Error) => {
    setCameraError(error.message || 'The camera stopped unexpectedly.');
  }, []);

  const handleInterruptionStarted = useCallback((reason: string) => {
    setInterruption(reason);
  }, []);

  const handleInterruptionEnded = useCallback(() => {
    setInterruption(null);
  }, []);

  const handleTogglePaused = useCallback(() => {
    setIsPausedByUser(paused => !paused);
  }, []);

  if (!hasPermission || device == null) {
    return (
      <ScannerGate
        hasPermission={hasPermission}
        canRequestPermission={canRequestPermission}
        onRequestPermission={handleRequestPermission}
        onOpenSettings={handleOpenSettings}
      />
    );
  }

  // The review page replaces the camera view. The camera unmounts and stops
  // while the employee checks the data, then starts again for the next scan.
  if (isReviewOpen && ocrScan !== null) {
    return (
      <DeliveryReviewScreen scan={ocrScan} onScanNext={handleScanNext} />
    );
  }

  return (
    <View style={styles.root}>
      <ContinuousScannerCamera
        device={device}
        cameraRef={cameraRef}
        frameOutput={frameOutput}
        photoOutput={photoOutput}
        isActive={isStreamEnabled}
        onPreviewStarted={handlePreviewStarted}
        onPreviewStopped={handlePreviewStopped}
        onStarted={handleSessionStarted}
        onStopped={handleSessionStopped}
        onError={handleCameraError}
        onInterruptionStarted={handleInterruptionStarted}
        onInterruptionEnded={handleInterruptionEnded}
      />

      <DocumentBoundaryOverlay
        quad={viewQuad}
        state={tracking.snapshot.state}
        isOcrActive={isOcrActive}
        statusLabel={statusLabel}
      />

      <ScannerHud
        telemetry={telemetry}
        tracking={tracking.snapshot}
        ocr={ocr}
        isTrackingActive={isTrackingActive}
        isStreamEnabled={isStreamEnabled}
        isPausedByUser={isPausedByUser}
        isPreviewLive={isPreviewLive}
        cameraError={cameraError}
        interruption={interruption}
        onTogglePaused={handleTogglePaused}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    backgroundColor: '#03120f',
    flex: 1,
  },
});
