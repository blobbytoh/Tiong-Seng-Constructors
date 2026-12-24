import { useCallback, useEffect, useRef, useState } from 'react';
import {
  useAsyncRunner,
  useFrameOutput,
  type CameraFrameOutput,
  type Frame,
  type FrameDroppedReason,
} from 'react-native-vision-camera';
import { scheduleOnRN } from 'react-native-worklets';
import {
  LUMA_GRID_SIZE,
  METRICS_INTERVAL_MS,
  STREAM_PIXEL_FORMAT,
  STREAM_STALLED_AFTER_MS,
  STREAM_TARGET_RESOLUTION,
} from './config';
import { analyseFrame } from './frameAnalysis';
import {
  buildStreamSnapshot,
  createStreamCounters,
  recordPipelineDrop,
  recordProcessedFrame,
  recordProcessingError,
  recordRunnerBusy,
  type FrameStreamTelemetry,
  type ProcessedFrameSample,
  type StreamCounters,
} from './streamMetrics';

export interface ContinuousFrameStream {
  frameOutput: CameraFrameOutput;
  telemetry: FrameStreamTelemetry;
}

/**
 * Owns the continuous VisionCamera frame output.
 *
 * Threading:
 * - Camera thread: `onFrame` only checks the session flag and hands the frame
 *   to the AsyncRunner. It never reads pixels or computes statistics here.
 * - AsyncRunner thread: luma sampling runs here. The frame is always disposed
 *   in `finally`, including when analysis throws.
 * - React Native thread: metrics are accumulated in refs and published to
 *   state at most every 250 ms, so frame callbacks do not drive UI re-renders.
 */
export function useContinuousFrameStream(
  enabled: boolean,
): ContinuousFrameStream {
  const asyncRunner = useAsyncRunner();

  const enabledRef = useRef(enabled);
  enabledRef.current = enabled;

  const countersRef = useRef<StreamCounters>(
    createStreamCounters(Date.now()),
  );

  const [telemetry, setTelemetry] = useState<FrameStreamTelemetry>(() =>
    buildStreamSnapshot(
      createStreamCounters(Date.now()),
      enabled,
      Date.now(),
      STREAM_STALLED_AFTER_MS,
    ),
  );

  const publish = useCallback((now: number = Date.now()) => {
    setTelemetry(
      buildStreamSnapshot(
        countersRef.current,
        enabledRef.current,
        now,
        STREAM_STALLED_AFTER_MS,
      ),
    );
  }, []);

  const maybePublish = useCallback(
    (force: boolean = false) => {
      const now = Date.now();
      if (
        force ||
        now - countersRef.current.lastPublishedAt >= METRICS_INTERVAL_MS
      ) {
        publish(now);
      }
    },
    [publish],
  );

  const handleProcessed = useCallback(
    (sample: ProcessedFrameSample) => {
      const counters = countersRef.current;
      recordProcessedFrame(counters, sample, Date.now());
      maybePublish(counters.processedFrames === 1);
    },
    [maybePublish],
  );

  const handleRunnerBusy = useCallback(() => {
    recordRunnerBusy(countersRef.current);
    maybePublish();
  }, [maybePublish]);

  const handleProcessingError = useCallback(
    (message: string) => {
      recordProcessingError(countersRef.current, message);
      maybePublish();
    },
    [maybePublish],
  );

  const handleFrameDropped = useCallback(
    (reason: FrameDroppedReason) => {
      recordPipelineDrop(countersRef.current);
      if (__DEV__ && reason === 'out-of-buffers') {
        console.warn(
          'VisionCamera ran out of frame buffers. A frame was not disposed in time.',
        );
      }
      maybePublish();
    },
    [maybePublish],
  );

  // A new scanning session starts with clean counters.
  useEffect(() => {
    const now = Date.now();
    countersRef.current = createStreamCounters(now);
    setTelemetry(
      buildStreamSnapshot(
        countersRef.current,
        enabled,
        now,
        STREAM_STALLED_AFTER_MS,
      ),
    );
  }, [enabled]);

  // Keep the UI honest when frames stop arriving completely.
  useEffect(() => {
    if (!enabled) {
      return undefined;
    }

    const timer = setInterval(() => {
      const now = Date.now();
      if (now - countersRef.current.lastPublishedAt >= METRICS_INTERVAL_MS) {
        publish(now);
      }
    }, METRICS_INTERVAL_MS);

    return () => clearInterval(timer);
  }, [enabled, publish]);

  const onFrame = useCallback(
    (frame: Frame) => {
      'worklet';

      if (!enabled) {
        frame.dispose();
        return;
      }

      const acceptedAt = Date.now();
      const accepted = asyncRunner.runAsync(() => {
        'worklet';

        try {
          const analysis = analyseFrame(frame, LUMA_GRID_SIZE);
          scheduleOnRN(handleProcessed, {
            width: analysis.width,
            height: analysis.height,
            pixelFormat: analysis.pixelFormat,
            orientation: analysis.orientation,
            isMirrored: analysis.isMirrored,
            luma: analysis.luma,
            processingMs: Date.now() - acceptedAt,
          });
        } catch (error) {
          scheduleOnRN(handleProcessingError, String(error));
        } finally {
          // Mandatory: an undisposed frame stalls the camera pipeline.
          frame.dispose();
        }
      });

      if (!accepted) {
        // The async runner still has work. Drop this frame, keep the preview live.
        frame.dispose();
        scheduleOnRN(handleRunnerBusy);
      }
    },
    [
      asyncRunner,
      enabled,
      handleProcessed,
      handleProcessingError,
      handleRunnerBusy,
    ],
  );

  const frameOutput = useFrameOutput({
    targetResolution: STREAM_TARGET_RESOLUTION,
    pixelFormat: STREAM_PIXEL_FORMAT,
    dropFramesWhileBusy: true,
    enablePhysicalBufferRotation: false,
    enablePreviewSizedOutputBuffers: false,
    allowDeferredStart: true,
    onFrame,
    onFrameDropped: handleFrameDropped,
  });

  return { frameOutput, telemetry };
}
