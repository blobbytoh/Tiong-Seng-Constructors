import type { ScannerStatus } from '../camera/scannerStatus';
import type { TrackingSnapshot } from './types';

/**
 * Map the document tracking state to one clear message for the employee.
 * Stream and camera problems stay in the stream status card above this one.
 */
export function getTrackingStatus(
  snapshot: TrackingSnapshot,
  isTrackingActive: boolean,
): ScannerStatus {
  if (snapshot.error !== null) {
    return {
      tone: 'bad',
      title: 'Document tracker unavailable',
      detail: snapshot.error,
    };
  }

  if (!isTrackingActive) {
    return {
      tone: 'muted',
      title: 'Waiting for camera',
      detail: 'Document tracking starts when frames flow.',
    };
  }

  switch (snapshot.state) {
    case 'searching':
      return {
        tone: 'wait',
        title: 'Searching for document',
        detail:
          'Point the camera at a delivery order. Fill most of the frame.',
      };
    case 'tracking':
      return {
        tone: 'good',
        title: 'Document locked',
        detail: `Tracking the boundary at ${(snapshot.confidence * 100).toFixed(
          0,
        )}% confidence.`,
      };
    case 'reacquiring':
      return {
        tone: 'warn',
        title: 'Reacquiring document',
        detail: 'Tracking confidence dropped. Hold steady while the scan recovers.',
      };
    case 'lost':
      return {
        tone: 'bad',
        title: 'Document lost',
        detail: 'Bring the delivery order back into view. Searching again.',
      };
  }
}
