interface BlobFs {
  dirs: { DocumentDir: string };
  exists(path: string): Promise<boolean>;
  mkdir(path: string): Promise<void>;
  cp(path: string, dest: string): Promise<void>;
  writeFile(
    path: string,
    data: string,
    encoding?: string,
  ): Promise<unknown>;
}

export interface ScanPaths {
  directory: string;
  imagePath: string;
  rawOcrPath: string;
  extractedPath: string;
}

function getFs(): BlobFs {
  let module: { default?: { fs?: BlobFs }; fs?: BlobFs };
  try {
    module = require('react-native-blob-util') as {
      default?: { fs?: BlobFs };
      fs?: BlobFs;
    };
  } catch (error) {
    throw new Error(
      `File storage is not available. Rebuild the app with react-native-blob-util. (${String(
        error,
      ).slice(0, 120)})`,
    );
  }
  const fs = module.default?.fs ?? module.fs;
  if (fs == null || fs.dirs == null) {
    throw new Error(
      'File storage is not available. Rebuild the app with react-native-blob-util.',
    );
  }
  return fs;
}

export function createScanId(now: number = Date.now()): string {
  const random = Math.random().toString(36).slice(2, 8);
  return `scan-${now}-${random}`;
}

/**
 * Copies the captured still image into the app document directory so it is
 * kept for verification. Returns the paths for the original image, raw OCR
 * JSON and extracted JSON.
 */
export async function prepareScanFiles(
  tempImagePath: string,
  scanId: string,
): Promise<ScanPaths> {
  const fs = getFs();
  const root = `${fs.dirs.DocumentDir}/delivery-scans`;
  const directory = `${root}/${scanId}`;
  if (!(await fs.exists(root))) {
    await fs.mkdir(root);
  }
  if (!(await fs.exists(directory))) {
    await fs.mkdir(directory);
  }
  const imagePath = `${directory}/original.jpg`;
  await fs.cp(tempImagePath, imagePath);
  return {
    directory,
    imagePath,
    rawOcrPath: `${directory}/ocr-raw.json`,
    extractedPath: `${directory}/extracted.json`,
  };
}

export async function writeJsonFile(
  path: string,
  value: unknown,
): Promise<void> {
  const fs = getFs();
  await fs.writeFile(path, JSON.stringify(value, null, 2), 'utf8');
}
