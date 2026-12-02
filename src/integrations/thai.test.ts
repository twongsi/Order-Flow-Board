import { describe, expect, it } from 'vitest';
import { buildThaiSnapshot, exportGiiBundle, exportGiiWeeklyCsv, parseThaiCsv, type ThaiSource } from './thai';
import { thaiSession } from './thaiCalendar';
import { loadThaiSnapshot, thaiSourceUrl } from '../../server/thai/provider';

const source: ThaiSource = { provider: 'Fixture: synthetic test data', url: 'https://example.test/PTT.csv', commit: 'a'.repeat(40), sha256: 'b'.repeat(64),
  retrievedAt: '2026-12-02T10:00:00Z', revisionPublishedAt: '2026-12-02T09:00:00Z', dataTimestamp: null, frequency: '1wk', dateSemantics: 'WEEK_START', priceBasis: 'YAHOO_ADJUSTED_PROXY_UNVERIFIED', independentVerification: false };
const csv = 'Date,Open,High,Low,Close,Adj Close,Volume\n2026-11-23,10,12,9,11,11,100\n2026-11-30,11,13,10,12,12,50\n';
const metadata = { symbol: 'PTT', market: 'SET' as const, sector: 'ENERG', industry: 'RESOURC', source };
const series = () => parseThaiCsv(csv, metadata);

describe('Thai source intake', () => {
  it('retains exact dated observations and distinguishes price from observation time', () => {
    const s = parseThaiCsv('\uFEFF' + csv.replace('Date,', '"Date",'), metadata);
    expect(s.bars).toHaveLength(2);
    expect(s.bars[1]).toMatchObject({ date: '2026-11-30', close: 12, volume: 50 });
    expect(s.source.dataTimestamp).toBeNull();
  });
  it('rejects duplicate dates instead of choosing a revision silently', () => {
    expect(() => parseThaiCsv(csv.replace('2026-11-30', '2026-11-23'), metadata)).toThrow(/duplicate/);
  });
  it('rejects nonfinite, missing and impossible OHLC observations', () => {
    expect(() => parseThaiCsv(csv.replace(',12,12,50', ',NaN,12,50'), metadata)).toThrow(/invalid/);
    expect(() => parseThaiCsv(csv.replace(',12,12,50', ',,12,50'), metadata)).toThrow(/missing/);
    expect(() => parseThaiCsv(csv.replace(',13,10,12,', ',11,10,12,'), metadata)).toThrow(/inconsistent OHLC/);
  });
  it('refuses future, invalid-calendar and non-Monday weekly timestamps', () => {
    expect(() => parseThaiCsv(csv.replace('2026-11-30', '2026-12-07'), metadata)).toThrow(/future/);
    expect(() => parseThaiCsv(csv.replace('2026-11-30', '2026-02-30'), metadata)).toThrow(/invalid/);
    expect(() => parseThaiCsv(csv.replace('2026-11-30', '2026-11-29'), metadata)).toThrow(/Monday/);
  });
  it('prevents daily data being relabeled WEEK_START', () => {
    expect(() => parseThaiCsv(csv, { ...metadata, source: { ...source, frequency: '1d' } })).toThrow(/semantics/);
    const daily = parseThaiCsv(csv, { ...metadata, source: { ...source, frequency: '1d', dateSemantics: 'TRADING_DATE' } });
    expect(() => exportGiiWeeklyCsv(daily)).toThrow(/actual weekly/);
  });
});

