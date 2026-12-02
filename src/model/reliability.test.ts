import { describe, expect, it } from 'vitest';
import { buildFlow, optionLevels, pctOf, sliceWindow, volumeProfile } from './flow';
import type { AssetSeries, Candle, MarketData } from '../data/types';

const NOW = Date.parse('2026-11-06T18:45:00Z');
const BAR = 300_000;
const hour = 12 * BAR;
const candle = (t: number, c: number, v = 100, tb?: number): Candle => ({ t, o: c, h: c, l: c, c, v, tb });

function series(symbol = 'BTC', n = 48): AssetSeries {
  const candles = Array.from({ length: n }, (_, i) => candle(NOW - (n - i) * BAR, 100 + i * 0.1, 100, 60));
  return { symbol, name: symbol, sector: 'l1', candles, oi: candles.map((c, i) => ({ t: c.t, oi: 1000 + i })) };
}

const crypto = (assets: AssetSeries[], asOf = NOW): MarketData => ({ market: 'crypto', source: 'test', live: true, asOf, benchmark: 'BTC', assets });

function stocks(): MarketData {
  const open = NOW - 24 * BAR;
  const assets = Array.from({ length: 6 }, (_, i): AssetSeries => ({
    ...series(`S${i}`, 24), prevClose: 100, avgSlotVol: Array(78).fill(50),
    options: { callVol: (i + 1) * 100, putVol: 100, strikes: [[90, 20, 100], [110, 100, 20]], asOf: NOW - 60_000 },
  }));
  return { market: 'us', source: 'test', live: true, asOf: NOW, session: { open, close: open + 78 * BAR }, benchmark: 'S0', assets };
}

describe('finite data and honest coverage', () => {
  it.each([NaN, Infinity, 0, -1])('excludes a corrupt latest close (%s) rather than issuing a signal', close => {
    const s = series();
    s.candles[s.candles.length - 1].c = close;
    const flow = buildFlow(crypto([s]), '1h');
    expect(flow.assets).toHaveLength(0);
    expect(flow.quality.excluded).toEqual([{ symbol: 'BTC', reason: 'invalid or unavailable price window' }]);
  });

  it('does not convert an invalid reference price into a zero return', () => {
    expect(pctOf(100, 0)).toBeNaN();
    const data = stocks();
    data.assets[0].prevClose = 0;
    expect(buildFlow(data, 'day').assets.some(a => a.symbol === 'S0')).toBe(false);
  });

  it('excludes an incomplete one-hour history and identifies the reason', () => {
    const flow = buildFlow(crypto([series('NEW', 6)]), '1h');
    expect(flow.assets).toHaveLength(0);
    expect(flow.quality.excluded[0].reason).toMatch(/incomplete/);
  });

  it('excludes stale prices rather than ranking them beside fresh prices', () => {
    const stale = series('OLD');
    stale.candles = stale.candles.slice(0, -5);
    const flow = buildFlow(crypto([series(), stale]), '1h');
    expect(flow.assets.map(a => a.symbol)).toEqual(['BTC']);
    expect(flow.quality.excluded).toContainEqual({ symbol: 'OLD', reason: 'price bars exceed the snapshot freshness limit' });
    expect(flow.assets[0].quality.priceAsOf).toBe(NOW);
    expect(flow.quality.interpretation).toBe('heuristic-not-probability');
  });

  it('does not use future candles in the price, profile or chart', () => {
    const s = series();
    const before = buildFlow(crypto([s]), '1h').assets[0];
    s.candles.push(candle(NOW + BAR, 10000, 1e9, 1e9));
    const after = buildFlow(crypto([s]), '1h').assets[0];
    expect(after.changePct).toBe(before.changePct);
    expect(after.support).toEqual(before.support);
    expect(after.resistance).toEqual(before.resistance);
    expect(after.points.every(p => p.t <= NOW)).toBe(true);
  });

  it('does not import future-dated option walls into a historical snapshot', () => {
    const s = series();
    s.options = { callVol: 500, putVol: 100, strikes: [[90, 0, 10000], [110, 10000, 0]], asOf: NOW + BAR };
    const a = buildFlow(crypto([s]), '1h').assets[0];
    expect(a.callPutRatio).toBeNull();
    expect(a.support?.kind).not.toBe('options');
    expect(a.resistance?.kind).not.toBe('options');
  });

  it('rejects an invalid volume and removes invalid optional scalars', () => {
    const s = series();
    s.funding = Infinity;
    s.oiUsd = NaN;
    const a = buildFlow(crypto([s]), '1h').assets[0];
    expect(a.funding).toBeNull();
    expect(a.oiValue).toBeNull();
    s.candles[s.candles.length - 1].v = -1;
    expect(buildFlow(crypto([s]), '1h').assets).toHaveLength(0);
  });

  it('does not create nonfinite option levels or volume profiles', () => {
    expect(optionLevels([[90, 0, Infinity], [95, 0, 100], [105, NaN, 0]], 100).support?.price).toBe(95);
    const bars = Array.from({ length: 6 }, (_, i) => ({ ...candle(i * BAR, 1e200, 1e200), l: 0.9e200, h: 1.1e200 }));
    expect(volumeProfile(bars)).toBeNull();
  });

  it('marks missing slot volume baselines unavailable instead of inflating RVOL', () => {
    const data = stocks();
    data.assets[0].avgSlotVol![12] = 0;
    expect(buildFlow(data, 'day').assets[0].rvol).toBeNull();
    data.assets[0].avgSlotVol![12] = NaN;
    expect(buildFlow(data, 'day').assets[0].rvol).toBeNull();
  });
});

