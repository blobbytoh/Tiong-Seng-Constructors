import { CommonResolutions } from 'react-native-vision-camera';
import type { Constraint, TargetVideoPixelFormat } from 'react-native-vision-camera';

/**
 * Phase 1 camera stream settings.
 *
 * 720p at 30 fps is a balance between preview smoothness and enough detail
 * for the OpenCV and OCR work that arrives in later phases. VisionCamera treats
 * the target resolution as a request and may negotiate a close match.
 */
export const STREAM_TARGET_RESOLUTION = CommonResolutions.HD_16_9;
export const STREAM_TARGET_FPS = 30;
export const STREAM_PIXEL_FORMAT: TargetVideoPixelFormat = 'yuv';

/** Static array so the camera session is not reconfigured on every render. */
export const STREAM_CONSTRAINTS: Constraint[] = [{ fps: STREAM_TARGET_FPS }];

/**
 * The frame health probe samples a 32 x 32 grid from the luma (Y) plane.
 * It is intentionally cheap because Phase 1 only checks that frames flow.
 */
export const LUMA_GRID_SIZE = 32;

/** UI diagnostics refresh rate. Frame processing still runs at camera rate. */
export const METRICS_INTERVAL_MS = 250;

/** A live stream with no processed frame for this long is shown as stalled. */
export const STREAM_STALLED_AFTER_MS = 1200;
