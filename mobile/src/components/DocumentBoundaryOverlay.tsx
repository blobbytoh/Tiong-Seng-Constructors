import React, { useMemo } from 'react';
import { Platform, StyleSheet, useWindowDimensions, View } from 'react-native';
import {
  Canvas,
  Circle,
  DashPathEffect,
  Group,
  matchFont,
  Path,
  RoundedRect,
  Text,
} from '@shopify/react-native-skia';
import type { Quad, TrackingState } from '../document/types';
import type { StatusLabel } from '../ocr/doStatus';
import {
  buildCornerBracketPaths,
  buildStatusLabelGeometry,
  buildDimPath,
  buildQuadPath,
  buildScanBandPath,
  getGuideQuad,
  getGuideRect,
  getOverlayPalette,
  isValidDrawableQuad,
} from './overlayGeometry';

interface DocumentBoundaryOverlayProps {
  /** Four corners already mapped to preview view pixels. */
  quad: Quad | null;
  state: TrackingState;
  /** True while a still image is being captured or read by OCR. */
  isOcrActive?: boolean;
  /** AR label attached to the page: processed / unprocessed / checking... */
  statusLabel?: StatusLabel | null;
}

const FONT_FAMILY = Platform.select({ ios: 'Helvetica', default: 'sans-serif' });
const PILL_PAD_X = 18;
const PILL_DOT_R = 6;
const PILL_DOT_GAP = 10;
const PILL_ONE_LINE_H = 44;
const PILL_TWO_LINE_H = 64;

interface StatusPillProps {
  quad: Quad;
  label: StatusLabel;
  viewWidth: number;
  viewHeight: number;
}

/** Rounded label that follows the page's top edge, drawn inside the Canvas. */
function StatusPill({ quad, label, viewWidth, viewHeight }: StatusPillProps) {
  const fonts = useMemo(
    () => ({
      title: matchFont({ fontFamily: FONT_FAMILY, fontSize: 22, fontWeight: 'bold' }),
      subtitle: matchFont({ fontFamily: FONT_FAMILY, fontSize: 15, fontWeight: 'normal' }),
    }),
    [],
  );
  const titleWidth = fonts.title.measureText(label.title).width;
  const subtitleWidth =
    label.subtitle !== null ? fonts.subtitle.measureText(label.subtitle).width : 0;
  const width =
    PILL_PAD_X * 2 + PILL_DOT_R * 2 + PILL_DOT_GAP + Math.max(titleWidth, subtitleWidth);
  const height = label.subtitle !== null ? PILL_TWO_LINE_H : PILL_ONE_LINE_H;
  const geometry = buildStatusLabelGeometry(quad, width, height, viewWidth, viewHeight);

  const left = -width / 2;
  const top = -height / 2;
  const textX = left + PILL_PAD_X + PILL_DOT_R * 2 + PILL_DOT_GAP;
  const titleBaseline = label.subtitle !== null ? top + 28 : 8;
  return (
    <Group
      transform={[
        { translateX: geometry.cx },
        { translateY: geometry.cy },
        { rotate: geometry.angle },
      ]}>
      <RoundedRect
        x={left}
        y={top}
        width={width}
        height={height}
        r={16}
        color="rgba(3, 18, 15, 0.86)"
      />
      <RoundedRect
        x={left}
        y={top}
        width={width}
        height={height}
        r={16}
        style="stroke"
        strokeWidth={3}
        color={label.color}
      />
      <Circle
        cx={left + PILL_PAD_X + PILL_DOT_R}
        cy={titleBaseline - 8}
        r={PILL_DOT_R}
        color={label.color}
      />
      <Text x={textX} y={titleBaseline} text={label.title} font={fonts.title} color="#ffffff" />
      {label.subtitle !== null ? (
        <Text
          x={textX}
          y={top + 50}
          text={label.subtitle}
          font={fonts.subtitle}
          color="#cbd5e1"
        />
      ) : null}
    </Group>
  );
}

function getAccessibilityLabel(
  state: TrackingState,
  isOcrActive: boolean,
  statusLabel: StatusLabel | null,
): string {
  if (statusLabel !== null) {
    return statusLabel.subtitle !== null
      ? `Delivery order ${statusLabel.subtitle}: ${statusLabel.title.toLowerCase()}`
      : `Delivery order: ${statusLabel.title.toLowerCase()}`;
  }
  if (isOcrActive) {
    return 'Reading document';
  }
  switch (state) {
    case 'tracking':
      return 'Document boundary locked';
    case 'reacquiring':
      return 'Document boundary recovering';
    case 'lost':
      return 'Document boundary lost';
    case 'searching':
      return 'Searching for document boundary';
  }
}

