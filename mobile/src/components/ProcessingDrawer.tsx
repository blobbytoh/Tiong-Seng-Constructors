import React, { useEffect, useRef, useState } from 'react';
import {
  Animated,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

interface ProcessingDrawerProps {
  title: string;
  summary: string;
  children: React.ReactNode;
}

/**
 * Bottom drawer for frame-processing details.
 *
 * The header stays visible at the bottom edge. Tapping it slides the details
 * up or down. Closed by default so the camera preview stays clear.
 */
export function ProcessingDrawer({
  title,
  summary,
  children,
}: ProcessingDrawerProps) {
  const insets = useSafeAreaInsets();
  const { height: screenHeight } = useWindowDimensions();
  const [isOpen, setIsOpen] = useState(false);
  const [sheetHeight, setSheetHeight] = useState(0);
  const [headerHeight, setHeaderHeight] = useState(0);
  const translateY = useRef(new Animated.Value(screenHeight)).current;

  const closedOffset = Math.max(0, sheetHeight - headerHeight);
  const maxBodyHeight = Math.max(180, Math.round(screenHeight * 0.56));

  useEffect(() => {
    // Wait for layout so the closed position is exact on the first render.
    if (sheetHeight === 0 || headerHeight === 0) {
      return;
    }
    Animated.spring(translateY, {
      toValue: isOpen ? 0 : closedOffset,
      useNativeDriver: true,
      speed: 18,
      bounciness: 4,
    }).start();
  }, [isOpen, closedOffset, sheetHeight, headerHeight, translateY]);

  return (
    <View style={styles.wrap} pointerEvents="box-none">
      <Animated.View
        style={[
          styles.sheet,
          {
            paddingBottom: Math.max(insets.bottom, 8) + 8,
            transform: [{ translateY }],
          },
        ]}
        onLayout={event => setSheetHeight(event.nativeEvent.layout.height)}
        testID="processing-drawer">
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={
            isOpen ? 'Hide processing details' : 'Show processing details'
          }
          accessibilityState={{ expanded: isOpen }}
          onPress={() => setIsOpen(open => !open)}
          onLayout={event => setHeaderHeight(event.nativeEvent.layout.height)}
          style={styles.header}
          testID="processing-drawer-toggle">
          <View style={styles.handle} />
          <View style={styles.headerRow}>
            <Text style={styles.title}>{title}</Text>
            <Text style={styles.summary} numberOfLines={1}>
              {summary}
            </Text>
            <Text style={styles.toggleText}>{isOpen ? 'Hide ▾' : 'Show ▴'}</Text>
          </View>
        </Pressable>

        <ScrollView
          style={[styles.body, { maxHeight: maxBodyHeight }]}
          contentContainerStyle={styles.bodyContent}
          nestedScrollEnabled
          showsVerticalScrollIndicator={false}
          pointerEvents={isOpen ? 'auto' : 'none'}
          accessibilityElementsHidden={!isOpen}
          importantForAccessibility={isOpen ? 'auto' : 'no-hide-descendants'}>
          {children}
        </ScrollView>
      </Animated.View>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: {
    bottom: 0,
    left: 0,
    position: 'absolute',
    right: 0,
  },
  sheet: {
    backgroundColor: 'rgba(2, 15, 13, 0.96)',
    borderColor: 'rgba(255, 255, 255, 0.14)',
    borderTopLeftRadius: 22,
    borderTopRightRadius: 22,
    borderWidth: 1,
    paddingHorizontal: 16,
  },
  header: {
    paddingBottom: 6,
    paddingTop: 8,
  },
  handle: {
    alignSelf: 'center',
    backgroundColor: 'rgba(255, 255, 255, 0.28)',
    borderRadius: 3,
    height: 4,
    marginBottom: 8,
    width: 42,
  },
  headerRow: {
    alignItems: 'center',
    flexDirection: 'row',
    gap: 8,
  },
  title: {
    color: '#f1f5f9',
    fontSize: 13,
    fontWeight: '700',
  },
  summary: {
    color: '#94a3b8',
    flex: 1,
    fontSize: 12,
    fontVariant: ['tabular-nums'],
    textAlign: 'right',
  },
  toggleText: {
    color: '#86efac',
    fontSize: 12,
    fontWeight: '700',
  },
  body: {
    flexGrow: 0,
  },
  bodyContent: {
    paddingBottom: 4,
    paddingTop: 8,
  },
});
