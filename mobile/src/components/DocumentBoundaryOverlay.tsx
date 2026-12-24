import React, { useMemo } from 'react';
import { StyleSheet, useWindowDimensions, View } from 'react-native';
import {
  Canvas,
  Circle,
  DashPathEffect,
  Path,
  RoundedRect,
} from '@shopify/react-native-skia';
import type { Quad, TrackingState } from '../document/types';
import {
  buildCornerBracketPaths,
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
}

function getAccessibilityLabel(
  state: TrackingState,
  isOcrActive: boolean,
): string {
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
}: DocumentBoundaryOverlayProps) {
  const { width, height } = useWindowDimensions();
  const palette = getOverlayPalette(state, isOcrActive);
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
      accessibilityLabel={getAccessibilityLabel(state, isOcrActive)}>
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
