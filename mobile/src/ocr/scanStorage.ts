interface BlobFs {
  dirs: { DocumentDir: string };
  exists(path: string): Promise<boolean>;
  mkdir(path: string): Promise<void>;
  cp(path: string, dest: string): Promise<void>;
  readFile(path: string, encoding?: string): Promise<string>;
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
  verificationPath: string;
  confirmationPath: string;
}

/** Lazy-load blob-util so a JS-only reload without native files does not crash. */
export function getAppFileSystem(): BlobFs {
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
 * JSON, extracted JSON, verification JSON and confirmation JSON.
 */
export async function prepareScanFiles(
  tempImagePath: string,
  scanId: string,
): Promise<ScanPaths> {
  const fs = getAppFileSystem();
  const directory = await ensureScanDirectory(scanId);
  const imagePath = `${directory}/original.jpg`;
  await fs.cp(tempImagePath, imagePath);
  return scanPathsFor(directory);
}

/** Creates (if needed) and returns the folder that holds one scan's files. */
export async function ensureScanDirectory(scanId: string): Promise<string> {
  const fs = getAppFileSystem();
  const root = `${fs.dirs.DocumentDir}/delivery-scans`;
  const directory = `${root}/${scanId}`;
  if (!(await fs.exists(root))) {
    await fs.mkdir(root);
  }
  if (!(await fs.exists(directory))) {
    await fs.mkdir(directory);
  }
  return directory;
}

function scanPathsFor(directory: string): ScanPaths {
  const imagePath = `${directory}/original.jpg`;
  return {
    directory,
    imagePath,
    rawOcrPath: `${directory}/ocr-raw.json`,
    extractedPath: `${directory}/extracted.json`,
    verificationPath: `${directory}/verification.json`,
    confirmationPath: `${directory}/confirmation.json`,
  };
}

export async function writeJsonFile(
  path: string,
  value: unknown,
): Promise<void> {
  const fs = getAppFileSystem();
  await fs.writeFile(path, JSON.stringify(value, null, 2), 'utf8');
}

export async function readJsonFile<T>(path: string): Promise<T> {
  const fs = getAppFileSystem();
  const text = await fs.readFile(path, 'utf8');
  return JSON.parse(text) as T;
}
