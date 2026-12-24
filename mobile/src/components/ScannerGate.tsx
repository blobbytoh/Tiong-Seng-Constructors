import React from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

interface ScannerGateProps {
  hasPermission: boolean;
  canRequestPermission: boolean;
  onRequestPermission: () => void;
  onOpenSettings: () => void;
}

/**
 * Shown only when the camera cannot be opened: permission is missing, or the
 * device has no usable back camera. The scanner UI replaces this once ready.
 */
export function ScannerGate({
  hasPermission,
  canRequestPermission,
  onRequestPermission,
  onOpenSettings,
}: ScannerGateProps) {
  const insets = useSafeAreaInsets();

  if (hasPermission) {
    return (
      <View
        style={[
          styles.container,
          {
            paddingTop: insets.top + 24,
            paddingBottom: insets.bottom + 24,
          },
        ]}>
        <View style={styles.card}>
          <Text style={styles.eyebrow}>TIONG SENG · DELIVERY SCANNER</Text>
          <Text style={styles.title}>No back camera found</Text>
          <Text style={styles.body}>
            This device does not report a usable back camera. Use a phone with a
            working rear camera to scan delivery orders.
          </Text>
        </View>
      </View>
    );
  }

  return (
    <View
      style={[
        styles.container,
        {
          paddingTop: insets.top + 24,
          paddingBottom: insets.bottom + 24,
        },
      ]}>
      <View style={styles.card}>
        <Text style={styles.eyebrow}>TIONG SENG · DELIVERY SCANNER</Text>
        <Text style={styles.title}>Camera access is needed</Text>
        <Text style={styles.body}>
          The scanner keeps the camera on so you can point it at a delivery
          order without taking a photo first. Allow camera access to continue.
        </Text>

        <Pressable
          accessibilityRole="button"
          onPress={
            canRequestPermission ? onRequestPermission : onOpenSettings
          }
          style={({ pressed }) => [
            styles.button,
            pressed && styles.buttonPressed,
          ]}>
          <Text style={styles.buttonText}>
            {canRequestPermission ? 'Allow camera' : 'Open settings'}
          </Text>
        </Pressable>

        {!canRequestPermission ? (
          <Text style={styles.hint}>
            Camera access was turned off. Enable it in the phone settings, then
            return to the app.
          </Text>
        ) : null}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    backgroundColor: '#03120f',
    flex: 1,
    justifyContent: 'center',
    paddingHorizontal: 24,
  },
  card: {
    backgroundColor: '#0a211b',
    borderColor: 'rgba(167, 243, 208, 0.22)',
    borderRadius: 24,
    borderWidth: 1,
    padding: 24,
  },
  eyebrow: {
    color: '#a7f3d0',
    fontSize: 11,
    fontWeight: '700',
    letterSpacing: 1.4,
    marginBottom: 10,
  },
  title: {
    color: '#ffffff',
    fontSize: 24,
    fontWeight: '700',
    lineHeight: 30,
    marginBottom: 10,
  },
  body: {
    color: '#d7e3df',
    fontSize: 15,
    lineHeight: 22,
  },
  button: {
    alignItems: 'center',
    backgroundColor: '#4ade80',
    borderRadius: 14,
    justifyContent: 'center',
    marginTop: 22,
    minHeight: 50,
    paddingHorizontal: 18,
  },
  buttonPressed: {
    opacity: 0.82,
  },
  buttonText: {
    color: '#052e23',
    fontSize: 16,
    fontWeight: '700',
  },
  hint: {
    color: '#94a3b8',
    fontSize: 13,
    lineHeight: 18,
    marginTop: 12,
  },
});