describe('open-interest endpoint integrity', () => {
  it('ignores future OI and orders observations by timestamp', () => {
    const s = series();
    s.oi = [{ t: NOW + BAR, oi: 9000 }, { t: NOW - BAR, oi: 1100 }, { t: NOW - hour, oi: 1000 }];
    const a = buildFlow(crypto([s]), '1h').assets[0];
    expect(a.oiChangePct).toBeCloseTo(10);
    expect(a.buildUp.code).toBe('LONG_BUILD');
  });

  it('does not borrow the first future OI observation as the window baseline', () => {
    const s = series();
    s.oi = [{ t: NOW - hour + BAR, oi: 1000 }, { t: NOW - BAR, oi: 1100 }];
    const a = buildFlow(crypto([s]), '1h').assets[0];
    expect(a.oiChangePct).toBeNull();
    expect(a.checks.find(c => c.id === 'fresh')?.pass).toBeNull();
  });

  it('does not present stale or nonfinite OI as current participation', () => {
    const s = series();
    s.oi = [{ t: NOW - hour, oi: 1000 }, { t: NOW - 6 * BAR, oi: 1200 }, { t: NOW - BAR, oi: Infinity }];
    const a = buildFlow(crypto([s]), '1h').assets[0];
    expect(a.oiChangePct).toBeNull();
    expect(a.buildUp.code).toBe('NEUTRAL');
  });
});

describe('taker coverage and confirmation horizons', () => {
  it('requires taker coverage by volume as well as by bar count', () => {
    const s = series();
    s.candles[s.candles.length - 1] = { ...s.candles[s.candles.length - 1], v: 100000, tb: undefined };
    expect(buildFlow(crypto([s]), '1h').assets[0].takerBuyShare).toBeNull();
  });

  it('does not accept more aggressive-buy volume than total volume', () => {
    const s = series();
    s.candles = s.candles.map(c => ({ ...c, tb: c.v + 1 }));
    expect(buildFlow(crypto([s]), '1h').assets[0].takerBuyShare).toBeNull();
  });

  it('confirms the US 15-minute move with five minutes, not an hour', () => {
    const data = stocks();
    const s = data.assets[5];
    s.candles.splice(-4, 4, ...[100, 102, 103, 102].map((c, i) => candle(NOW - (4 - i) * BAR, c)));
    const a = buildFlow(data, '15m').assets.find(a => a.symbol === 'S5')!;
    expect(a.side).toBe('bullish');
    expect(a.checks.find(c => c.id === 'confirm')).toMatchObject({ label: 'The last 5 minutes agrees', pass: false });
  });

  it('does not count a sub-threshold price wiggle as directional confirmation', () => {
    const data = stocks();
    const s = data.assets[5];
    s.candles.splice(-4, 4, ...[100, 102, 102, 102.001].map((c, i) => candle(NOW - (4 - i) * BAR, c)));
    expect(buildFlow(data, '15m').assets.find(a => a.symbol === 'S5')!.checks.find(c => c.id === 'confirm')?.pass).toBe(false);
  });

  it('identifies an intrawindow gap instead of pretending the history is continuous', () => {
    const s = series();
    s.candles.splice(-6, 1);
    expect(sliceWindow(s, NOW - hour, NOW, false)?.complete).toBe(false);
    expect(buildFlow(crypto([s]), '1h').assets).toHaveLength(0);
  });
});

describe('option-volume timestamp and timeframe matching', () => {
  it('counts a fresh day proxy, but excludes session totals from intraday confirmation', () => {
    const data = stocks();
    const day = buildFlow(data, 'day').assets.find(a => a.symbol === 'S5')!;
    expect(day.checks.find(c => c.id === 'flow')?.pass).toBe(true);
    for (const window of ['1h', '15m'] as const) {
      const a = buildFlow(data, window).assets.find(a => a.symbol === 'S5')!;
      expect(a.callPutRatio).toBe(6); // context remains available
      expect(a.checks.find(c => c.id === 'flow')?.pass).toBeNull();
      expect(a.checks.find(c => c.id === 'flow')?.note).toMatch(/session-total/);
    }
  });

  it.each([undefined, NOW - 30 * 60_000, NOW + BAR])('does not confirm with missing, stale or future option time (%s)', at => {
    const data = stocks();
    data.assets[5].options!.asOf = at;
    expect(buildFlow(data, 'day').assets.find(a => a.symbol === 'S5')!.checks.find(c => c.id === 'flow')?.pass).toBeNull();
  });

  it('keeps invalid option ratios out of the board median', () => {
    const data = stocks();
    data.assets[4].options!.callVol = Infinity;
    data.assets[5].options!.putVol = 0;
    const flow = buildFlow(data, 'day');
    expect(flow.assets[4].callPutRatio).toBeNull();
    expect(flow.assets[5].callPutRatio).toBeNull();
    expect(flow.assets.every(a => a.checks.find(c => c.id === 'flow')?.pass === null)).toBe(true);
  });
});