describe('Thai research snapshot and GII boundaries', () => {
  it('withholds relative volume on a partial current week', () => {
    const snapshot = buildThaiSnapshot([series()], { now: new Date('2026-12-02T12:00:00Z') });
    expect(snapshot.assets[0]).toMatchObject({ latestPeriodComplete: false, volumeRatio: null, freshness: 'CURRENT_PERIOD_PROVISIONAL' });
    expect(snapshot.live).toBe(false);
    expect(snapshot.dataTimestamp).toBeNull();
    expect(snapshot.gii).toMatchObject({ productionEnabled: false, pointInTimeEligible: false, ordersEnabled: false });
  });
  it('an old partial snapshot does not become complete when viewed later', () => {
    const snapshot = buildThaiSnapshot([series()], { now: new Date('2026-12-21T12:00:00Z') });
    expect(snapshot.assets[0]).toMatchObject({ latestPeriodComplete: false, volumeRatio: null, freshness: 'STALE' });
  });
  it('computes completed-period volume only from the preceding 20 observations', () => {
    const s = series();
    s.bars = Array.from({ length: 21 }, (_, i) => ({ date: new Date(Date.UTC(2026, 6, 6 + i * 7)).toISOString().slice(0, 10), open: 10, high: 12, low: 9, close: 11, adjustedClose: 11, volume: i === 20 ? 200 : 100 }));
    const snapshot = buildThaiSnapshot([s], { now: new Date('2026-12-02T12:00:00Z') });
    expect(snapshot.assets[0].volumeRatio).toBe(2);
  });
  it('keeps coverage failures visible and exports exact GII parser columns', async () => {
    const snapshot = buildThaiSnapshot([series()], { now: new Date('2026-12-02T12:00:00Z'), requested: 2, failed: [{ symbol: 'BAD', reason: 'invalid price' }] });
    expect(snapshot.status).toBe('PARTIAL');
    expect(snapshot.coverage.complete).toBe(false);
    const bundle = await exportGiiBundle(snapshot);
    expect(bundle.series[0].csv).toBe(csv);
    expect(bundle.series[0].csvSha256).toMatch(/^[a-f0-9]{64}$/);
    expect(bundle.series[0].sourceSha256).toBe('b'.repeat(64));
    expect(bundle.productionEnabled).toBe(false);
  });
  it('retains zero-volume bars without converting them to positive flow', () => {
    const s = parseThaiCsv(csv.replace(',50\n', ',0\n'), metadata);
    const snapshot = buildThaiSnapshot([s], { now: new Date('2026-12-02T12:00:00Z') });
    expect(snapshot.assets[0].bars[1].volume).toBe(0);
    expect(snapshot.assets[0].qualityNotes.join(' ')).toContain('Zero-volume');
  });
  it('rejects duplicate securities and post-as-of source retrievals', () => {
    expect(() => buildThaiSnapshot([series(), series()], { now: new Date('2026-12-02T12:00:00Z') })).toThrow(/duplicate symbol/);
    expect(() => buildThaiSnapshot([series()], { now: new Date('2026-12-01T12:00:00Z') })).toThrow(/predates/);
  });
});

describe('HTTP source failures', () => {
  it('returns explicit unavailable coverage when the source is offline, with no simulated prices', async () => {
    const snapshot = await loadThaiSnapshot({ symbols: ['PTT'], now: new Date('2026-12-02T12:00:00Z'), fetcher: (async () => new Response('offline', { status: 503 })) as typeof fetch });
    expect(snapshot.status).toBe('UNAVAILABLE');
    expect(snapshot.assets).toEqual([]);
    expect(snapshot.coverage.failed[0].reason).toContain('503');
  });
  it('blocks floating commits and path traversal', () => {
    expect(() => thaiSourceUrl('data/market/prices/PTT.csv', 'main')).toThrow(/immutable/);
    expect(() => thaiSourceUrl('../../secret')).toThrow(/allowlisted/);
  });
});

describe('Thai domestic-equity sessions', () => {
  const calendar = { from: '2026-01-01', through: '2026-12-31', holidays: ['2026-12-10'] };
  it('uses Bangkok lunch and afternoon sessions rather than US slots', () => {
    expect(thaiSession(new Date('2026-12-02T05:45:00Z'), calendar).phase).toBe('INTERMISSION');
    expect(thaiSession(new Date('2026-12-02T06:57:00Z'), calendar).phase).toBe('OPENING_AUCTION_AFTERNOON');
    expect(thaiSession(new Date('2026-12-02T07:01:00Z'), calendar).continuousTrading).toBe(true);
    expect(thaiSession(new Date('2026-12-02T09:37:00Z'), calendar).phase).toBe('CLOSING_AUCTION');
  });
  it('blocks weekday open claims without calendar coverage and respects holidays/weekends', () => {
    expect(thaiSession(new Date('2026-12-02T04:00:00Z')).phase).toBe('CALENDAR_UNVERIFIED');
    expect(thaiSession(new Date('2026-12-10T04:00:00Z'), calendar).phase).toBe('HOLIDAY');
    expect(thaiSession(new Date('2026-12-06T04:00:00Z'), calendar).phase).toBe('CLOSED');
  });
});

