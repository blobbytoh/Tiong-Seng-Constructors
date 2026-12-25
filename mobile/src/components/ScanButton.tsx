import React from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import type { OcrPhase } from '../ocr/types';

interface ScanButtonProps {
  phase: OcrPhase;
  /** True when a locked document boundary allows a capture. */
  canCapture: boolean;
  onPress: () => void;
}

const BUSY_PHASES: OcrPhase[] = ['capturing', 'recognizing', 'checking', 'processing'];

function getHint(phase: OcrPhase, canCapture: boolean): string {
  if (phase === 'capturing') {
    return 'Capturing… hold steady';
  }
  if (phase === 'recognizing') {
    return 'Reading DO number…';
  }
  if (phase === 'checking') {
    return 'Checking DO…';
  }
  if (phase === 'processing') {
    return 'Processing… you can lower the phone';
  }
  if (phase === 'status') {
    return canCapture ? 'Tap to scan another DO' : 'Point at the next DO to scan it';
  }
  if (canCapture) {
    return 'Tap to scan';
  }
  return 'Align the document until the boundary turns green';
}

/**
 * Shutter button that starts a delivery order scan. Scanning never starts on
 * its own. The button stays visible and is enabled only while the document
 * boundary is locked, so the capture can be cropped to the page.
 */
export function ScanButton({ phase, canCapture, onPress }: ScanButtonProps) {
  const insets = useSafeAreaInsets();
  const isBusy = BUSY_PHASES.includes(phase);
  if (phase === 'done') {
    return null;
  }
  const isEnabled = canCapture && !isBusy;

  return (
    <View
      style={[styles.root, { bottom: Math.max(insets.bottom, 8) + 84 }]}
      pointerEvents="box-none"
      testID="scan-button-area">
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Scan document"
        accessibilityState={{ disabled: !isEnabled, busy: isBusy }}
        disabled={!isEnabled}
        onPress={onPress}
        testID="scan-button"
        style={({ pressed }) => [
          styles.outer,
          isEnabled ? styles.outerReady : styles.outerDisabled,
          pressed && styles.outerPressed,
        ]}>
        <View
          style={[
            styles.inner,
            isEnabled ? styles.innerReady : styles.innerDisabled,
          ]}>
          {isBusy ? <ActivityIndicator color="#03120f" /> : null}
        </View>
      </Pressable>
      <Text style={styles.hint} numberOfLines={2}>
        {getHint(phase, canCapture)}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    alignItems: 'center',
    left: 0,
    position: 'absolute',
    right: 0,
  },
  outer: {
    alignItems: 'center',
    borderRadius: 40,
    borderWidth: 4,
    height: 80,
    justifyContent: 'center',
    width: 80,
  },
  outerReady: {
    borderColor: '#4ade80',
  },
  outerDisabled: {
    borderColor: 'rgba(203, 213, 225, 0.5)',
  },
  outerPressed: {
    transform: [{ scale: 0.94 }],
  },
  inner: {
    alignItems: 'center',
    borderRadius: 31,
    height: 62,
    justifyContent: 'center',
    width: 62,
  },
  innerReady: {
    backgroundColor: '#f0fdf4',
  },
  innerDisabled: {
    backgroundColor: 'rgba(203, 213, 225, 0.35)',
  },
  hint: {
    backgroundColor: 'rgba(3, 18, 15, 0.72)',
    borderRadius: 12,
    color: '#e2e8f0',
    fontSize: 13,
    marginTop: 10,
    maxWidth: 280,
    overflow: 'hidden',
    paddingHorizontal: 12,
    paddingVertical: 6,
    textAlign: 'center',
  },
});
