import React, { useMemo, type Ref } from 'react';
import { StyleSheet } from 'react-native';
import {
  Camera,
  type CameraDevice,
  type CameraFrameOutput,
  type CameraRef,
} from 'react-native-vision-camera';
import { STREAM_CONSTRAINTS } from './config';

interface ContinuousScannerCameraProps {
  device: CameraDevice;
  cameraRef?: Ref<CameraRef>;
  frameOutput: CameraFrameOutput;
  isActive: boolean;
  onPreviewStarted: () => void;
  onPreviewStopped: () => void;
  onStarted: () => void;
  onStopped: () => void;
  onError: (error: Error) => void;
  onInterruptionStarted: (reason: string) => void;
  onInterruptionEnded: () => void;
}

/**
 * Camera preview only. It stays mounted for the whole scanning session.
 *
 * Pausing the session changes `isActive`; it never unmounts the camera or
 * creates a new frame output. That keeps startup cost out of the scan loop.
 */
function ContinuousScannerCameraImpl({
  device,
  cameraRef,
  frameOutput,
  isActive,
  onPreviewStarted,
  onPreviewStopped,
  onStarted,
  onStopped,
  onError,
  onInterruptionStarted,
  onInterruptionEnded,
}: ContinuousScannerCameraProps) {
  const outputs = useMemo(() => [frameOutput], [frameOutput]);

  return (
    <Camera
      ref={cameraRef}
      style={StyleSheet.absoluteFill}
      device={device}
      isActive={isActive}
      outputs={outputs}
      constraints={STREAM_CONSTRAINTS}
      resizeMode="cover"
      onPreviewStarted={onPreviewStarted}
      onPreviewStopped={onPreviewStopped}
      onStarted={onStarted}
      onStopped={onStopped}
      onError={onError}
      onInterruptionStarted={onInterruptionStarted}
      onInterruptionEnded={onInterruptionEnded}
    />
  );
}

export const ContinuousScannerCamera = React.memo(
  ContinuousScannerCameraImpl,
);
