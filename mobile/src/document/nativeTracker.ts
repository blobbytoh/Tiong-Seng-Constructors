import { NitroModules } from 'react-native-nitro-modules';
import type { DocumentTracker } from '@tiongseng/document-tracker';

export interface NativeDocumentTrackerInit {
  tracker: DocumentTracker | null;
  error: string | null;
}

/**
 * Create the native OpenCV HybridObject once per app session.
 *
 * If the native module is missing (for example, a JS-only reload after adding
 * native dependencies), the camera stream still runs and the HUD reports the
 * problem instead of crashing. A full native rebuild is needed after native
 * code or dependencies change.
 */
export function createNativeDocumentTracker(): NativeDocumentTrackerInit {
  try {
    const tracker =
      NitroModules.createHybridObject<DocumentTracker>('DocumentTracker');
    if (tracker == null) {
      throw new Error('DocumentTracker constructor returned null.');
    }
    return { tracker, error: null };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return {
      tracker: null,
      error: `Native OpenCV tracker is not available. Rebuild the app. (${message.slice(
        0,
        120,
      )})`,
    };
  }
}
