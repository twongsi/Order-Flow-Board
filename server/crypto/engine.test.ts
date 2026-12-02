import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MarketData } from '../../src/data/types';
import { loadCrypto } from '../../src/data/crypto';
import { CryptoEngine } from './engine';

vi.mock('../../src/data/crypto', () => ({ loadCrypto: vi.fn(), CRYPTO_STATUS_PREFIX: 'Crypto feed status:' }));

const NOW = Date.parse('2026-11-06T18:45:00Z');
const snapshot = (): MarketData => ({ market: 'crypto', source: 'test exchange', live: true, asOf: NOW, benchmark: 'BTC', assets: [] });

beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(NOW); vi.clearAllMocks(); });
afterEach(() => vi.useRealTimers());

describe('crypto engine refresh status', () => {
  it('preserves observation time and marks an outage non-live, then recovers', async () => {
    const data = snapshot();
    const refresh = vi.fn().mockRejectedValueOnce(new Error('all quote requests failed'))
      .mockImplementation(async () => ({ ...data, live: true, asOf: Date.now() }));
    vi.mocked(loadCrypto).mockResolvedValue({ data, feed: { load: vi.fn(), refresh } });
    const engine = new CryptoEngine({ count: 5, refreshSeconds: 60, exchange: 'auto', log: vi.fn() });
    try {
      await engine.start();
      await vi.advanceTimersByTimeAsync(60_000);
      expect(engine.marketData()?.asOf).toBe(NOW);
      expect(engine.marketData()?.live).toBe(false);
      expect(engine.status.lastRefresh).toBe(NOW);
      expect(engine.status.phase).toBe('error');
      expect(engine.status.lastError).toMatch(/all quote requests failed/);
      await vi.advanceTimersByTimeAsync(5 * 60_000);
      expect(engine.marketData()?.live).toBe(true);
      expect(engine.marketData()?.asOf).toBe(NOW + 6 * 60_000);
      expect(engine.status.phase).toBe('ready');
      expect(engine.status.lastError).toBeNull();
    } finally { engine.stop(); }
  });

  it('keeps a partial refresh warning visible in status', async () => {
    const data = snapshot();
    const refresh = vi.fn().mockResolvedValue({ ...data, note: 'Crypto feed status: 3/5 assets refreshed.' });
    vi.mocked(loadCrypto).mockResolvedValue({ data, feed: { load: vi.fn(), refresh } });
    const engine = new CryptoEngine({ count: 5, refreshSeconds: 60, exchange: 'auto', log: vi.fn() });
    try {
      await engine.start();
      await vi.advanceTimersByTimeAsync(60_000);
      expect(engine.status.lastError).toMatch(/3\/5/);
    } finally { engine.stop(); }
  });
});
