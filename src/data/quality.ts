import type { Candle, OIPoint, StrikeRow } from './types';

export const finitePositive = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value) && value > 0;

export const finiteNonnegative = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0;

/** A bad price/volume must not become a zero return or a bearish signal. */
export function validCandle(c: Candle): boolean {
  return finiteNonnegative(c.t)
    && [c.o, c.h, c.l, c.c].every(finitePositive)
    && c.h >= Math.max(c.o, c.c, c.l)
    && c.l <= Math.min(c.o, c.c)
    && finiteNonnegative(c.v);
}

/** Reject a corrupt batch rather than silently bridge gaps left by bad bars. */
export function checkedCandles(candles: Candle[]): Candle[] {
  if (!candles.length || candles.some(c => !validCandle(c))) throw new Error('invalid or empty candle batch');
  const byTime = new Map<number, Candle>();
  for (const c of candles) {
    const tb = finiteNonnegative(c.tb) && c.tb <= c.v ? c.tb : undefined;
    byTime.set(c.t, { ...c, tb });
  }
  return [...byTime.values()].sort((a, b) => a.t - b.t);
}

/** Optional observations are omitted when invalid; no invented replacement. */
export function validOi(points: OIPoint[]): OIPoint[] {
  const byTime = new Map<number, OIPoint>();
  for (const p of points) if (finiteNonnegative(p.t) && finitePositive(p.oi)) byTime.set(p.t, p);
  return [...byTime.values()].sort((a, b) => a.t - b.t);
}

export const validStrike = ([price, call, put]: StrikeRow): boolean =>
  finitePositive(price) && finiteNonnegative(call) && finiteNonnegative(put);
