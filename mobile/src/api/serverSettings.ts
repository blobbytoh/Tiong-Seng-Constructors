import { getAppFileSystem, readJsonFile, writeJsonFile } from '../ocr/scanStorage';
import {
  DEFAULT_API_BASE_URL,
  isValidServerUrl,
  normalizeServerUrl,
} from './config';

const SETTINGS_FILE = 'scanner-settings.json';

function settingsPath(): string {
  return `${getAppFileSystem().dirs.DocumentDir}/${SETTINGS_FILE}`;
}

/** Load the saved backend address, or the default address. */
export async function loadServerUrl(): Promise<string> {
  try {
    const fs = getAppFileSystem();
    const path = settingsPath();
    if (!(await fs.exists(path))) {
      return DEFAULT_API_BASE_URL;
    }
    const data = await readJsonFile<{ serverUrl?: unknown }>(path);
    if (typeof data.serverUrl === 'string' && isValidServerUrl(data.serverUrl)) {
      return normalizeServerUrl(data.serverUrl);
    }
  } catch {
    // Storage or settings file problems fall back to the default address.
  }
  return DEFAULT_API_BASE_URL;
}

/** Validate, normalise and save the backend address. */
export async function saveServerUrl(raw: string): Promise<string> {
  const normalized = normalizeServerUrl(raw);
  if (!isValidServerUrl(normalized)) {
    throw new Error(
      'Enter a server address like http://192.168.1.20:8000.',
    );
  }
  await writeJsonFile(settingsPath(), { serverUrl: normalized });
  return normalized;
}
