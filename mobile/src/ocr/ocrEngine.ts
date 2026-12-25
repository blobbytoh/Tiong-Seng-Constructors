import type { TextRecognitionResult } from 'react-native-vision-camera-mlkit';
import { OCR_LANGUAGE } from './config';

interface MlKitModule {
  processImageTextRecognition: (
    uri: string,
    options?: {
      language?: 'LATIN';
      scaleFactor?: number;
      invertColors?: boolean;
    },
  ) => Promise<TextRecognitionResult>;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Runs Google ML Kit text recognition on a saved still image. The call is
 * asynchronous and runs on the native side, so camera streaming, tracking and
 * the Skia overlay continue while OCR works.
 *
 * The module is loaded on first use. A JS-only reload without a native rebuild
 * then reports a clear error instead of crashing at app start.
 */
export async function recognizeDocumentImage(
  imagePath: string,
): Promise<TextRecognitionResult> {
  let mlkit: MlKitModule;
  try {
    mlkit = require('react-native-vision-camera-mlkit') as MlKitModule;
  } catch (error) {
    throw new Error(
      `ML Kit text recognition is not available. Rebuild the app with the native OCR module. (${messageOf(
        error,
      ).slice(0, 120)})`,
    );
  }

  try {
    return await mlkit.processImageTextRecognition(imagePath, {
      language: OCR_LANGUAGE,
      scaleFactor: 1.0,
      invertColors: false,
    });
  } catch (error) {
    const message = messageOf(error);
    if (/4 ?MP|4,?096/i.test(message)) {
      throw new Error(
        'The photo is too large for text recognition. Rebuild the app so the page is resized before reading.',
      );
    }
    throw new Error(`Text recognition failed: ${message}`);
  }
}
