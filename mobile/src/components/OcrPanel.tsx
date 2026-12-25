import React from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import type { ScannerTone } from '../camera/scannerStatus';
import type { TrackingState } from '../document/types';
import {
  getOcrStatus,
  summarizeScan,
  summarizeScanDetail,
} from '../ocr/ocrStatus';
import type { DocumentOcrController } from '../ocr/useDocumentOcr';

interface OcrPanelProps {
  ocr: DocumentOcrController;
  trackingState: TrackingState;
  isTrackingActive: boolean;
  isStreamEnabled: boolean;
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

/**
 * Compact OCR feedback card. Shows OCR progress, the extracted summary, and
 * one context action. Kept small so the camera preview and AR overlay stay
 * visible. When OCR finishes, the app opens the review page with the full
 * document data.
 */
export function OcrPanel({
  ocr,
  trackingState,
  isTrackingActive,
  isStreamEnabled,
}: OcrPanelProps) {
  const status = getOcrStatus({
    phase: ocr.phase,
    error: ocr.error,
    scan: ocr.scan,
    isStreamEnabled,
    isTrackingActive,
    trackingState,
  });
  const canReadNow =
    isStreamEnabled &&
    isTrackingActive &&
    trackingState === 'tracking' &&
    ocr.phase === 'idle';

  let action: { label: string; onPress: () => void } | null = null;
  if (ocr.phase === 'done') {
    action = { label: 'Scan next document', onPress: ocr.scanNext };
  } else if (ocr.phase === 'error') {
    action = { label: 'Try OCR again', onPress: ocr.captureNow };
  } else if (canReadNow) {
    action = { label: 'Read document now', onPress: ocr.captureNow };
  }

  return (
    <View
      style={styles.card}
      accessibilityLiveRegion="polite"
      testID="ocr-panel">
      <View style={styles.row}>
        <View
          style={[
            styles.dot,
            { backgroundColor: TONE_COLORS[status.tone] },
          ]}
        />
        <View style={styles.copy}>
          <Text
            style={[
              styles.title,
              { color: TONE_TEXT_COLORS[status.tone] },
            ]}>
            {status.title}
          </Text>
          <Text style={styles.detail} numberOfLines={2}>
            {status.detail}
          </Text>
        </View>
      </View>

      {ocr.scan !== null ? (
        <View style={styles.summary}>
          <Text style={styles.summaryTitle}>{summarizeScan(ocr.scan)}</Text>
          <Text style={styles.summaryDetail} numberOfLines={1}>
            {summarizeScanDetail(ocr.scan)}
          </Text>
          {ocr.scan.extracted.fields.poReference.value !== null ? (
            <Text style={styles.summaryDetail} numberOfLines={1}>
              PO {ocr.scan.extracted.fields.poReference.value}
            </Text>
          ) : null}
        </View>
      ) : null}

      {action !== null ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={action.label}
          onPress={action.onPress}
          style={({ pressed }) => [
            styles.button,
            pressed && styles.buttonPressed,
          ]}>
          <Text style={styles.buttonText}>{action.label}</Text>
        </Pressable>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    backgroundColor: 'rgba(2, 15, 13, 0.8)',
    borderColor: 'rgba(255, 255, 255, 0.14)',
    borderRadius: 16,
    borderWidth: 1,
    gap: 8,
    paddingHorizontal: 14,
    paddingVertical: 10,
  },
  row: {
    alignItems: 'flex-start',
    flexDirection: 'row',
    gap: 12,
  },
  dot: {
    borderRadius: 5,
    height: 10,
    marginTop: 4,
    width: 10,
  },
  copy: {
    flex: 1,
    gap: 2,
  },
  title: {
    fontSize: 14,
    fontWeight: '700',
  },
  detail: {
    color: '#d7e3df',
    fontSize: 12,
    lineHeight: 16,
  },
  summary: {
    borderTopColor: 'rgba(255, 255, 255, 0.10)',
    borderTopWidth: 1,
    gap: 2,
    paddingTop: 8,
  },
  summaryTitle: {
    color: '#e2e8f0',
    fontSize: 12,
    fontWeight: '700',
  },
  summaryDetail: {
    color: '#a7b8b3',
    fontSize: 11,
  },
  button: {
    alignItems: 'center',
    alignSelf: 'flex-start',
    backgroundColor: '#38bdf8',
    borderRadius: 10,
    justifyContent: 'center',
    minHeight: 36,
    paddingHorizontal: 14,
  },
  buttonPressed: {
    opacity: 0.8,
  },
  buttonText: {
    color: '#052e23',
    fontSize: 13,
    fontWeight: '700',
  },
});
