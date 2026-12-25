import React, { useEffect, useMemo, useState } from 'react';
import {
  BackHandler,
  Image,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import type { VerificationResult } from '../api/types';
import { exportScanForTesting } from '../ocr/exportScan';
import type {
  AiExtractionOutcome,
  ExtractionSource,
  StoredScan,
} from '../ocr/types';
import {
  REVIEW_FIELD_KEYS,
  REVIEW_FIELD_LABELS,
  type ReviewFieldKey,
} from '../review/reviewDraft';
import { useDeliveryReview } from '../review/useDeliveryReview';

interface DeliveryReviewScreenProps {
  scan: StoredScan;
  /** Close this page and start a fresh scan. */
  onScanNext: () => void;
}

const MATCH_TONE: Record<VerificationResult['matchStatus'], string> = {
  matched: '#4ade80',
  uncertain: '#fbbf24',
  unmatched: '#f87171',
};

const SEVERITY_COLOR: Record<string, string> = {
  info: '#38bdf8',
  warning: '#fbbf24',
  error: '#f87171',
};

function matchTitle(result: VerificationResult): string {
  if (result.matchStatus === 'matched') {
    return result.matchedPurchaseOrder
      ? `Matched ${result.matchedPurchaseOrder.poNumber}`
      : 'Matched a purchase order';
  }
  if (result.matchStatus === 'uncertain') {
    return result.matchedPurchaseOrder
      ? `Possible match ${result.matchedPurchaseOrder.poNumber}`
      : 'Uncertain purchase order match';
  }
  return 'No purchase order match';
}

const SOURCE_LABEL: Record<ExtractionSource, string | null> = {
  device: null,
  llm: 'AI',
  both: 'Phone + AI',
};

/** Text for the banner about the server's AI check, or null for old scans. */
export function aiNoticeText(outcome: AiExtractionOutcome | undefined): string | null {
  if (outcome === undefined) {
    return null;
  }
  switch (outcome.status) {
    case 'improved':
      return 'Read on the phone and checked by AI on the server.';
    case 'offline':
      return 'Offline result: the server could not be reached. Please check all fields.';
    case 'unavailable':
      return 'Phone-only result: the AI check is turned off on the server. Please check all fields.';
    default:
      return `Phone-only result: the AI check failed${
        outcome.message ? ` (${outcome.message})` : ''
      }. Please check all fields.`;
  }
}

function fileUri(path: string): string {
  return path.startsWith('file://') ? path : `file://${path}`;
}

/**
 * Phase 7 review and confirmation page. It opens automatically when OCR
 * finishes. The employee checks the extracted data, can correct it, sees the
 * PO verification result and discrepancies, and confirms the delivery.
 */
export function DeliveryReviewScreen({
  scan,
  onScanNext,
}: DeliveryReviewScreenProps) {
  const insets = useSafeAreaInsets();
  const controller = useDeliveryReview(scan);
  const [imageFailed, setImageFailed] = useState(false);
  const [isEditingServer, setIsEditingServer] = useState(false);
  const [serverInput, setServerInput] = useState(controller.serverUrl);
  const [exportMessage, setExportMessage] = useState<string | null>(null);

  useEffect(() => {
    if (!isEditingServer) {
      setServerInput(controller.serverUrl);
    }
  }, [controller.serverUrl, isEditingServer]);

  const isConfirmed = controller.confirmation.status === 'done';
  const isSubmitting = controller.confirmation.status === 'submitting';
  const isLocked = isConfirmed || isSubmitting;

  // Leave the page only when no confirmation request is in flight.
  const handleClose = () => {
    if (!isSubmitting) {
      onScanNext();
    }
  };

  // The hardware back button on Android closes the review page.
  useEffect(() => {
    const subscription = BackHandler.addEventListener(
      'hardwareBackPress',
      () => {
        if (!isSubmitting) {
          onScanNext();
        }
        return true;
      },
    );
    return () => subscription.remove();
  }, [onScanNext, isSubmitting]);

  const result = controller.verification.result;
  const record = controller.confirmation.record;
  const isChecking = controller.verification.status === 'loading';

  const canConfirm =
    !isConfirmed &&
    !isSubmitting &&
    !isChecking &&
    controller.verification.status === 'done' &&
    result !== null &&
    !controller.isVerificationStale &&
    controller.draftIssues.length === 0 &&
    (!result.requiresReview || controller.acknowledged);

  // Show the straightened page when there is one; the original stays saved.
  const shownImagePath = scan.rectifiedImagePath ?? scan.imagePath;
  const imageUri = useMemo(() => fileUri(shownImagePath), [shownImagePath]);
  const aiNotice = aiNoticeText(scan.aiExtraction);
  const headerDetail = `DO ${
    scan.extracted.fields.doNumber.value ?? 'not found'
  } · ${scan.extracted.fields.deliveryDate.value ?? 'no date'}`;

  const saveServer = async () => {
    const saved = await controller.applyServerUrl(serverInput);
    if (saved) {
      setIsEditingServer(false);
    }
  };

  return (
    <View style={styles.root}>
      <ScrollView
        contentContainerStyle={[
          styles.content,
          {
            paddingTop: insets.top + 12,
            paddingBottom: Math.max(insets.bottom, 16) + 28,
          },
        ]}
        keyboardShouldPersistTaps="handled"
        testID="delivery-review-screen">
        <View style={styles.headerRow}>
          <View style={styles.headerCopy}>
            <Text style={styles.eyebrow}>TIONG SENG</Text>
            <Text style={styles.title}>Check delivery</Text>
            <Text style={styles.headerDetail}>{headerDetail}</Text>
          </View>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Close and scan next"
            accessibilityState={{ disabled: isSubmitting }}
            disabled={isSubmitting}
            onPress={handleClose}
            style={[styles.closeButton, isSubmitting && styles.buttonDisabled]}
            testID="review-close">
            <Text style={styles.closeButtonText}>Close</Text>
          </Pressable>
        </View>

        <View style={styles.photoCard}>
          {imageFailed ? (
            <Text style={styles.bodyText}>
              The original photo is saved on this device. The image cannot be
              shown here.
            </Text>
          ) : (
            <Image
              source={{ uri: imageUri }}
              style={styles.photo}
              resizeMode="contain"
              onError={() => setImageFailed(true)}
              accessibilityLabel="Original delivery order photo"
            />
          )}
        </View>

        {__DEV__ ? (
          <Pressable
            accessibilityRole="button"
            onPress={() => {
              setExportMessage('Exporting…');
              exportScanForTesting(scan)
                .then(folder => setExportMessage(`Saved to ${folder}`))
                .catch(error =>
                  setExportMessage(
                    `Export failed: ${error instanceof Error ? error.message : String(error)}`,
                  ),
                );
            }}
            style={styles.linkButton}
            testID="export-scan">
            <Text style={styles.linkText}>
              {exportMessage ?? 'Export scan for OCR testing (dev build)'}
            </Text>
          </Pressable>
        ) : null}

        {aiNotice !== null ? (
          <View
            style={
              scan.aiExtraction?.status === 'improved'
                ? styles.aiInfoBox
                : styles.staleBox
            }
            testID="ai-extraction-notice">
            <Text
              style={
                scan.aiExtraction?.status === 'improved'
                  ? styles.helperText
                  : styles.staleText
              }>
              {aiNotice}
            </Text>
          </View>
        ) : null}

        <View style={styles.card} testID="verification-card">
          <Text style={styles.cardTitle}>Purchase order check</Text>

          {isChecking && result === null ? (
            <Text style={styles.bodyText}>
              {controller.isLoadingServer
                ? 'Loading the server address…'
                : 'Checking the delivery order against purchase orders…'}
            </Text>
          ) : null}
          {isChecking && result !== null ? (
            <Text style={styles.bodyText}>Re-checking the edited data…</Text>
          ) : null}

          {controller.verification.status === 'error' ? (
            <View style={styles.errorBox} testID="verification-error">
              <Text style={styles.errorTitle}>
                Could not check the purchase order
              </Text>
              <Text style={styles.errorText}>
                {controller.verification.error}
              </Text>
              <View style={styles.buttonRow}>
                <Pressable
                  accessibilityRole="button"
                  onPress={controller.recheck}
                  style={styles.smallPrimary}
                  testID="verification-retry">
                  <Text style={styles.smallPrimaryText}>Try again</Text>
                </Pressable>
                <Pressable
                  accessibilityRole="button"
                  onPress={() => setIsEditingServer(true)}
                  style={styles.smallButton}>
                  <Text style={styles.smallButtonText}>Server settings</Text>
                </Pressable>
              </View>
            </View>
          ) : null}

          {result !== null ? (
            <View>
              <View style={styles.resultHeader}>
                <View
                  style={[
                    styles.resultDot,
                    { backgroundColor: MATCH_TONE[result.matchStatus] },
                  ]}
                />
                <View style={styles.resultCopy}>
                  <Text style={styles.resultTitle}>{matchTitle(result)}</Text>
                  <Text style={styles.bodyText}>{result.summary}</Text>
                </View>
                <Text style={styles.scoreText}>
                  {Math.round(result.matchScore * 100)}%
                </Text>
              </View>

              {result.matchedPurchaseOrder !== null ? (
                <Text style={styles.resultMeta}>
                  PO {result.matchedPurchaseOrder.poNumber} ·{' '}
                  {result.matchedPurchaseOrder.supplierName} ·{' '}
                  {result.matchedPurchaseOrder.projectName} ·{' '}
                  {result.matchedPurchaseOrder.status.replace(/_/g, ' ')}
                </Text>
              ) : null}

              {result.discrepancies.length > 0 ? (
                <View style={styles.flagList}>
                  <Text style={styles.subLabel}>
                    FLAGS ({result.discrepancies.length})
                  </Text>
                  {result.discrepancies.map((entry, index) => (
                    <View
                      key={`${entry.code}-${index}`}
                      style={styles.flagRow}>
                      <View
                        style={[
                          styles.flagDot,
                          {
                            backgroundColor:
                              SEVERITY_COLOR[entry.severity] ?? '#94a3b8',
                          },
                        ]}
                      />
                      <Text style={styles.flagText}>{entry.message}</Text>
                    </View>
                  ))}
                </View>
              ) : (
                <Text style={styles.noFlagsText}>
                  No discrepancies or uncertain matches found.
                </Text>
              )}

              {result.missingInformation.length > 0 ? (
                <Text style={styles.missingText}>
                  Missing information: {result.missingInformation.join(', ')}
                </Text>
              ) : null}

              {controller.isVerificationStale ? (
                <View style={styles.staleBox} testID="stale-verification">
                  <Text style={styles.staleText}>
                    You changed the data. Check the PO match again before you
                    confirm.
                  </Text>
                  <Pressable
                    accessibilityRole="button"
                    onPress={controller.recheck}
                    style={styles.smallPrimary}
                    testID="recheck-button">
                    <Text style={styles.smallPrimaryText}>
                      Re-check PO match
                    </Text>
                  </Pressable>
                </View>
              ) : null}
            </View>
          ) : null}

          {isEditingServer ? (
            <View style={styles.serverBox}>
              <Text style={styles.subLabel}>SERVER ADDRESS</Text>
              <TextInput
                value={serverInput}
                onChangeText={setServerInput}
                autoCapitalize="none"
                autoCorrect={false}
                keyboardType="url"
                placeholder="http://192.168.1.20:8000"
                placeholderTextColor="#64748b"
                style={styles.input}
                testID="server-url-input"
              />
              {controller.serverError !== null ? (
                <Text style={styles.errorText}>
                  {controller.serverError}
                </Text>
              ) : null}
              <View style={styles.buttonRow}>
                <Pressable
                  accessibilityRole="button"
                  onPress={() => {
                    saveServer().catch(() => undefined);
                  }}
                  style={styles.smallPrimary}
                  testID="save-server-button">
                  <Text style={styles.smallPrimaryText}>Save and check</Text>
                </Pressable>
                <Pressable
                  accessibilityRole="button"
                  onPress={() => {
                    setIsEditingServer(false);
                    setServerInput(controller.serverUrl);
                  }}
                  style={styles.smallButton}>
                  <Text style={styles.smallButtonText}>Cancel</Text>
                </Pressable>
              </View>
              <Text style={styles.helperText}>
                Use the computer's Wi-Fi address and port 8000.
              </Text>
            </View>
          ) : (
            <Pressable
              accessibilityRole="button"
              onPress={() => setIsEditingServer(true)}
              style={styles.linkButton}
              testID="open-server-settings">
              <Text style={styles.linkText}>
                Server: {controller.serverUrl} · Change
              </Text>
            </Pressable>
          )}
        </View>

        <View style={styles.card}>
          <Text style={styles.cardTitle}>Delivery order data</Text>
          <Text style={styles.helperText}>
            Check each value against the paper. Correct it if it is wrong.
          </Text>
          {REVIEW_FIELD_KEYS.map(key => {
            const originalField = scan.extracted.fields[key];
            const wasMissing = originalField.value === null;
            const badge = wasMissing
              ? 'Not found'
              : originalField.needsReview
                ? 'Check'
                : null;
            const sourceLabel = SOURCE_LABEL[originalField.source ?? 'device'];
            // When the phone and the AI disagree, the server keeps both reads.
            const disagreement = originalField.needsReview
              ? (originalField.evidence ?? []).filter(line =>
                  /^(Phone|AI) read:/.test(line),
                )
              : [];
            return (
              <View key={key} style={styles.fieldBlock}>
                <View style={styles.fieldHeader}>
                  <Text style={styles.fieldLabel}>
                    {REVIEW_FIELD_LABELS[key]}
                  </Text>
                  <View style={styles.materialHeaderRight}>
                    {!wasMissing && sourceLabel !== null ? (
                      <Text style={[styles.badge, styles.badgeMuted]}>
                        {sourceLabel}
                      </Text>
                    ) : null}
                    {badge !== null ? (
                      <Text
                        style={[
                          styles.badge,
                          badge === 'Check'
                            ? styles.badgeWarn
                            : styles.badgeMuted,
                        ]}>
                        {badge}
                      </Text>
                    ) : null}
                  </View>
                </View>
                {disagreement.length > 0 ? (
                  <Text style={styles.staleText}>
                    {disagreement.join(' · ')}
                  </Text>
                ) : null}
                <TextInput
                  value={controller.draft.fields[key as ReviewFieldKey]}
                  onChangeText={value =>
                    controller.setFieldValue(key as ReviewFieldKey, value)
                  }
                  editable={!isLocked}
                  multiline={key === 'remarks'}
                  placeholder={wasMissing ? 'Not found on the paper' : ''}
                  placeholderTextColor="#64748b"
                  style={[
                    styles.input,
                    key === 'remarks' && styles.inputMultiline,
                  ]}
                  testID={`field-${key}`}
                />
              </View>
            );
          })}
        </View>

        <View style={styles.card}>
          <View style={styles.sectionHeaderRow}>
            <Text style={styles.cardTitle}>
              Materials ({controller.draft.materials.length})
            </Text>
            {!isLocked ? (
              <Pressable
                accessibilityRole="button"
                onPress={controller.addMaterial}
                style={styles.smallButton}
                testID="add-material">
                <Text style={styles.smallButtonText}>+ Add item</Text>
              </Pressable>
            ) : null}
          </View>

          {controller.draft.materials.length === 0 ? (
            <Text style={styles.bodyText}>
              No material lines were found. Add an item if the paper shows one.
            </Text>
          ) : null}

          {controller.draft.materials.map((material, index) => {
            const originalMaterial = scan.extracted.materials[index];
            return (
              <View key={material.key} style={styles.materialCard}>
                <View style={styles.fieldHeader}>
                  <Text style={styles.materialTitle}>Item {index + 1}</Text>
                  <View style={styles.materialHeaderRight}>
                    {originalMaterial?.needsReview ? (
                      <Text style={[styles.badge, styles.badgeWarn]}>
                        Check
                      </Text>
                    ) : null}
                    {!isLocked ? (
                      <Pressable
                        accessibilityRole="button"
                        accessibilityLabel={`Remove item ${index + 1}`}
                        onPress={() => controller.removeMaterial(material.key)}
                        style={styles.removeButton}
                        testID={`remove-material-${index}`}>
                        <Text style={styles.removeButtonText}>Remove</Text>
                      </Pressable>
                    ) : null}
                  </View>
                </View>

                <Text style={styles.fieldLabel}>Description</Text>
                <TextInput
                  value={material.description}
                  onChangeText={value =>
                    controller.setMaterialValue(
                      material.key,
                      'description',
                      value,
                    )
                  }
                  editable={!isLocked}
                  placeholder="Item description"
                  placeholderTextColor="#64748b"
                  style={styles.input}
                  testID={`material-${index}-description`}
                />

                <View style={styles.twoColumnRow}>
                  <View style={styles.halfColumn}>
                    <Text style={styles.fieldLabel}>Code</Text>
                    <TextInput
                      value={material.code}
                      onChangeText={value =>
                        controller.setMaterialValue(material.key, 'code', value)
                      }
                      editable={!isLocked}
                      autoCapitalize="characters"
                      autoCorrect={false}
                      placeholder="Code"
                      placeholderTextColor="#64748b"
                      style={styles.input}
                      testID={`material-${index}-code`}
                    />
                  </View>
                  <View style={styles.halfColumn}>
                    <Text style={styles.fieldLabel}>
                      Specification <Text style={styles.optionalLabel}>(optional)</Text>
                    </Text>
                    <TextInput
                      value={material.specification}
                      onChangeText={value =>
                        controller.setMaterialValue(
                          material.key,
                          'specification',
                          value,
                        )
                      }
                      editable={!isLocked}
                      placeholder="Leave blank if none"
                      placeholderTextColor="#64748b"
                      style={styles.input}
                      testID={`material-${index}-specification`}
                    />
                  </View>
                </View>

                <View style={styles.twoColumnRow}>
                  <View style={styles.halfColumn}>
                    <Text style={styles.fieldLabel}>Quantity</Text>
                    <TextInput
                      value={material.quantity}
                      onChangeText={value =>
                        controller.setMaterialValue(
                          material.key,
                          'quantity',
                          value,
                        )
                      }
                      editable={!isLocked}
                      keyboardType="decimal-pad"
                      placeholder="0"
                      placeholderTextColor="#64748b"
                      style={styles.input}
                      testID={`material-${index}-quantity`}
                    />
                  </View>
                  <View style={styles.halfColumn}>
                    <Text style={styles.fieldLabel}>Unit</Text>
                    <TextInput
                      value={material.unit}
                      onChangeText={value =>
                        controller.setMaterialValue(material.key, 'unit', value)
                      }
                      editable={!isLocked}
                      autoCapitalize="none"
                      autoCorrect={false}
                      placeholder="bags, tonne, m3"
                      placeholderTextColor="#64748b"
                      style={styles.input}
                      testID={`material-${index}-unit`}
                    />
                  </View>
                </View>

                {originalMaterial?.rawText ? (
                  <Text style={styles.rawLine} numberOfLines={2}>
                    OCR: {originalMaterial.rawText}
                  </Text>
                ) : null}
              </View>
            );
          })}
        </View>

        {scan.extracted.otherInformation.length > 0 ? (
          <View style={styles.card}>
            <Text style={styles.cardTitle}>Other text on the document</Text>
            {scan.extracted.otherInformation.map((field, index) =>
              field.value !== null ? (
                <Text key={`other-${index}`} style={styles.bodyText}>
                  • {field.value}
                </Text>
              ) : null,
            )}
          </View>
        ) : null}

        <View style={styles.card} testID="confirm-card">
          {isConfirmed && record !== null ? (
            <View testID="confirmation-result">
              <Text style={styles.successTitle}>
                {record.status === 'flagged'
                  ? 'Delivery saved for review'
                  : 'Delivery confirmed'}
              </Text>
              <Text style={styles.bodyText}>
                Record #{record.id} is saved on the server.{' '}
                {record.status === 'flagged'
                  ? 'The PO is not changed until a reviewer approves the flagged delivery.'
                  : record.poUpdateApplied
                    ? 'The PO quantities and status are updated.'
                    : 'No PO quantities were changed.'}
              </Text>
              {record.matchedPoNumber !== null ? (
                <Text style={styles.bodyText}>
                  Matched PO: {record.matchedPoNumber}
                  {record.matchedPoStatus !== null
                    ? ` (${record.matchedPoStatus.replace(/_/g, ' ')})`
                    : ''}
                </Text>
              ) : null}
              <Text style={styles.helperText}>
                The original document, extracted data and verification result
                are stored on the server and on this phone.
              </Text>
              <Pressable
                accessibilityRole="button"
                onPress={onScanNext}
                style={styles.primaryButton}
                testID="scan-next-done">
                <Text style={styles.primaryButtonText}>
                  Scan next document
                </Text>
              </Pressable>
            </View>
          ) : (
            <View>
              <Text style={styles.cardTitle}>Confirm delivery</Text>

              {result?.requiresReview === true ? (
                <Pressable
                  accessibilityRole="checkbox"
                  accessibilityState={{ checked: controller.acknowledged }}
                  onPress={() =>
                    controller.setAcknowledged(!controller.acknowledged)
                  }
                  style={styles.checkRow}
                  testID="acknowledge-toggle">
                  <View
                    style={[
                      styles.checkbox,
                      controller.acknowledged && styles.checkboxChecked,
                    ]}>
                    <Text style={styles.checkmark}>
                      {controller.acknowledged ? '✓' : ''}
                    </Text>
                  </View>
                  <Text style={styles.checkText}>
                    I reviewed the flagged items. Submit this delivery for
                    review.
                  </Text>
                </Pressable>
              ) : null}

              {controller.draftIssues.length > 0 ? (
                <View style={styles.errorBox}>
                  <Text style={styles.errorText}>
                    {controller.draftIssues[0]}
                  </Text>
                </View>
              ) : null}

              {controller.isVerificationStale ? (
                <Text style={styles.helperText}>
                  Re-check the PO match after your edits to enable confirmation.
                </Text>
              ) : null}

              {controller.confirmation.status === 'error' &&
              controller.confirmation.error !== null ? (
                <View style={styles.errorBox} testID="confirmation-error">
                  <Text style={styles.errorText}>
                    {controller.confirmation.error}
                  </Text>
                </View>
              ) : null}

              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Confirm delivery"
                accessibilityState={{
                  disabled: !canConfirm,
                  busy: isSubmitting,
                }}
                disabled={!canConfirm}
                onPress={controller.confirm}
                style={({ pressed }) => [
                  styles.primaryButton,
                  !canConfirm && styles.buttonDisabled,
                  pressed && canConfirm && styles.buttonPressed,
                ]}
                testID="confirm-delivery-button">
                <Text style={styles.primaryButtonText}>
                  {isSubmitting ? 'Saving delivery…' : 'Confirm delivery'}
                </Text>
              </Pressable>

              <Pressable
                accessibilityRole="button"
                accessibilityState={{ disabled: isSubmitting }}
                disabled={isSubmitting}
                onPress={handleClose}
                style={[styles.secondaryButton, isSubmitting && styles.buttonDisabled]}
                testID="scan-next-cancel">
                <Text style={styles.secondaryButtonText}>
                  Cancel and scan next
                </Text>
              </Pressable>
            </View>
          )}
        </View>
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    backgroundColor: '#03120f',
    flex: 1,
  },
  content: {
    gap: 12,
    paddingHorizontal: 16,
  },
  headerRow: {
    alignItems: 'flex-start',
    flexDirection: 'row',
    gap: 12,
    justifyContent: 'space-between',
  },
  headerCopy: {
    flex: 1,
  },
  eyebrow: {
    color: '#a7f3d0',
    fontSize: 10,
    fontWeight: '700',
    letterSpacing: 1.6,
  },
  title: {
    color: '#ffffff',
    fontSize: 22,
    fontWeight: '700',
    marginTop: 2,
  },
  headerDetail: {
    color: '#94a3b8',
    fontSize: 12,
    marginTop: 3,
  },
  closeButton: {
    borderColor: 'rgba(255, 255, 255, 0.2)',
    borderRadius: 10,
    borderWidth: 1,
    paddingHorizontal: 12,
    paddingVertical: 8,
  },
  closeButtonText: {
    color: '#e2e8f0',
    fontSize: 13,
    fontWeight: '700',
  },
  photoCard: {
    backgroundColor: '#0a1915',
    borderColor: 'rgba(255, 255, 255, 0.12)',
    borderRadius: 16,
    borderWidth: 1,
    justifyContent: 'center',
    minHeight: 120,
    overflow: 'hidden',
    padding: 6,
  },
  photo: {
    height: 200,
    width: '100%',
  },
  card: {
    backgroundColor: '#0a1915',
    borderColor: 'rgba(255, 255, 255, 0.12)',
    borderRadius: 16,
    borderWidth: 1,
    gap: 8,
    padding: 14,
  },
  cardTitle: {
    color: '#e2e8f0',
    fontSize: 15,
    fontWeight: '700',
  },
  sectionHeaderRow: {
    alignItems: 'center',
    flexDirection: 'row',
    justifyContent: 'space-between',
    gap: 8,
  },
  bodyText: {
    color: '#cbd5e1',
    fontSize: 13,
    lineHeight: 18,
  },
  helperText: {
    color: '#94a3b8',
    fontSize: 12,
    lineHeight: 16,
  },
  subLabel: {
    color: '#94a3b8',
    fontSize: 10,
    fontWeight: '700',
    letterSpacing: 1.2,
  },
  resultHeader: {
    alignItems: 'flex-start',
    flexDirection: 'row',
    gap: 10,
    marginTop: 4,
  },
  resultDot: {
    borderRadius: 6,
    height: 12,
    marginTop: 4,
    width: 12,
  },
  resultCopy: {
    flex: 1,
    gap: 2,
  },
  resultTitle: {
    color: '#f8fafc',
    fontSize: 15,
    fontWeight: '700',
  },
  scoreText: {
    color: '#86efac',
    fontSize: 15,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  resultMeta: {
    color: '#a7b8b3',
    fontSize: 12,
    lineHeight: 17,
    marginTop: 6,
  },
  flagList: {
    borderTopColor: 'rgba(255, 255, 255, 0.1)',
    borderTopWidth: 1,
    gap: 6,
    marginTop: 10,
    paddingTop: 10,
  },
  flagRow: {
    alignItems: 'flex-start',
    flexDirection: 'row',
    gap: 8,
  },
  flagDot: {
    borderRadius: 4,
    height: 8,
    marginTop: 5,
    width: 8,
  },
  flagText: {
    color: '#d7e3df',
    flex: 1,
    fontSize: 12,
    lineHeight: 17,
  },
  noFlagsText: {
    color: '#86efac',
    fontSize: 12,
    marginTop: 8,
  },
  missingText: {
    color: '#94a3b8',
    fontSize: 12,
    marginTop: 8,
  },
  staleBox: {
    backgroundColor: 'rgba(251, 191, 36, 0.1)',
    borderColor: 'rgba(251, 191, 36, 0.4)',
    borderRadius: 10,
    borderWidth: 1,
    gap: 8,
    marginTop: 10,
    padding: 10,
  },
  aiInfoBox: {
    backgroundColor: 'rgba(148, 163, 184, 0.08)',
    borderColor: 'rgba(148, 163, 184, 0.3)',
    borderRadius: 10,
    borderWidth: 1,
    padding: 10,
  },
  staleText: {
    color: '#fde68a',
    fontSize: 12,
    lineHeight: 17,
  },
  errorBox: {
    backgroundColor: 'rgba(248, 113, 113, 0.1)',
    borderColor: 'rgba(248, 113, 113, 0.4)',
    borderRadius: 10,
    borderWidth: 1,
    gap: 4,
    marginTop: 6,
    padding: 10,
  },
  errorTitle: {
    color: '#fca5a5',
    fontSize: 13,
    fontWeight: '700',
  },
  errorText: {
    color: '#fca5a5',
    fontSize: 12,
    lineHeight: 17,
  },
  buttonRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
    marginTop: 8,
  },
  smallPrimary: {
    alignItems: 'center',
    alignSelf: 'flex-start',
    backgroundColor: '#38bdf8',
    borderRadius: 9,
    justifyContent: 'center',
    minHeight: 34,
    paddingHorizontal: 12,
  },
  smallPrimaryText: {
    color: '#052e23',
    fontSize: 12,
    fontWeight: '700',
  },
  smallButton: {
    alignItems: 'center',
    alignSelf: 'flex-start',
    borderColor: 'rgba(255, 255, 255, 0.2)',
    borderRadius: 9,
    borderWidth: 1,
    justifyContent: 'center',
    minHeight: 34,
    paddingHorizontal: 12,
  },
  smallButtonText: {
    color: '#e2e8f0',
    fontSize: 12,
    fontWeight: '700',
  },
  linkButton: {
    marginTop: 4,
    paddingVertical: 4,
  },
  linkText: {
    color: '#7dd3fc',
    fontSize: 11,
  },
  serverBox: {
    borderTopColor: 'rgba(255, 255, 255, 0.1)',
    borderTopWidth: 1,
    gap: 6,
    marginTop: 8,
    paddingTop: 10,
  },
  fieldBlock: {
    gap: 4,
    marginTop: 6,
  },
  fieldHeader: {
    alignItems: 'center',
    flexDirection: 'row',
    justifyContent: 'space-between',
    gap: 8,
  },
  fieldLabel: {
    color: '#94a3b8',
    fontSize: 11,
    fontWeight: '600',
    marginTop: 4,
  },
  optionalLabel: {
    color: '#64748b',
    fontWeight: '400',
  },

  badge: {
    borderRadius: 999,
    borderWidth: 1,
    fontSize: 10,
    fontWeight: '700',
    overflow: 'hidden',
    paddingHorizontal: 8,
    paddingVertical: 2,
  },
  badgeWarn: {
    borderColor: 'rgba(251, 191, 36, 0.5)',
    color: '#fde68a',
  },
  badgeMuted: {
    borderColor: 'rgba(148, 163, 184, 0.5)',
    color: '#cbd5e1',
  },
  input: {
    backgroundColor: 'rgba(255, 255, 255, 0.06)',
    borderColor: 'rgba(255, 255, 255, 0.16)',
    borderRadius: 10,
    borderWidth: 1,
    color: '#f8fafc',
    fontSize: 14,
    minHeight: 42,
    paddingHorizontal: 10,
    paddingVertical: 8,
  },
  inputMultiline: {
    minHeight: 64,
    textAlignVertical: 'top',
  },
  materialCard: {
    backgroundColor: 'rgba(255, 255, 255, 0.03)',
    borderColor: 'rgba(255, 255, 255, 0.1)',
    borderRadius: 12,
    borderWidth: 1,
    gap: 2,
    marginTop: 8,
    padding: 10,
  },
  materialTitle: {
    color: '#e2e8f0',
    fontSize: 13,
    fontWeight: '700',
  },
  materialHeaderRight: {
    alignItems: 'center',
    flexDirection: 'row',
    gap: 8,
  },
  removeButton: {
    paddingHorizontal: 6,
    paddingVertical: 2,
  },
  removeButtonText: {
    color: '#fca5a5',
    fontSize: 12,
    fontWeight: '700',
  },
  twoColumnRow: {
    flexDirection: 'row',
    gap: 8,
  },
  halfColumn: {
    flex: 1,
    gap: 2,
  },
  rawLine: {
    color: '#64748b',
    fontSize: 10,
    lineHeight: 14,
    marginTop: 6,
  },
  checkRow: {
    alignItems: 'flex-start',
    flexDirection: 'row',
    gap: 10,
    marginBottom: 4,
    paddingVertical: 4,
  },
  checkbox: {
    alignItems: 'center',
    borderColor: 'rgba(255, 255, 255, 0.35)',
    borderRadius: 6,
    borderWidth: 1,
    height: 22,
    justifyContent: 'center',
    marginTop: 1,
    width: 22,
  },
  checkboxChecked: {
    backgroundColor: '#38bdf8',
    borderColor: '#38bdf8',
  },
  checkmark: {
    color: '#052e23',
    fontSize: 14,
    fontWeight: '700',
  },
  checkText: {
    color: '#e2e8f0',
    flex: 1,
    fontSize: 13,
    lineHeight: 18,
  },
  primaryButton: {
    alignItems: 'center',
    backgroundColor: '#34d399',
    borderRadius: 12,
    justifyContent: 'center',
    marginTop: 12,
    minHeight: 48,
    paddingHorizontal: 16,
  },
  primaryButtonText: {
    color: '#04241b',
    fontSize: 15,
    fontWeight: '700',
  },
  buttonDisabled: {
    opacity: 0.45,
  },
  buttonPressed: {
    opacity: 0.85,
  },
  successTitle: {
    color: '#86efac',
    fontSize: 16,
    fontWeight: '700',
  },
  secondaryButton: {
    alignItems: 'center',
    borderColor: 'rgba(255, 255, 255, 0.2)',
    borderRadius: 12,
    borderWidth: 1,
    justifyContent: 'center',
    marginTop: 10,
    minHeight: 44,
    paddingHorizontal: 16,
  },
  secondaryButtonText: {
    color: '#e2e8f0',
    fontSize: 14,
    fontWeight: '700',
  },
});