/**
 * Phase 4 2D AR overlay. Skia draws a dimmed mask outside the document, a
 * glowing boundary that follows the smoothed corners, corner brackets, and a
 * scan band while OCR reads the page. It is pointer-transparent and sits
 * under the HUD. The camera preview stays mounted behind it.
 */
export function DocumentBoundaryOverlay({
  quad,
  state,
  isOcrActive = false,
  statusLabel = null,
}: DocumentBoundaryOverlayProps) {
  const { width, height } = useWindowDimensions();
  const basePalette = getOverlayPalette(state, isOcrActive);
  // The boundary takes the status colour, so the whole page reads as
  // "processed" (green) or "unprocessed" (orange) at a glance.
  const palette =
    statusLabel !== null && state !== 'lost'
      ? { ...basePalette, accent: statusLabel.color }
      : basePalette;
  const hasQuad =
    isValidDrawableQuad(quad) &&
    (state === 'tracking' || state === 'reacquiring');

  const paths = useMemo(() => {
    if (!hasQuad || quad === null) {
      const guideRect = getGuideRect(width, height);
      return {
        guideRect,
        quadPath: '',
        dimPath: '',
        brackets: buildCornerBracketPaths(getGuideQuad(width, height), 18),
        scanPath: '',
      };
    }
    return {
      guideRect: null,
      quadPath: buildQuadPath(quad),
      dimPath: buildDimPath(quad, width, height),
      brackets: buildCornerBracketPaths(quad, isOcrActive ? 30 : 26),
      scanPath: isOcrActive ? buildScanBandPath(quad) : '',
    };
  }, [hasQuad, quad, width, height, isOcrActive]);

  return (
    <View
      style={styles.overlay}
      pointerEvents="none"
      testID="document-boundary"
      accessibilityLabel={getAccessibilityLabel(state, isOcrActive, statusLabel)}>
      <Canvas style={StyleSheet.absoluteFill}>
        {hasQuad && paths.guideRect === null ? (
          <>
            <Path
              path={paths.dimPath}
              style="fill"
              fillType="evenOdd"
              color={palette.dim}
            />
            <Path path={paths.quadPath} style="fill" color={palette.fill} />
            <Path
              path={paths.quadPath}
              style="stroke"
              color={palette.glow}
              strokeWidth={14}
              strokeJoin="round"
              strokeCap="round"
            />
            {isOcrActive && paths.scanPath.length > 0 ? (
              <Path
                path={paths.scanPath}
                style="fill"
                color="#7dd3fc"
                opacity={0.22}
              />
            ) : null}
            <Path
              path={paths.quadPath}
              style="stroke"
              color={palette.accent}
              strokeWidth={3}
              strokeJoin="round"
              strokeCap="round"
              opacity={palette.opacity}>
              {palette.dashed ? <DashPathEffect intervals={[14, 9]} /> : null}
            </Path>
            {paths.brackets.map((bracket, index) => (
              <Path
                key={`bracket-${index}`}
                path={bracket}
                style="stroke"
                color={palette.accent}
                strokeWidth={5}
                strokeJoin="round"
                strokeCap="round"
                opacity={palette.opacity}
              />
            ))}
            {!isOcrActive && state === 'tracking'
              ? quad?.map((point, index) => (
                  <Circle
                    key={`corner-${index}`}
                    cx={point.x}
                    cy={point.y}
                    r={4}
                    color="#f0fdf4"
                  />
                ))
              : null}
            {statusLabel !== null && quad !== null ? (
              <StatusPill
                quad={quad}
                label={statusLabel}
                viewWidth={width}
                viewHeight={height}
              />
            ) : null}
          </>
        ) : (
          <>
            {paths.guideRect !== null ? (
              <RoundedRect
                x={paths.guideRect.x}
                y={paths.guideRect.y}
                width={paths.guideRect.width}
                height={paths.guideRect.height}
                r={20}
                style="stroke"
                color={palette.accent}
                strokeWidth={2}
                opacity={palette.opacity}>
                <DashPathEffect intervals={[12, 8]} />
              </RoundedRect>
            ) : null}
            {paths.brackets.map((bracket, index) => (
              <Path
                key={`guide-bracket-${index}`}
                path={bracket}
                style="stroke"
                color={palette.accent}
                strokeWidth={4}
                strokeJoin="round"
                strokeCap="round"
                opacity={palette.opacity}
              />
            ))}
          </>
        )}
      </Canvas>
    </View>
  );
}

const styles = StyleSheet.create({
  overlay: {
    bottom: 0,
    left: 0,
    position: 'absolute',
    right: 0,
    top: 0,
  },
});
