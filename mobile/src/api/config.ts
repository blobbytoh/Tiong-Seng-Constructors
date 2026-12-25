/**
 * Backend address settings.
 *
 * 10.0.2.2 is the host machine from the Android emulator. On a physical phone,
 * enter the computer's LAN address on the review page, for example
 * http://192.168.1.20:8000.
 */
export const DEFAULT_API_BASE_URL = 'http://10.0.2.2:8000';

const SERVER_URL_PATTERN =
  /^(https?):\/\/([^/\s:?#]+)(?::(\d{1,5}))?(\/[^\s?#]*)?$/i;

/** Add a missing scheme, trim spaces and drop trailing slashes. */
export function normalizeServerUrl(raw: string): string {
  let value = raw.trim();
  if (value.length === 0) {
    return '';
  }
  if (!/^https?:\/\//i.test(value)) {
    value = `http://${value}`;
  }
  return value.replace(/\/+$/, '');
}

export function isValidServerUrl(raw: string): boolean {
  const normalized = normalizeServerUrl(raw);
  const match = SERVER_URL_PATTERN.exec(normalized);
  if (!match) {
    return false;
  }
  if (match[3] !== undefined) {
    const port = Number(match[3]);
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      return false;
    }
  }
  return match[2].length > 0;
}
