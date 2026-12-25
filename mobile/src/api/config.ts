/**
 * Backend address settings.
 *
 * The default is the trial laptop's Wi-Fi address. It can be changed on the
 * review page. Other useful values: http://10.0.2.2:8000 from the Android
 * emulator, http://localhost:8000 over USB with `adb reverse tcp:8000 tcp:8000`.
 *
 * Release builds only allow plain http:// to the hosts listed in
 * android/app/src/main/res/xml/network_security_config.xml. Update both if the
 * laptop's address changes.
 */
export const DEFAULT_API_BASE_URL = 'http://192.168.1.7:8000';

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
