const blob = require('react-native-blob-util');
const mockFiles: Record<string, string> = blob.__mockFiles;

jest.mock('react-native-blob-util', () => {
  const files: Record<string, string> = {};
  return {
    __mockFiles: files,
    default: {
      fs: {
        dirs: { DocumentDir: '/docs' },
        exists: async (path: string) =>
          Object.prototype.hasOwnProperty.call(files, path),
        readFile: async (path: string) => files[path],
        writeFile: async (path: string, data: string) => {
          files[path] = data;
        },
        mkdir: async () => undefined,
        cp: async () => undefined,
      },
    },
  };
});

import { DEFAULT_API_BASE_URL } from '../src/api/config';
import { loadServerUrl, saveServerUrl } from '../src/api/serverSettings';

beforeEach(() => {
  Object.keys(mockFiles).forEach(key => {
    delete mockFiles[key];
  });
});

describe('server settings', () => {
  it('returns the default address when nothing is saved', async () => {
    await expect(loadServerUrl()).resolves.toBe(DEFAULT_API_BASE_URL);
  });

  it('saves a normalised address and loads it again', async () => {
    await expect(saveServerUrl(' 192.168.1.25:8000/ ')).resolves.toBe(
      'http://192.168.1.25:8000',
    );
    await expect(loadServerUrl()).resolves.toBe('http://192.168.1.25:8000');
    expect(
      JSON.parse(mockFiles['/docs/scanner-settings.json'] as string),
    ).toEqual({ serverUrl: 'http://192.168.1.25:8000' });
  });

  it('rejects an invalid address without writing the file', async () => {
    await expect(saveServerUrl('http://')).rejects.toThrow(
      'Enter a server address',
    );
    expect(mockFiles['/docs/scanner-settings.json']).toBeUndefined();
  });

  it('falls back to the default when the saved address is corrupt', async () => {
    mockFiles['/docs/scanner-settings.json'] = JSON.stringify({
      serverUrl: 'not a url',
    });
    await expect(loadServerUrl()).resolves.toBe(DEFAULT_API_BASE_URL);

    mockFiles['/docs/scanner-settings.json'] = '{broken json';
    await expect(loadServerUrl()).resolves.toBe(DEFAULT_API_BASE_URL);
  });
});

test('release builds allow plain http to the default server host', () => {
  const fs = require('fs') as { readFileSync: (path: string, encoding: string) => string };
  const path = require('path') as { join: (...parts: string[]) => string };
  const xml = fs.readFileSync(
    path.join('android', 'app', 'src', 'main', 'res', 'xml', 'network_security_config.xml'),
    'utf8',
  );
  const host = new URL(DEFAULT_API_BASE_URL).hostname;
  expect(xml).toContain(`>${host}</domain>`);
});
