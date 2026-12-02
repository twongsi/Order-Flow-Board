import { describe, it, expect, vi } from 'vitest';
import type { MarketData } from '../src/data/types';
import { hostedSnapshot } from './hosted-market';
import { requestBudget } from './request-budget';
import { handleIntegrationApi, savedThaiSnapshot } from './integration-api';

const now = Date.parse('2026-12-02T17:00:00Z');
const snapshot = (changes: Partial<MarketData> = {}): MarketData => ({ market: 'us', source: 'Yahoo Finance', live: true, asOf: now - 60_000, marketOpen: true, benchmark: 'SPY', assets: [], ...changes });

describe('hosted data integrity', () => {
  it('marks stalled open-session observations unavailable without refreshing their time', () => {
    const data = snapshot({ asOf: now - 31 * 60_000 });
    const s = hostedSnapshot(data, now);
    expect(s.status.phase).toBe('error'); expect(s.data?.live).toBe(false); expect(s.data?.asOf).toBe(data.asOf);
  });
  it('retains closed-session observations as recorded data', () => {
    const s = hostedSnapshot(snapshot({ live: false, marketOpen: false, asOf: now - 3 * 86_400_000 }), now);
    expect(s.status.phase).toBe('ready'); expect(s.data?.live).toBe(false);
  });
  it('does not call future observations live', () => {
    expect(hostedSnapshot(snapshot({ asOf: now + 120_000 }), now).status.phase).toBe('error');
  });
  it('bounds actual outgoing requests per invocation', async () => {
    const fake = vi.fn(async () => new Response('{}')) as typeof fetch;
    const budget = requestBudget(2, 10_000, fake);
    await budget.fetch('https://example.test/a'); await budget.fetch('https://example.test/b');
    await expect(budget.fetch('https://example.test/c')).rejects.toThrow('budget');
    expect(fake).toHaveBeenCalledTimes(2); expect(budget.requests).toBe(2);
    const separate = requestBudget(1, 10_000, fake); await separate.fetch('https://example.test/d');
    expect(separate.requests).toBe(1);
  });
  it('does not start requests after its operation deadline', async () => {
    const fake = vi.fn(async () => new Response('{}')) as typeof fetch;
    await expect(requestBudget(10, -1, fake).fetch('https://example.test')).rejects.toThrow('timed out');
    expect(fake).not.toHaveBeenCalled();
  });
});

describe('Thai API and GII export contract', () => {
  it('serves accepted real-source observations with research gates and failure coverage', async () => {
    const res = await handleIntegrationApi(new URL('https://board.test/api/thai'));
    const data = await res!.json() as ReturnType<typeof savedThaiSnapshot>;
    expect(res?.status).toBe(200); expect(data.gii.productionEnabled).toBe(false); expect(data.live).toBe(false);
    expect(data.assets.length).toBeGreaterThan(0); expect(data.frequency).toBe('1wk');
    expect(data.coverage.requested).toBe(data.assets.length + data.coverage.failed.length);
    expect(data.sources.every(s => s.commit?.length === 40 && s.sha256?.length === 64)).toBe(true);
  });
  it('exports exactly the documented weekly schema for a selected symbol', async () => {
    const res = await handleIntegrationApi(new URL('https://board.test/api/gii/export?symbol=BCP'));
    expect(res?.headers.get('x-data-frequency')).toBe('1wk');
    const csv = await res!.text();
    expect(csv.split('\n')[0]).toBe('Date,Open,High,Low,Close,Adj Close,Volume');
    expect(csv.trim().split('\n').length).toBe(savedThaiSnapshot().assets.find(a => a.symbol === 'BCP')!.bars.length + 1);
  });
  it('rejects unknown symbols rather than exporting a default stock', async () => {
    const res = await handleIntegrationApi(new URL('https://board.test/api/gii/export?symbol=UNKNOWN'));
    expect(res?.status).toBe(400);
  });
  it('exports evidence preserving original observation timestamps', async () => {
    const res = await handleIntegrationApi(new URL('https://board.test/api/gii/export?format=json'));
    const data = await res!.json() as ReturnType<typeof savedThaiSnapshot>;
    expect(data.schemaVersion).toBe('gii-thai-board/v1'); expect(data.dataTimestamp).toBeNull();
    expect(data.sources[0].retrievedAt).toBe(savedThaiSnapshot().sources[0].retrievedAt);
    expect(data.gii.ordersEnabled).toBe(false);
  });
});
