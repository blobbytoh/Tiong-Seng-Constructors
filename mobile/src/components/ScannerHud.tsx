import React from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import {
  STREAM_TARGET_FPS,
  STREAM_TARGET_RESOLUTION,
} from '../camera/config';
import {
  choosePrimaryStatus,
  getScannerStatus,
  type ScannerTone,
} from '../camera/scannerStatus';
import type { FrameStreamTelemetry } from '../camera/streamMetrics';
import { TRACKING_TARGET_FPS } from '../document/config';
import { getTrackingStatus } from '../document/trackingStatus';
import type { DetectionMethod, TrackingSnapshot } from '../document/types';
import type { DocumentOcrController } from '../ocr/useDocumentOcr';
import { OcrPanel } from './OcrPanel';
import { ProcessingDrawer } from './ProcessingDrawer';
import { ProcessPrompt } from './ProcessPrompt';
import { ScanButton } from './ScanButton';

interface ScannerHudProps {
  telemetry: FrameStreamTelemetry;
  tracking: TrackingSnapshot;
  ocr: DocumentOcrController;
  isTrackingActive: boolean;
  isStreamEnabled: boolean;
  isPausedByUser: boolean;
  isPreviewLive: boolean;
  cameraError: string | null;
  interruption: string | null;
  onTogglePaused: () => void;
}

const TONE_COLORS: Record<ScannerTone, string> = {
  good: '#4ade80',
  wait: '#fbbf24',
  warn: '#fb923c',
  bad: '#f87171',
  muted: '#94a3b8',
};

const TONE_TEXT_COLORS: Record<ScannerTone, string> = {
  good: '#86efac',
  wait: '#fde68a',
  warn: '#fdba74',
  bad: '#fca5a5',
  muted: '#cbd5e1',
};

function formatFrame(telemetry: FrameStreamTelemetry): string {
  if (telemetry.lastFrame === null) {
    return '—';
  }
  return `${telemetry.lastFrame.width} × ${telemetry.lastFrame.height}`;
}

function formatLatency(telemetry: FrameStreamTelemetry): string {
  if (telemetry.latencyMs === null) {
    return '—';
  }
  return `${telemetry.latencyMs.toFixed(1)} ms`;
}

function formatSample(telemetry: FrameStreamTelemetry): string {
  if (telemetry.luma !== null) {
    return `Frame sample: Y ${telemetry.luma.mean.toFixed(
      0,
    )} · contrast ${telemetry.luma.contrast.toFixed(0)}`;
  }
  if (telemetry.lumaUnavailable) {
    return 'Frame sample: not available for this pixel format';
  }
  return 'Frame sample: waiting for first frame';
}

const METHOD_LABELS: Record<DetectionMethod, string> = {
  detection: 'Detection',
  'optical-flow': 'Optical flow',
  none: '—',
};

function formatTrackingFps(
  tracking: TrackingSnapshot,
  isTrackingActive: boolean,
): string {
  if (!isTrackingActive) {
    return '—';
  }
  return `${tracking.trackingFps.toFixed(1)} fps`;
}

export function formatConfidence(tracking: TrackingSnapshot): string {
  if (tracking.corners === null) {
    return '—';
  }
  return `${(tracking.confidence * 100).toFixed(0)}%`;
}

function formatMethod(tracking: TrackingSnapshot): string {
  if (tracking.corners === null) {
    return '—';
  }
  return METHOD_LABELS[tracking.method];
}

function formatRotation(tracking: TrackingSnapshot): string {
  if (tracking.corners === null) {
    return '—';
  }
  return `${tracking.rotationDeg.toFixed(0)}°`;
}

function formatAspectSkew(tracking: TrackingSnapshot): string {
  if (tracking.corners === null) {
    return '—';
  }
  return `${tracking.aspectRatio.toFixed(2)} / ${tracking.perspectiveSkew.toFixed(
    2,
  )}`;
}

function formatInstruction(
  tracking: TrackingSnapshot,
  isTrackingActive: boolean,
): string {
  if (!isTrackingActive) {
    return 'Point the camera at a delivery order. Keep the phone steady.';
  }
  switch (tracking.state) {
    case 'searching':
      return 'Point the camera at a delivery order. Fill most of the frame.';
    case 'tracking':
      return 'Document locked. Keep the phone steady.';
    case 'reacquiring':
      return 'Hold steady. Reacquiring the document.';
    case 'lost':
      return 'Bring the delivery order back into view.';
  }
}

