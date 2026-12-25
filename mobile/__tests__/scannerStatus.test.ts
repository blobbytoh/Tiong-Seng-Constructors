import {
  choosePrimaryStatus,
  getScannerStatus,
  type ScannerStatusInput,
} from '../src/camera/scannerStatus';
import type { FrameStreamTelemetry } from '../src/camera/streamMetrics';

function makeTelemetry(
  overrides: Partial<FrameStreamTelemetry> = {},
): FrameStreamTelemetry {
  return {
    phase: 'streaming',
    processedFrames: 10,
    processedFps: 29.8,
    pipelineDroppedFrames: 0,
    runnerBusyDrops: 0,
    latencyMs: 2.1,
    lastFrame: {
      width: 720,
      height: 1280,
      pixelFormat: 'yuv-420-8-bit-full',
      orientation: 'right',
      isMirrored: false,
    },
    luma: { mean: 120, contrast: 30, samples: 1024 },
    lumaUnavailable: false,
    processingError: null,
    updatedAt: 1000,
    ...overrides,
  };
}

function makeInput(
  overrides: Partial<ScannerStatusInput> = {},
): ScannerStatusInput {
  return {
    telemetry: makeTelemetry(),
    isStreamEnabled: true,
    isPausedByUser: false,
    isPreviewLive: true,
    cameraError: null,
    interruption: null,
    ...overrides,
  };
}

describe('getScannerStatus', () => {
  it('shows streaming when frames are flowing', () => {
    expect(getScannerStatus(makeInput())).toEqual({
      tone: 'good',
      title: 'Streaming',
      detail: 'Frame data is flowing to image analysis.',
    });
  });

  it('gives a camera error the highest priority', () => {
    const status = getScannerStatus(
      makeInput({
        cameraError: 'Camera is in use by another app.',
        interruption: 'system-pressure',
        isPausedByUser: true,
      }),
    );

    expect(status.tone).toBe('bad');
    expect(status.title).toBe('Camera error');
    expect(status.detail).toBe('Camera is in use by another app.');
  });

  it('shows an interruption before a user pause', () => {
    const status = getScannerStatus(
      makeInput({ interruption: 'system-pressure', isPausedByUser: true }),
    );

    expect(status.tone).toBe('warn');
    expect(status.title).toBe('Camera interrupted');
    expect(status.detail).toContain('system-pressure');
  });

  it('keeps a user pause visible after the preview stops', () => {
    const status = getScannerStatus(
      makeInput({
        isPausedByUser: true,
        isPreviewLive: false,
        telemetry: makeTelemetry({ phase: 'paused' }),
      }),
    );

    expect(status.tone).toBe('muted');
    expect(status.title).toBe('Stream paused');
  });

  it('shows waiting until the first frame is processed', () => {
    const status = getScannerStatus(
      makeInput({ telemetry: makeTelemetry({ phase: 'waiting' }) }),
    );

    expect(status.tone).toBe('wait');
    expect(status.title).toBe('Waiting for frames');
  });

  it('warns when the stream stalls', () => {
    const status = getScannerStatus(
      makeInput({ telemetry: makeTelemetry({ phase: 'stalled' }) }),
    );

    expect(status.tone).toBe('warn');
    expect(status.title).toBe('Stream stalled');
  });

  it('shows the camera starting before the preview is live', () => {
    const status = getScannerStatus(
      makeInput({
        isPreviewLive: false,
        telemetry: makeTelemetry({ phase: 'waiting' }),
      }),
    );

    expect(status.tone).toBe('wait');
    expect(status.title).toBe('Starting camera');
  });
});

describe('choosePrimaryStatus', () => {
  const streaming = {
    tone: 'good' as const,
    title: 'Streaming',
    detail: 'Frame data is flowing to image analysis.',
  };
  const tracking = {
    tone: 'good' as const,
    title: 'Document locked',
    detail: 'Tracking the boundary at 92% confidence.',
  };
  const paused = {
    tone: 'muted' as const,
    title: 'Stream paused',
    detail: 'Tap Resume stream to continue scanning.',
  };

  it('shows the tracking message while the stream is live', () => {
    expect(choosePrimaryStatus(streaming, tracking)).toBe(tracking);
  });

  it('shows a stream problem instead of the tracking message', () => {
    expect(choosePrimaryStatus(paused, tracking)).toBe(paused);
  });
});
