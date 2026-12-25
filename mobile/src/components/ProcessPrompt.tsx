import React, { useEffect, useState } from 'react';
import {
  ActivityIndicator,
  Pressable,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import {
  canProcess,
  savedDeliveryLine,
  STATUS_COLORS,
  type DoStatus,
} from '../ocr/doStatus';
import type { OcrPhase } from '../ocr/types';

interface ProcessPromptProps {
  phase: OcrPhase;
  status: DoStatus | null;
  onProcess: () => void;
  onDismiss: () => void;
}

/** The info card for an already saved DO hides itself after this long. */
export const SAVED_INFO_VISIBLE_MS = 5000;

function promptCopy(status: DoStatus): { title: string; detail: string } {
  const supplier = status.supplierName ?? 'Supplier not read';
  switch (status.kind) {
    case 'unclear':
      return {
        title: 'DO number unclear',
        detail: 'Process it anyway? The server reads the full page and skips it if it is a duplicate.',
      };
    case 'offline':
      return {
        title: status.doNumber !== null ? `Can't check DO ${status.doNumber}` : "Can't check this DO",
        detail: 'The server could not be reached. You can still process it and check every field.',
      };
    default:
      return {
        title: status.doNumber !== null ? `Process DO ${status.doNumber}?` : 'Process this DO?',
        detail: supplier,
      };
  }
}

/**
 * Small card above the scan button after a quick scan. It is not a modal: the
 * camera, the AR label and the scan button keep working, so the worker can
 * ignore it and scan the next DO.
 *
 * - Unprocessed, unclear or offline: asks "Process this DO?" with two large
 *   buttons (easy to hit with gloves or an unsteady hand).
 * - Already saved: one line about the saved record, hidden after a few seconds.
 * - Processing: a spinner, and a note that the phone can be lowered.
 */
export function ProcessPrompt({ phase, status, onProcess, onDismiss }: ProcessPromptProps) {
  const insets = useSafeAreaInsets();
  const [isInfoHidden, setIsInfoHidden] = useState(false);
  const isSaved = status !== null && !canProcess(status.kind);

  useEffect(() => {
    setIsInfoHidden(false);
    if (!isSaved) {
      return undefined;
    }
    const timer = setTimeout(() => setIsInfoHidden(true), SAVED_INFO_VISIBLE_MS);
    return () => clearTimeout(timer);
  }, [status, isSaved]);

  if (status === null || (phase !== 'status' && phase !== 'processing')) {
    return null;
  }
  if (isSaved && isInfoHidden) {
    return null;
  }

  const color = STATUS_COLORS[status.kind];
  const bottom = Math.max(insets.bottom, 8) + 84 + 140;

  let content: React.ReactNode;
  if (phase === 'processing') {
    content = (
      <View style={styles.row}>
        <ActivityIndicator color="#e2e8f0" />
        <View style={[styles.copy, styles.copyAfterSpinner]}>
          <Text style={styles.title}>Reading details…</Text>
          <Text style={styles.detail}>You can lower the phone. The review page opens when ready.</Text>
        </View>
      </View>
    );
  } else if (isSaved) {
    const titles: Record<string, string> = {
      processed: `DO ${status.doNumber ?? ''} already processed`,
      needs_review: `DO ${status.doNumber ?? ''} saved, waiting for office review`,
      rejected: `DO ${status.doNumber ?? ''} was rejected by the office`,
    };
    content = (
      <View style={styles.copy}>
        <Text style={styles.title}>{titles[status.kind]}</Text>
        {status.delivery !== null ? (
          <Text style={styles.detail} numberOfLines={2}>
            {savedDeliveryLine(status.delivery)}
          </Text>
        ) : null}
      </View>
    );
  } else {
    const copy = promptCopy(status);
    content = (
      <>
        <View style={styles.copy}>
          <Text style={styles.title}>{copy.title}</Text>
          <Text style={styles.detail} numberOfLines={3}>
            {copy.detail}
          </Text>
        </View>
        <View style={styles.actions}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Not now"
            onPress={onDismiss}
            testID="process-dismiss"
            style={({ pressed }) => [
              styles.button,
              styles.secondary,
              pressed && styles.pressed,
            ]}>
            <Text style={styles.secondaryText}>Not now</Text>
          </Pressable>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Process this delivery order"
            onPress={onProcess}
            testID="process-confirm"
            style={({ pressed }) => [
              styles.button,
              { backgroundColor: color },
              pressed && styles.pressed,
            ]}>
            <Text style={styles.primaryText}>Process</Text>
          </Pressable>
        </View>
      </>
    );
  }

  return (
    <View
      style={[styles.card, { bottom, borderColor: color }]}
      accessibilityLiveRegion="polite"
      testID="process-prompt">
      {content}
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    backgroundColor: 'rgba(2, 15, 13, 0.9)',
    borderRadius: 18,
    borderWidth: 2,
    left: 16,
    padding: 16,
    position: 'absolute',
    right: 16,
  },
  row: {
    alignItems: 'center',
    flexDirection: 'row',
  },
  copy: {
    flex: 1,
  },
  copyAfterSpinner: {
    marginLeft: 14,
  },
  title: {
    color: '#f8fafc',
    fontSize: 18,
    fontWeight: '700',
  },
  detail: {
    color: '#cbd5e1',
    fontSize: 14,
    marginTop: 4,
  },
  actions: {
    flexDirection: 'row',
    marginTop: 14,
  },
  button: {
    alignItems: 'center',
    borderRadius: 14,
    flex: 1,
    justifyContent: 'center',
    marginHorizontal: 5,
    minHeight: 56,
  },
  secondary: {
    backgroundColor: 'rgba(148, 163, 184, 0.22)',
  },
  pressed: {
    opacity: 0.75,
  },
  primaryText: {
    color: '#03120f',
    fontSize: 18,
    fontWeight: '800',
  },
  secondaryText: {
    color: '#e2e8f0',
    fontSize: 18,
    fontWeight: '700',
  },
});
