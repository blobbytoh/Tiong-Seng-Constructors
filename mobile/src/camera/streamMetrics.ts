import type { DocumentObservation } from '../document/types';
import type { FrameAnalysis, LumaStats } from './frameAnalysis';

export type StreamPhase = 'paused' | 'waiting' | 'streaming' | 'stalled';

export interface FrameDescriptor {
  width: number;
  height: number;
  pixelFormat: string;
  orientation: string;
  isMirrored: boolean;
}

/** Sample sent from the frame worklet to the React Native runtime. */
export interface ProcessedFrameSample extends FrameAnalysis {
  /** Time spent inside the async frame analysis worklet, in milliseconds. */
  processingMs: number;
  /** Native document-tracking result when a tracking sample was due. */
  observation?: DocumentObservation | null;
}

/** Plain data for the diagnostics UI. Updated at most four times per second. */
export interface FrameStreamTelemetry {
  phase: StreamPhase;
  processedFrames: number;
  processedFps: number;
  pipelineDroppedFrames: number;
  runnerBusyDrops: number;
  latencyMs: number | null;
  lastFrame: FrameDescriptor | null;
  luma: LumaStats | null;
  lumaUnavailable: boolean;
  processingError: string | null;
  updatedAt: number;
}

/** Mutable accumulator owned by the frame stream hook. */
export interface StreamCounters {
  windowStartedAt: number;
  lastPublishedAt: number;
  lastFrameAt: number | null;
  processedFrames: number;
  processedInWindow: number;
  pipelineDroppedFrames: number;
  runnerBusyDrops: number;
  latencyMs: number | null;
  lastFrame: FrameDescriptor | null;
  luma: LumaStats | null;
  processingError: string | null;
}

const MAX_ERROR_LENGTH = 160;

export function createStreamCounters(now: number): StreamCounters {
  return {
    windowStartedAt: now,
    lastPublishedAt: 0,
    lastFrameAt: null,
    processedFrames: 0,
    processedInWindow: 0,
    pipelineDroppedFrames: 0,
    runnerBusyDrops: 0,
    latencyMs: null,
    lastFrame: null,
    luma: null,
    processingError: null,
  };
}

export function recordProcessedFrame(
  counters: StreamCounters,
  sample: ProcessedFrameSample,
  now: number,
): void {
  counters.processedFrames += 1;
  counters.processedInWindow += 1;
  counters.lastFrameAt = now;
  counters.latencyMs = sample.processingMs;
  counters.lastFrame = {
    width: sample.width,
    height: sample.height,
    pixelFormat: sample.pixelFormat,
    orientation: sample.orientation,
    isMirrored: sample.isMirrored,
  };
  counters.luma = sample.luma;
}

export function recordPipelineDrop(counters: StreamCounters): void {
  counters.pipelineDroppedFrames += 1;
}

export function recordRunnerBusy(counters: StreamCounters): void {
  counters.runnerBusyDrops += 1;
}

export function recordProcessingError(
  counters: StreamCounters,
  message: string,
): void {
  const trimmed = message.trim();
  counters.processingError =
    trimmed.length > MAX_ERROR_LENGTH
      ? trimmed.slice(0, MAX_ERROR_LENGTH)
      : trimmed || 'Unknown frame analysis error';
}

/**
 * Convert counters into an immutable snapshot and start a new FPS window.
 */
export function buildStreamSnapshot(
  counters: StreamCounters,
  enabled: boolean,
  now: number,
  stalledAfterMs: number,
): FrameStreamTelemetry {
  let phase: StreamPhase;
  if (!enabled) {
    phase = 'paused';
  } else if (counters.lastFrameAt === null) {
    phase = 'waiting';
  } else if (now - counters.lastFrameAt > stalledAfterMs) {
    phase = 'stalled';
  } else {
    phase = 'streaming';
  }

  const elapsedMs = Math.max(1, now - counters.windowStartedAt);
  const processedFps =
    phase === 'streaming'
      ? (counters.processedInWindow * 1000) / elapsedMs
      : 0;

  const snapshot: FrameStreamTelemetry = {
    phase,
    processedFrames: counters.processedFrames,
    processedFps,
    pipelineDroppedFrames: counters.pipelineDroppedFrames,
    runnerBusyDrops: counters.runnerBusyDrops,
    latencyMs: counters.latencyMs,
    lastFrame: counters.lastFrame,
    luma: counters.luma,
    lumaUnavailable: counters.lastFrame !== null && counters.luma === null,
    processingError: counters.processingError,
    updatedAt: now,
  };

  counters.windowStartedAt = now;
  counters.processedInWindow = 0;
  counters.lastPublishedAt = now;

  return snapshot;
}
