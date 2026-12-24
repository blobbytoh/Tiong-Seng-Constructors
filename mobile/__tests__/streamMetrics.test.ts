import {
  buildStreamSnapshot,
  createStreamCounters,
  recordPipelineDrop,
  recordProcessedFrame,
  recordProcessingError,
  recordRunnerBusy,
  type ProcessedFrameSample,
} from '../src/camera/streamMetrics';

const STALLED_AFTER_MS = 1200;

function makeSample(
  overrides: Partial<ProcessedFrameSample> = {},
): ProcessedFrameSample {
  return {
    width: 720,
    height: 1280,
    pixelFormat: 'yuv-420-8-bit-full',
    orientation: 'right',
    isMirrored: false,
    luma: { mean: 126, contrast: 42, samples: 1024 },
    processingMs: 2.4,
    ...overrides,
  };
}

describe('stream metrics', () => {
  it('starts in waiting when enabled and paused when disabled', () => {
    const waiting = buildStreamSnapshot(
      createStreamCounters(1000),
      true,
      1000,
      STALLED_AFTER_MS,
    );
    expect(waiting.phase).toBe('waiting');
    expect(waiting.processedFps).toBe(0);
    expect(waiting.lastFrame).toBeNull();
    expect(waiting.lumaUnavailable).toBe(false);

    const paused = buildStreamSnapshot(
      createStreamCounters(1000),
      false,
      1000,
      STALLED_AFTER_MS,
    );
    expect(paused.phase).toBe('paused');
    expect(paused.processedFps).toBe(0);
  });

  it('publishes frame data, latency, drops and a one-second FPS window', () => {
    const counters = createStreamCounters(1000);

    // Close the initial window and start measuring at t = 1000.
    buildStreamSnapshot(counters, true, 1000, STALLED_AFTER_MS);

    recordProcessedFrame(counters, makeSample(), 1100);
    recordProcessedFrame(
      counters,
      makeSample({ processingMs: 3.1, luma: { mean: 120, contrast: 40, samples: 1024 } }),
      1400,
    );
    recordProcessedFrame(counters, makeSample(), 1900);
    recordPipelineDrop(counters);
    recordRunnerBusy(counters);
    recordRunnerBusy(counters);

    const snapshot = buildStreamSnapshot(
      counters,
      true,
      2000,
      STALLED_AFTER_MS,
    );

    expect(snapshot.phase).toBe('streaming');
    expect(snapshot.processedFrames).toBe(3);
    expect(snapshot.processedFps).toBeCloseTo(3);
    expect(snapshot.latencyMs).toBeCloseTo(2.4);
    expect(snapshot.pipelineDroppedFrames).toBe(1);
    expect(snapshot.runnerBusyDrops).toBe(2);
    expect(snapshot.lastFrame).toEqual({
      width: 720,
      height: 1280,
      pixelFormat: 'yuv-420-8-bit-full',
      orientation: 'right',
      isMirrored: false,
    });
    expect(snapshot.luma?.mean).toBe(126);
    expect(snapshot.lumaUnavailable).toBe(false);
    expect(snapshot.updatedAt).toBe(2000);
    expect(counters.processedInWindow).toBe(0);
    expect(counters.windowStartedAt).toBe(2000);
  });

  it('reports a stalled stream when frames stop arriving', () => {
    const counters = createStreamCounters(1000);
    buildStreamSnapshot(counters, true, 1000, STALLED_AFTER_MS);
    recordProcessedFrame(counters, makeSample(), 1200);

    // Exactly at the threshold the stream is still considered live.
    const edge = buildStreamSnapshot(counters, true, 2400, STALLED_AFTER_MS);
    expect(edge.phase).toBe('streaming');

    const stalled = buildStreamSnapshot(
      counters,
      true,
      2401,
      STALLED_AFTER_MS,
    );
    expect(stalled.phase).toBe('stalled');
    expect(stalled.processedFps).toBe(0);
    expect(stalled.processedFrames).toBe(1);
  });

  it('marks luma unavailable when a frame has no readable Y plane', () => {
    const counters = createStreamCounters(1000);
    buildStreamSnapshot(counters, true, 1000, STALLED_AFTER_MS);
    recordProcessedFrame(counters, makeSample({ luma: null }), 1100);

    const snapshot = buildStreamSnapshot(
      counters,
      true,
      1200,
      STALLED_AFTER_MS,
    );

    expect(snapshot.luma).toBeNull();
    expect(snapshot.lumaUnavailable).toBe(true);
    expect(snapshot.phase).toBe('streaming');
  });

  it('keeps a short processing error and ignores blank messages', () => {
    const counters = createStreamCounters(1000);

    recordProcessingError(counters, '   ');
    expect(counters.processingError).toBe('Unknown frame analysis error');

    recordProcessingError(counters, 'x'.repeat(300));
    expect(counters.processingError).toHaveLength(160);
  });

  it('reports paused while keeping the counters for diagnostics', () => {
    const counters = createStreamCounters(1000);
    buildStreamSnapshot(counters, true, 1000, STALLED_AFTER_MS);
    recordProcessedFrame(counters, makeSample(), 1100);

    const snapshot = buildStreamSnapshot(
      counters,
      false,
      1200,
      STALLED_AFTER_MS,
    );

    expect(snapshot.phase).toBe('paused');
    expect(snapshot.processedFps).toBe(0);
    expect(snapshot.processedFrames).toBe(1);
  });
});
