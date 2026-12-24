import type { FrameStreamTelemetry } from './streamMetrics';

export type ScannerTone = 'good' | 'wait' | 'warn' | 'bad' | 'muted';

export interface ScannerStatus {
  tone: ScannerTone;
  title: string;
  detail: string;
}

export interface ScannerStatusInput {
  telemetry: FrameStreamTelemetry;
  isStreamEnabled: boolean;
  isPausedByUser: boolean;
  isPreviewLive: boolean;
  cameraError: string | null;
  interruption: string | null;
}

/**
 * Map camera and stream state to one clear message for the employee.
 * The order here is important: a user pause must not look like "starting".
 */
export function getScannerStatus({
  telemetry,
  isStreamEnabled,
  isPausedByUser,
  isPreviewLive,
  cameraError,
  interruption,
}: ScannerStatusInput): ScannerStatus {
  if (cameraError !== null) {
    return {
      tone: 'bad',
      title: 'Camera error',
      detail: cameraError,
    };
  }

  if (interruption !== null) {
    return {
      tone: 'warn',
      title: 'Camera interrupted',
      detail: `The camera is paused (${interruption}). It resumes when the interruption ends.`,
    };
  }

  if (isPausedByUser) {
    return {
      tone: 'muted',
      title: 'Stream paused',
      detail: 'Tap Resume stream to continue scanning.',
    };
  }

  if (!isStreamEnabled || telemetry.phase === 'paused') {
    return {
      tone: 'muted',
      title: 'Starting stream',
      detail: 'The camera session is getting ready.',
    };
  }

  if (!isPreviewLive) {
    return {
      tone: 'wait',
      title: 'Starting camera',
      detail: 'The camera preview is getting ready.',
    };
  }

  switch (telemetry.phase) {
    case 'waiting':
      return {
        tone: 'wait',
        title: 'Waiting for frames',
        detail: 'The camera is open. Frame data has not arrived yet.',
      };
    case 'stalled':
      return {
        tone: 'warn',
        title: 'Stream stalled',
        detail:
          'No frames arrived for more than a second. Resume the stream or check the camera.',
      };
    case 'streaming':
      return {
        tone: 'good',
        title: 'Streaming',
        detail: 'Frame data is flowing to image analysis.',
      };
  }
}
