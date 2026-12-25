import { ApiError } from '../src/api/client';
import { improveWithAi } from '../src/ocr/aiExtraction';
import { parseDeliveryOrder } from '../src/ocr/parseDeliveryOrder';
import { aiNoticeText } from '../src/screens/DeliveryReviewScreen';

const device = parseDeliveryOrder({ text: 'DO No: KBS-DO-2026-0417' });

function failingWith(error: unknown) {
  return jest.fn(async () => {
    throw error;
  });
}

describe('improveWithAi outcomes', () => {
  it('reports a server that cannot be reached as offline', async () => {
    const result = await improveWithAi(
      'http://server',
      '/page.jpg',
      device,
      '',
      failingWith(new ApiError('Cannot reach the server.', 0)),
    );
    expect(result.outcome.status).toBe('offline');
    expect(result.extracted).toBe(device);
  });

  it('reports a slow AI step as failed, not offline', async () => {
    const result = await improveWithAi(
      'http://server',
      '/page.jpg',
      device,
      '',
      failingWith(new ApiError('The server did not answer in time.', 0, null, true)),
    );
    expect(result.outcome.status).toBe('failed');
    expect(aiNoticeText(result.outcome)).toContain('took too long');
    expect(aiNoticeText(result.outcome)).not.toContain('could not be reached');
  });

  it('reports a model error from the server as failed', async () => {
    const result = await improveWithAi(
      'http://server',
      '/page.jpg',
      device,
      '',
      failingWith(new ApiError('Gemini request failed (503).', 502)),
    );
    expect(result.outcome.status).toBe('failed');
    expect(aiNoticeText(result.outcome)).toContain('Gemini request failed (503)');
  });
});