/**
 * Scanner HUD:
 * - Top: one status message plus a small live strip with stream FPS and
 *   document confidence. Both stay visible all the time.
 * - Bottom: a drawer with frame-processing details. It is closed by default
 *   and opens when the employee taps it.
 * - OCR feedback appears only while it is relevant.
 */
export function ScannerHud({
  telemetry,
  tracking,
  ocr,
  isTrackingActive,
  isStreamEnabled,
  isPausedByUser,
  isPreviewLive,
  cameraError,
  interruption,
  onTogglePaused,
}: ScannerHudProps) {
  const insets = useSafeAreaInsets();
  const streamStatus = getScannerStatus({
    telemetry,
    isStreamEnabled,
    isPausedByUser,
    isPreviewLive,
    cameraError,
    interruption,
  });
  const trackingStatus = getTrackingStatus(tracking, isTrackingActive);
  const primaryStatus = choosePrimaryStatus(streamStatus, trackingStatus);

  const isLive = telemetry.phase === 'streaming';
  const droppedAndSkipped =
    telemetry.pipelineDroppedFrames + telemetry.runnerBusyDrops;
  // Progress and errors show at the top; the status and process prompt show
  // at the bottom (ProcessPrompt), so only one OCR card is visible at a time.
  const showOcrPanel =
    ocr.phase === 'capturing' ||
    ocr.phase === 'recognizing' ||
    ocr.phase === 'checking' ||
    ocr.phase === 'error';

  return (
    <View style={styles.root} pointerEvents="box-none">
      <View
        style={[styles.topSection, { paddingTop: insets.top + 12 }]}
        pointerEvents="box-none">
        <View style={styles.headerRow}>
          <View>
            <Text style={styles.eyebrow}>TIONG SENG</Text>
            <Text style={styles.appTitle}>Delivery Scanner</Text>
          </View>
          <View style={styles.phaseBadge}>
            <Text style={styles.phaseBadgeText}>PHASE 7 · VERIFY</Text>
          </View>
        </View>

        <View style={styles.liveStrip} testID="live-metrics">
          <View style={styles.livePill}>
            <Text style={styles.livePillLabel}>STREAM FPS</Text>
            <Text
              style={[styles.livePillValue, !isLive && styles.livePillIdle]}
              testID="live-stream-fps">
              {isLive ? telemetry.processedFps.toFixed(1) : '0.0'}
            </Text>
          </View>
          <View style={styles.livePill}>
            <Text style={styles.livePillLabel}>CONFIDENCE</Text>
            <Text style={styles.livePillValue} testID="live-confidence">
              {formatConfidence(tracking)}
            </Text>
          </View>
        </View>

        <View
          style={styles.statusCard}
          accessibilityLiveRegion="polite"
          testID="primary-status">
          <View
            style={[
              styles.statusDot,
              { backgroundColor: TONE_COLORS[primaryStatus.tone] },
            ]}
          />
          <View style={styles.statusCopy}>
            <Text
              style={[
                styles.statusTitle,
                { color: TONE_TEXT_COLORS[primaryStatus.tone] },
              ]}>
              {primaryStatus.title}
            </Text>
            <Text style={styles.statusDetail} numberOfLines={2}>
              {primaryStatus.detail}
            </Text>
          </View>
        </View>

        {showOcrPanel ? (
          <OcrPanel
            ocr={ocr}
            trackingState={tracking.state}
            isTrackingActive={isTrackingActive}
            isStreamEnabled={isStreamEnabled}
          />
        ) : null}
      </View>

      <ProcessPrompt
        phase={ocr.phase}
        status={ocr.doStatus}
        onProcess={ocr.processNow}
        onDismiss={ocr.dismissStatus}
      />

      <ScanButton
        phase={ocr.phase}
        canCapture={ocr.canCapture && isTrackingActive}
        onPress={() => ocr.captureNow(tracking.corners)}
      />

      <ProcessingDrawer
        title="Frame processing"
        summary={`${isLive ? telemetry.processedFps.toFixed(1) : '0.0'} fps · ${formatConfidence(tracking)} confidence`}>
        <Text style={styles.instruction}>
          {formatInstruction(tracking, isTrackingActive)}
        </Text>

        <View style={styles.metricsHeader}>
          <Text style={styles.sectionLabel}>LIVE STREAM</Text>
          <Text style={[styles.fps, !isLive && styles.fpsIdle]}>
            {isLive ? `${telemetry.processedFps.toFixed(1)} fps` : '0 fps'}
          </Text>
        </View>

        <View style={styles.metricsGrid}>
          <View style={styles.metricCell}>
            <Text style={styles.metricLabel}>Frame</Text>
            <Text style={styles.metricValue}>{formatFrame(telemetry)}</Text>
          </View>
          <View style={styles.metricCell}>
            <Text style={styles.metricLabel}>Processing</Text>
            <Text style={styles.metricValue}>{formatLatency(telemetry)}</Text>
          </View>
          <View style={styles.metricCell}>
            <Text style={styles.metricLabel}>Frames processed</Text>
            <Text style={styles.metricValue}>
              {telemetry.processedFrames}
            </Text>
          </View>
          <View style={styles.metricCell}>
            <Text style={styles.metricLabel}>Dropped / skipped</Text>
            <Text style={styles.metricValue}>{droppedAndSkipped}</Text>
          </View>
        </View>

        <Text style={styles.sampleText}>{formatSample(telemetry)}</Text>
        {telemetry.processingError !== null ? (
          <Text style={styles.errorText}>
            Analysis error: {telemetry.processingError}
          </Text>
        ) : null}

        <Text style={styles.targetText}>
          Target {STREAM_TARGET_RESOLUTION.width} ×{' '}
          {STREAM_TARGET_RESOLUTION.height} · {STREAM_TARGET_FPS} fps · YUV ·
          CV {TRACKING_TARGET_FPS} fps
        </Text>

        <View style={[styles.metricsHeader, styles.trackingHeader]}>
          <Text style={styles.sectionLabel}>DOCUMENT TRACKING</Text>
          <Text
            style={[
              styles.fps,
              (!isTrackingActive || tracking.corners === null) &&
                styles.fpsIdle,
            ]}>
            {formatTrackingFps(tracking, isTrackingActive)}
          </Text>
        </View>

        <View style={styles.metricsGrid}>
          <View style={styles.metricCell}>
            <Text style={styles.metricLabel}>Method</Text>
            <Text style={styles.metricValue}>{formatMethod(tracking)}</Text>
          </View>
          <View style={styles.metricCell}>
            <Text style={styles.metricLabel}>Orientation</Text>
            <Text style={styles.metricValue}>
              {formatRotation(tracking)}
            </Text>
          </View>
          <View style={styles.metricCell}>
            <Text style={styles.metricLabel}>Aspect / skew</Text>
            <Text style={styles.metricValue}>
              {formatAspectSkew(tracking)}
            </Text>
          </View>
          <View style={styles.metricCell}>
            <Text style={styles.metricLabel}>Confidence</Text>
            <Text style={styles.metricValue}>
              {formatConfidence(tracking)}
            </Text>
          </View>
        </View>

        <Pressable
          accessibilityRole="button"
          accessibilityLabel={isPausedByUser ? 'Resume stream' : 'Pause stream'}
          onPress={onTogglePaused}
          style={({ pressed }) => [
            styles.button,
            isPausedByUser && styles.buttonResume,
            pressed && styles.buttonPressed,
          ]}>
          <Text style={styles.buttonText}>
            {isPausedByUser ? 'Resume stream' : 'Pause stream'}
          </Text>
        </Pressable>

        <Text style={styles.phaseNote}>
          Skia draws the AR boundary over the live preview. After OCR, the
          review page shows the document data, the PO check and the confirm
          action.
        </Text>
      </ProcessingDrawer>
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    bottom: 0,
    left: 0,
    position: 'absolute',
    right: 0,
    top: 0,
  },
  topSection: {
    gap: 8,
    left: 0,
    paddingHorizontal: 16,
    position: 'absolute',
    right: 0,
    top: 0,
  },
  headerRow: {
    alignItems: 'center',
    flexDirection: 'row',
    gap: 12,
    justifyContent: 'space-between',
  },
  eyebrow: {
    color: '#a7f3d0',
    fontSize: 10,
    fontWeight: '700',
    letterSpacing: 1.6,
  },
  appTitle: {
    color: '#ffffff',
    fontSize: 20,
    fontWeight: '700',
    marginTop: 2,
  },
  phaseBadge: {
    backgroundColor: 'rgba(6, 78, 59, 0.82)',
    borderColor: 'rgba(167, 243, 208, 0.45)',
    borderRadius: 999,
    borderWidth: 1,
    paddingHorizontal: 10,
    paddingVertical: 5,
  },
  phaseBadgeText: {
    color: '#d1fae5',
    fontSize: 10,
    fontWeight: '700',
    letterSpacing: 0.8,
  },
  liveStrip: {
    flexDirection: 'row',
    gap: 8,
  },
  livePill: {
    alignItems: 'center',
    backgroundColor: 'rgba(2, 15, 13, 0.82)',
    borderColor: 'rgba(255, 255, 255, 0.14)',
    borderRadius: 12,
    borderWidth: 1,
    flexDirection: 'row',
    gap: 8,
    paddingHorizontal: 12,
    paddingVertical: 7,
  },
  livePillLabel: {
    color: '#94a3b8',
    fontSize: 9,
    fontWeight: '700',
    letterSpacing: 1.1,
  },
  livePillValue: {
    color: '#86efac',
    fontSize: 15,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  livePillIdle: {
    color: '#94a3b8',
  },
  statusCard: {
    alignItems: 'flex-start',
    backgroundColor: 'rgba(2, 15, 13, 0.82)',
    borderColor: 'rgba(255, 255, 255, 0.14)',
    borderRadius: 16,
    borderWidth: 1,
    flexDirection: 'row',
    gap: 12,
    paddingHorizontal: 14,
    paddingVertical: 10,
  },
  statusDot: {
    borderRadius: 6,
    height: 12,
    marginTop: 3,
    width: 12,
  },
  statusCopy: {
    flex: 1,
    gap: 2,
  },
  statusTitle: {
    fontSize: 15,
    fontWeight: '700',
  },
  statusDetail: {
    color: '#d7e3df',
    fontSize: 12,
    lineHeight: 17,
  },
  instruction: {
    color: '#f1f5f9',
    fontSize: 14,
    fontWeight: '600',
    lineHeight: 20,
    marginBottom: 12,
  },
  metricsHeader: {
    alignItems: 'center',
    flexDirection: 'row',
    justifyContent: 'space-between',
    marginBottom: 8,
  },
  trackingHeader: {
    marginTop: 14,
  },
  sectionLabel: {
    color: '#94a3b8',
    fontSize: 10,
    fontWeight: '700',
    letterSpacing: 1.4,
  },
  fps: {
    color: '#86efac',
    fontSize: 15,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  fpsIdle: {
    color: '#94a3b8',
  },
  metricsGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    rowGap: 10,
  },
  metricCell: {
    width: '50%',
    paddingRight: 8,
  },
  metricLabel: {
    color: '#94a3b8',
    fontSize: 11,
    marginBottom: 2,
  },
  metricValue: {
    color: '#f8fafc',
    fontSize: 16,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  sampleText: {
    color: '#cbd5e1',
    fontSize: 12,
    marginTop: 12,
  },
  errorText: {
    color: '#fca5a5',
    fontSize: 12,
    marginTop: 6,
  },
  targetText: {
    color: '#94a3b8',
    fontSize: 12,
    marginTop: 4,
  },
  button: {
    alignItems: 'center',
    backgroundColor: '#e2e8f0',
    borderRadius: 12,
    justifyContent: 'center',
    marginTop: 14,
    minHeight: 46,
    paddingHorizontal: 16,
  },
  buttonResume: {
    backgroundColor: '#4ade80',
  },
  buttonPressed: {
    opacity: 0.8,
  },
  buttonText: {
    color: '#052e23',
    fontSize: 15,
    fontWeight: '700',
  },
  phaseNote: {
    color: '#94a3b8',
    fontSize: 11,
    lineHeight: 15,
    marginTop: 10,
    marginBottom: 6,
    textAlign: 'center',
  },
});
