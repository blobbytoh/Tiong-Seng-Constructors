import { Platform } from 'react-native';
import type { StoredScan } from './types';

interface MediaApi {
  copyToMediaStore(
    file: { name: string; parentFolder?: string; mime?: string },
    collection: 'Download',
    path: string,
  ): Promise<string>;
}

function mediaApi(): MediaApi {
  const module = require('react-native-blob-util') as {
    default?: { media?: MediaApi };
    media?: MediaApi;
  };
  const media = module.default?.media ?? module.media;
  if (media == null) {
    throw new Error('File export is not available in this build.');
  }
  return media;
}

/**
 * Development helper: copy one scan's OCR files into the phone's Downloads
 * folder (Downloads/ocr-export/<scanId>/) so they can become test fixtures:
 *
 *   adb pull /sdcard/Download/ocr-export/<scanId> \
 *     mobile/__tests__/fixtures/ocr/device/<name>
 *
 * Then add a truth.json next to ocr-raw.json (same shape as the synthetic
 * fixtures). Android only.
 */
export async function exportScanForTesting(scan: StoredScan): Promise<string> {
  if (Platform.OS !== 'android') {
    throw new Error('Export is only available on Android.');
  }
  const media = mediaApi();
  const folder = `ocr-export/${scan.scanId}`;
  const files: { name: string; path: string; mime: string }[] = [
    { name: 'ocr-raw.json', path: scan.rawOcrPath, mime: 'application/json' },
    { name: 'extracted.json', path: scan.extractedPath, mime: 'application/json' },
    { name: 'original.jpg', path: scan.imagePath, mime: 'image/jpeg' },
  ];
  if (scan.rectifiedImagePath) {
    files.push({ name: 'page.jpg', path: scan.rectifiedImagePath, mime: 'image/jpeg' });
  }
  for (const file of files) {
    await media.copyToMediaStore(
      { name: file.name, parentFolder: folder, mime: file.mime },
      'Download',
      file.path,
    );
  }
  return `Download/${folder}`;
}
