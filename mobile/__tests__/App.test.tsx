import React from 'react';
import ReactTestRenderer from 'react-test-renderer';
import App from '../App';

jest.mock('react-native-vision-camera', () => {
  const ReactLib = require('react');
  const { View: MockView } = require('react-native');

  return {
    Camera: ({ isActive }: { isActive: boolean }) =>
      ReactLib.createElement(MockView, {
        testID: 'scanner-camera',
        accessibilityState: { disabled: !isActive },
      }),
    CommonResolutions: {
      HD_16_9: { width: 720, height: 1280 },
      FHD_16_9: { width: 1080, height: 1920 },
    },
    useCameraDevice: () => ({ id: 'back-camera' }),
    useCameraPermission: () => ({
      hasPermission: true,
      canRequestPermission: false,
      status: 'authorized',
      requestPermission: () => Promise.resolve(true),
    }),
    useFrameOutput: () => ({ id: 'frame-output' }),
    usePhotoOutput: () => ({
      id: 'photo-output',
      capturePhotoToFile: jest.fn(() =>
        Promise.reject(new Error('Photo capture is not used in this test.')),
      ),
    }),
  };
});

jest.mock('@shopify/react-native-skia', () => {
  const ReactLib = require('react');
  const { View: MockView } = require('react-native');
  const PassThrough = ({ children }: { children?: React.ReactNode }) =>
    ReactLib.createElement(ReactLib.Fragment, null, children);

  return {
    Canvas: ({ children }: { children?: React.ReactNode }) =>
      ReactLib.createElement(MockView, { testID: 'skia-canvas' }, children),
    Path: PassThrough,
    Circle: PassThrough,
    Group: PassThrough,
    Text: PassThrough,
    matchFont: () => ({ measureText: (text: string) => ({ width: text.length * 12 }) }),
    RoundedRect: PassThrough,
    DashPathEffect: PassThrough,
  };
});

jest.mock('react-native-safe-area-context', () => {
  const ReactLib = require('react');
  const { View: MockView } = require('react-native');

  return {
    SafeAreaProvider: ({ children }: { children: React.ReactNode }) =>
      ReactLib.createElement(MockView, null, children),
    useSafeAreaInsets: () => ({ top: 0, right: 0, bottom: 0, left: 0 }),
  };
});

jest.mock('react-native-worklets', () => ({
  scheduleOnRN: jest.fn(),
  createSynchronizable: (initial: unknown) => {
    let value = initial;
    return {
      getBlocking: () => value,
      setBlocking: (next: unknown) => {
        value = next;
      },
    };
  },
}));

jest.mock('../src/document/nativeTracker', () => ({
  createNativeDocumentTracker: () => ({
    tracker: null,
    error: 'Native tracker is not linked in this test.',
  }),
}));

test('renders the scanner camera when permission is granted', async () => {
  let tree: ReactTestRenderer.ReactTestRenderer | undefined;

  await ReactTestRenderer.act(async () => {
    tree = ReactTestRenderer.create(<App />);
  });

  expect(tree?.root.findByProps({ testID: 'scanner-camera' })).toBeTruthy();

  await ReactTestRenderer.act(async () => {
    tree?.unmount();
  });
});

test('keeps FPS and confidence at the top and puts processing details in a closed drawer', async () => {
  let tree: ReactTestRenderer.ReactTestRenderer | undefined;

  await ReactTestRenderer.act(async () => {
    tree = ReactTestRenderer.create(<App />);
  });

  expect(tree?.root.findByProps({ testID: 'live-metrics' })).toBeTruthy();
  expect(tree?.root.findByProps({ testID: 'live-stream-fps' })).toBeTruthy();
  expect(tree?.root.findByProps({ testID: 'live-confidence' })).toBeTruthy();

  const toggle = () =>
    tree?.root.findByProps({ testID: 'processing-drawer-toggle' });
  expect(toggle()?.props.accessibilityState).toEqual({ expanded: false });

  await ReactTestRenderer.act(async () => {
    toggle()?.props.onPress();
  });
  expect(toggle()?.props.accessibilityState).toEqual({ expanded: true });

  await ReactTestRenderer.act(async () => {
    tree?.unmount();
  });
});
