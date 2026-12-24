import React from 'react';
import { StyleSheet, View } from 'react-native';
import type { Quad, TrackingState } from '../document/types';

interface DocumentBoundaryOverlayProps {
  /** Four corners already mapped to preview view pixels. */
  quad: Quad | null;
  state: TrackingState;
}

const EDGE_THICKNESS = 3;
const CORNER_SIZE = 12;
const TRACKING_COLOR = '#4ade80';
const REACQUIRING_COLOR = '#fb923c';

interface EdgeLayout {
  key: string;
  left: number;
  top: number;
  width: number;
  angleDeg: number;
}

function getEdgeLayouts(quad: Quad): EdgeLayout[] {
  const layouts: EdgeLayout[] = [];
  for (let index = 0; index < 4; index += 1) {
    const start = quad[index];
    const end = quad[(index + 1) % 4];
    const dx = end.x - start.x;
    const dy = end.y - start.y;
    const length = Math.hypot(dx, dy);
    if (!Number.isFinite(length) || length < 1) {
      continue;
    }
    layouts.push({
      key: `edge-${index}`,
      left: (start.x + end.x) / 2 - length / 2,
      top: (start.y + end.y) / 2 - EDGE_THICKNESS / 2,
      width: length,
      angleDeg: (Math.atan2(dy, dx) * 180) / Math.PI,
    });
  }
  return layouts;
}

/**
 * Phase 2/3 visual boundary. Pure React Native views (no Skia yet) draw four
 * straight edges and four corner markers between the mapped preview corners.
 * The overlay is pointer-transparent and sits under the HUD.
 */
export function DocumentBoundaryOverlay({
  quad,
  state,
}: DocumentBoundaryOverlayProps) {
  if (
    quad === null ||
    (state !== 'tracking' && state !== 'reacquiring') ||
    quad.some(point => !Number.isFinite(point.x) || !Number.isFinite(point.y))
  ) {
    return null;
  }

  const color = state === 'tracking' ? TRACKING_COLOR : REACQUIRING_COLOR;
  const edges = getEdgeLayouts(quad);

  return (
    <View
      style={styles.overlay}
      pointerEvents="none"
      testID="document-boundary"
      accessibilityLabel={
        state === 'tracking'
          ? 'Document boundary locked'
          : 'Document boundary recovering'
      }>
      {edges.map(edge => (
        <View
          key={edge.key}
          style={[
            styles.edge,
            {
              backgroundColor: color,
              left: edge.left,
              top: edge.top,
              width: edge.width,
              transform: [{ rotate: `${edge.angleDeg}deg` }],
            },
            state === 'reacquiring' && styles.reacquiring,
          ]}
        />
      ))}
      {quad.map((point, index) => (
        <View
          key={`corner-${index}`}
          style={[
            styles.corner,
            {
              backgroundColor: color,
              left: point.x - CORNER_SIZE / 2,
              top: point.y - CORNER_SIZE / 2,
            },
            state === 'reacquiring' && styles.reacquiring,
          ]}
        />
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  overlay: {
    bottom: 0,
    left: 0,
    overflow: 'visible',
    position: 'absolute',
    right: 0,
    top: 0,
  },
  edge: {
    borderRadius: 2,
    height: EDGE_THICKNESS,
    position: 'absolute',
  },
  corner: {
    borderColor: '#03120f',
    borderRadius: CORNER_SIZE / 2,
    borderWidth: 2,
    height: CORNER_SIZE,
    position: 'absolute',
    width: CORNER_SIZE,
  },
  reacquiring: {
    opacity: 0.75,
  },
});
