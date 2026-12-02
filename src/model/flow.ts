import type { AssetSeries, Candle, MarketData, MarketId, StrikeRow } from '../data/types';
import { sectorLabel } from '../data/universe';
import { finiteNonnegative, finitePositive, validCandle, validOi, validStrike } from '../data/quality';

/**
 * The flow model: every asset read over a window, sorted onto a side (bullish,
 * bearish or rangebound), given a build-up (how participation moved with
 * price), five checks of conviction, levels and a zone.
 *
 * Crypto reads build-up from perpetual open interest, the same way a futures
 * board does: price and OI together.
 *
 * US stocks have no single-stock futures, so build-up comes from volume: is
 * the move happening on more or less volume than this stock usually trades by
 * this point in the session (relative volume)? Levels come from listed option
 * open interest by strike (put wall / call wall).
 */

export type WindowId = '24h' | '4h' | '1h' | 'day' | '15m' | '5m';
export type Side = 'bullish' | 'bearish' | 'rangebound';
export type Dir = Exclude<Side, 'rangebound'>;

export interface WindowDef {
  id: WindowId;
  label: string;
  minutes: number | null; // null = the US session since the previous close
  floor: number; // smallest move, %, that counts as a direction
  confirm: WindowId; // the shorter window the "agrees" check compares with
  scope: string;
}

export const WINDOWS: Record<MarketId, WindowDef[]> = {
  crypto: [
    { id: '24h', label: '24h', minutes: 1440, floor: 1, confirm: '1h', scope: 'over the last 24 hours' },
    { id: '4h', label: '4h', minutes: 240, floor: 0.5, confirm: '1h', scope: 'over the last 4 hours' },
    { id: '1h', label: '1h', minutes: 60, floor: 0.25, confirm: '15m', scope: 'over the last hour' },
  ],
  us: [
    { id: 'day', label: 'Day', minutes: null, floor: 0.5, confirm: '1h', scope: 'since the previous close' },
    { id: '1h', label: '1h', minutes: 60, floor: 0.25, confirm: '15m', scope: 'over the last hour' },
    { id: '15m', label: '15m', minutes: 15, floor: 0.12, confirm: '5m', scope: 'over the last 15 minutes' },
  ],
};

/** Windows used only as the "shorter window agrees" check, not offered on the board. */
const CHECK_ONLY: Record<MarketId, WindowDef[]> = {
  crypto: [
    { id: '15m', label: '15m', minutes: 15, floor: 0.12, confirm: '5m', scope: 'over the last 15 minutes' },
    { id: '5m', label: '5m', minutes: 5, floor: 0.05, confirm: '5m', scope: 'over the last 5 minutes' },
  ],
  us: [{ id: '5m', label: '5m', minutes: 5, floor: 0.05, confirm: '5m', scope: 'over the last 5 minutes' }],
};

export const windowDef = (market: MarketId, id: WindowId): WindowDef =>
  WINDOWS[market].find(w => w.id === id) ?? CHECK_ONLY[market].find(w => w.id === id) ?? WINDOWS[market][0];

export type BuildUpCode =
  | 'LONG_BUILD' | 'SHORT_COVER' | 'SHORT_BUILD' | 'LONG_UNWIND' // crypto, from OI
  | 'ACCUMULATION' | 'DRIFT_UP' | 'DISTRIBUTION' | 'DRIFT_DOWN' // US, from relative volume
  | 'NEUTRAL';

export interface BuildUp {
  code: BuildUpCode;
  label: string;
  /** true: new positions / heavy volume behind the move. false: positions closing / thin volume. */
  fresh: boolean;
  dir: Dir | null;
}

export const BUILDUPS: Record<BuildUpCode, BuildUp> = {
  LONG_BUILD: { code: 'LONG_BUILD', label: 'Long build-up', fresh: true, dir: 'bullish' },
  SHORT_COVER: { code: 'SHORT_COVER', label: 'Short covering', fresh: false, dir: 'bullish' },
  SHORT_BUILD: { code: 'SHORT_BUILD', label: 'Short build-up', fresh: true, dir: 'bearish' },
  LONG_UNWIND: { code: 'LONG_UNWIND', label: 'Long unwinding', fresh: false, dir: 'bearish' },
  ACCUMULATION: { code: 'ACCUMULATION', label: 'Bought on heavy volume', fresh: true, dir: 'bullish' },
  DRIFT_UP: { code: 'DRIFT_UP', label: 'Rising on light volume', fresh: false, dir: 'bullish' },
  DISTRIBUTION: { code: 'DISTRIBUTION', label: 'Sold on heavy volume', fresh: true, dir: 'bearish' },
  DRIFT_DOWN: { code: 'DRIFT_DOWN', label: 'Falling on light volume', fresh: false, dir: 'bearish' },
  NEUTRAL: { code: 'NEUTRAL', label: 'No change in participation', fresh: false, dir: null },
};

export type CheckId = 'fresh' | 'confirm' | 'flow' | 'market' | 'sector';
export interface Check {
  id: CheckId;
  label: string;
  pass: boolean | null; // null: cannot be measured (not counted)
  note: string;
}

export interface Level {
  price: number;
  weight: number; // OI or volume at the level
  distancePct: number;
  kind: 'options' | 'volume';
}

export interface Zone {
  low: number;
  high: number;
  from: number;
  to: number;
}

export interface ProfileRow {
  price: number;
  /** options: put OI / call OI. volume: volume below / above spot split onto the matching side. */
  left: number;
  right: number;
}

export interface Point {
  t: number;
  pct: number;
}

export interface FlowAsset {
  symbol: string;
  name: string;
  sector: string;
  sectorLabel: string;
  price: number;
  base: number;
  changePct: number;
  side: Side;
  points: Point[];
  buildUp: BuildUp;
  /** crypto: OI change over the window, %. */
  oiChangePct: number | null;
  /** US: window volume against its usual pace (1 = normal). */
  rvol: number | null;
  /** Share of volume bought by takers over the window (crypto, when reported). */
  takerBuyShare: number | null;
  funding: number | null;
  oiValue: number | null;
  callPutRatio: number | null;
  checks: Check[];
  checksHeld: number;
  checksCounted: number;
  strength: number;
  rank: number | null;
  support: Level | null;
  resistance: Level | null;
  zone: Zone | null;
  profile: ProfileRow[];
  candles: Candle[]; // the window's candles, for the detail chart
  isBenchmark: boolean;
  quality: {
    /** Derived candle coverage, not a tick-level exchange timestamp. */
    priceAsOf: number;
    /** Lag against the supplied snapshot; consumers must also check wall-clock age. */
    priceLagMs: number;
    windowComplete: boolean;
    warnings: string[];
  };
}

export interface FlowSector {
  id: string;
  label: string;
  changePct: number;
  lean: Side | 'mixed';
  bullish: number;
  bearish: number;
  rangebound: number;
  symbols: string[];
}

export interface Flow {
  market: MarketId;
  window: WindowDef;
  asOf: number;
  start: number;
  end: number;
  source: string;
  live: boolean;
  note?: string;
  benchmark: FlowAsset | null;
  assets: FlowAsset[];
  bullish: FlowAsset[];
  bearish: FlowAsset[];
  rangebound: FlowAsset[];
  sectors: FlowSector[];
  featured: { bullish: FlowAsset[]; bearish: FlowAsset[] };
  quality: {
    excluded: Array<{ symbol: string; reason: string }>;
    priceLagLimitMs: number;
    interpretation: 'heuristic-not-probability';
  };
}

const MIN = 60_000;
const BAR = 5 * MIN;
/** Explicit data-quality policy, not an empirically fitted trading threshold. */
export const PRICE_LAG_LIMIT_MS = 2 * BAR;
const OPTION_VOLUME_LAG_LIMIT_MS = 15 * MIN;
/** Big cards shown on each side of the board. */
const CARDS_PER_SIDE = 3;
/** How strength is mixed: 45% size of move, 35% conviction behind it, 20% checks held. */
const MIX_MOVE = 0.45;
const MIX_CONVICTION = 0.35;
const MIX_CHECKS = 0.2;

export const pctOf = (now: number, from: number) => (Number.isFinite(now) && finitePositive(from) ? ((now - from) / from) * 100 : NaN);
const sign = (x: number | null | undefined, eps = 1e-9): -1 | 0 | 1 => (x == null || !Number.isFinite(x) || Math.abs(x) <= eps ? 0 : x > 0 ? 1 : -1);

export function median(values: number[]): number {
  if (!values.length) return 0;
  const s = [...values].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

/** Where `value` ranks among `pool`, from 0 (smallest) to 1 (largest). */
function rankIn(pool: number[], value: number): number {
  const others = pool.length - 1;
  return others > 0 ? pool.filter(x => x < value).length / others : 1;
}

/** The window's start time for a market file. */
export function windowStart(data: Pick<MarketData, 'asOf' | 'session'>, win: WindowDef): number {
  if (win.minutes == null) return data.session?.open ?? data.asOf - 390 * MIN;
  return data.asOf - win.minutes * MIN;
}

interface Slice {
  base: number;
  candles: Candle[];
  points: Point[];
  complete: boolean;
}

/**
 * The candles inside [start, asOf] and the price the move is measured from:
 * the close of the bar before the window (or the US previous close for the
 * day window), else the first bar's open.
 */
export function sliceWindow(series: AssetSeries, start: number, asOf: number, usePrevClose: boolean): Slice | null {
  if (!Number.isFinite(start) || !Number.isFinite(asOf) || asOf <= start || series.candles.some(c => !finiteNonnegative(c.t))) return null;
  // Snapshot calculations never read candles that start in the future.
  const all = [...new Map(series.candles.filter(c => c.t < asOf).map(c => [c.t, c])).values()].sort((a, b) => a.t - b.t);
  if (!all.length) return null;
  const i = all.findIndex(c => c.t >= start);
  if (i < 0) return null;
  const candles = all.slice(i);
  if (!candles.length || candles.some(c => !validCandle(c))) return null;
  const previous = i > 0 ? all[i - 1] : null;
  if (previous && !validCandle(previous)) return null;
  if (usePrevClose && series.prevClose != null && !finitePositive(series.prevClose)) return null;
  let base: number;
  if (usePrevClose && finitePositive(series.prevClose)) base = series.prevClose;
  else if (i > 0) base = all[i - 1].c;
  else base = candles[0].o;
  if (!finitePositive(base)) return null;
  const startsOnTime = candles[0].t < start + BAR;
  const baselineCovered = usePrevClose && finitePositive(series.prevClose)
    || (previous ? previous.t + BAR >= start && candles[0].t - previous.t <= BAR : candles[0].t <= start);
  const contiguous = candles.every((c, j) => j === 0 || c.t - candles[j - 1].t <= BAR);
  const complete = startsOnTime && baselineCovered && contiguous;
  const points: Point[] = [{ t: candles[0].t, pct: 0 }];
  for (const c of candles) points.push({ t: Math.min(c.t + BAR, asOf), pct: pctOf(c.c, base) });
  return { base, candles, points, complete };
}

/** Only an observation at/before t, within the stated freshness tolerance. */
function oiAt(series: AssetSeries, t: number): number | null {
  const oi = validOi(series.oi ?? []);
  if (!oi?.length) return null;
  let best: { t: number; oi: number } | null = null;
  for (const p of oi) {
    if (p.t <= t) best = p;
    else break;
  }
  return best && t - best.t <= PRICE_LAG_LIMIT_MS ? best.oi : null;
}

/** Volume over [start, asOf] against what this asset usually trades over the same slots. */
function relativeVolume(series: AssetSeries, candles: Candle[], sessionOpen: number | undefined): number | null {
  const avg = series.avgSlotVol;
  if (!avg?.length || sessionOpen == null || !candles.length) return null;
  let actual = 0;
  let usual = 0;
  for (const c of candles) {
    const slot = Math.floor((c.t - sessionOpen) / BAR);
    // Missing/zero slot baselines must not inflate RVOL by shrinking its denominator.
    if (slot < 0 || slot >= avg.length || !finitePositive(avg[slot])) return null;
    actual += c.v;
    usual += avg[slot];
  }
  return finitePositive(usual) && Number.isFinite(actual / usual) ? actual / usual : null;
}

function buildUpOf(market: MarketId, dir: -1 | 0 | 1, oiChangePct: number | null, rvol: number | null): BuildUp {
  if (dir === 0) return BUILDUPS.NEUTRAL;
  if (market === 'crypto') {
    if (oiChangePct == null || Math.abs(oiChangePct) < 0.05) return BUILDUPS.NEUTRAL;
    if (dir > 0) return oiChangePct > 0 ? BUILDUPS.LONG_BUILD : BUILDUPS.SHORT_COVER;
    return oiChangePct > 0 ? BUILDUPS.SHORT_BUILD : BUILDUPS.LONG_UNWIND;
  }
  if (rvol == null) return BUILDUPS.NEUTRAL;
  const heavy = rvol >= 1;
  if (dir > 0) return heavy ? BUILDUPS.ACCUMULATION : BUILDUPS.DRIFT_UP;
  return heavy ? BUILDUPS.DISTRIBUTION : BUILDUPS.DRIFT_DOWN;
}

/** The heaviest option OI on each side of spot: puts below as support, calls above as resistance. */
export function optionLevels(strikes: StrikeRow[], spot: number): { support: Level | null; resistance: Level | null } {
  let support: Level | null = null;
  let resistance: Level | null = null;
  if (!finitePositive(spot)) return { support, resistance };
  for (const [k, call, put] of strikes.filter(validStrike)) {
    if (k <= spot && put > 0 && (!support || put > support.weight)) support = { price: k, weight: put, distancePct: pctOf(k, spot), kind: 'options' };
    if (k >= spot && call > 0 && (!resistance || call > resistance.weight)) resistance = { price: k, weight: call, distancePct: pctOf(k, spot), kind: 'options' };
  }
  return { support, resistance };
}

const PROFILE_BINS = 36;

/** Volume by price over the candles: [low edge, volume] buckets. */
export function volumeProfile(candles: Candle[], bins = PROFILE_BINS): { lo: number; step: number; vol: number[] } | null {
  candles = candles.filter(validCandle);
  if (!Number.isSafeInteger(bins) || bins < 1 || bins > 10_000) return null;
  if (candles.length < 6) return null;
  let lo = Infinity;
  let hi = -Infinity;
  for (const c of candles) { lo = Math.min(lo, c.l); hi = Math.max(hi, c.h); }
  if (!(hi > lo)) return null;
  const step = (hi - lo) / bins;
  if (!finitePositive(step)) return null;
  const vol = new Array<number>(bins).fill(0);
  for (const c of candles) {
    const typical = (c.h + c.l + c.c) / 3;
    const b = Math.min(bins - 1, Math.max(0, Math.floor((typical - lo) / step)));
    vol[b] += c.v * typical;
  }
  if (vol.some(v => !finiteNonnegative(v))) return null;
  return { lo, step, vol };
}

/**
 * Volume shelves: the price bands where the most trading happened over the
 * last two sessions, below and above the price. Bands right next to the price
 * are skipped (they are "here", not a level): a shelf must be at least about
 * three typical 5-minute ranges away.
 */
export function volumeLevels(candles: Candle[], spot: number): { support: Level | null; resistance: Level | null } {
  const vp = volumeProfile(candles);
  if (!vp) return { support: null, resistance: null };
  const ranges = candles.map(c => (c.h - c.l) / (c.c || 1)).filter(r => r > 0).sort((a, b) => a - b);
  const typicalRange = ranges.length ? ranges[Math.floor(ranges.length / 2)] : 0.002;
  const minGap = Math.max(spot * 0.003, spot * typicalRange * 3, vp.step);
  let support: Level | null = null;
  let resistance: Level | null = null;
  vp.vol.forEach((v, b) => {
    const mid = vp.lo + (b + 0.5) * vp.step;
    if (Math.abs(mid - spot) < minGap || v <= 0) return;
    // Only local peaks count as shelves.
    const left = vp.vol[b - 1] ?? 0;
    const right = vp.vol[b + 1] ?? 0;
    if (v < left || v < right) return;
    if (mid < spot && (!support || v > support.weight)) support = { price: mid, weight: v, distancePct: pctOf(mid, spot), kind: 'volume' };
    if (mid > spot && (!resistance || v > resistance.weight)) resistance = { price: mid, weight: v, distancePct: pctOf(mid, spot), kind: 'volume' };
  });
  return { support, resistance };
}

function profileRows(series: AssetSeries, spot: number, lookback: Candle[]): ProfileRow[] {
  const strikes = series.options?.strikes.filter(validStrike);
  if (strikes?.length) {
    const sorted = strikes.filter(validStrike).sort((a, b) => a[0] - b[0]);
    const below = sorted.filter(r => r[0] <= spot).slice(-6);
    const above = sorted.filter(r => r[0] > spot).slice(0, 6);
    return [...below, ...above].map(([price, call, put]) => ({ price, left: put, right: call }));
  }
  const vp = volumeProfile(lookback, 12);
  if (!vp) return [];
  return vp.vol.map((v, b) => {
    const price = vp.lo + (b + 0.5) * vp.step;
    return { price, left: price <= spot ? v : 0, right: price > spot ? v : 0 };
  });
}

/** The 15-minute stretch where the most participation was added while price moved the side's way. */
export function readZone(slice: Candle[], series: AssetSeries, dir: Dir, market: MarketId): Zone | null {
  const span = 3;
  if (slice.length < span || slice.some(c => !validCandle(c))) return null;
  const want = dir === 'bullish' ? 1 : -1;
  let best: { score: number; zone: Zone } | null = null;
  for (let end = span - 1; end < slice.length; end++) {
    const first = slice[end - span + 1];
    const last = slice[end];
    if (last.t - first.t !== (span - 1) * BAR) continue;
    if (sign(last.c - first.o) !== want) continue;
    let score: number;
    if (market === 'crypto' && series.oi?.length) {
      const a = oiAt(series, first.t);
      const b = oiAt(series, last.t + BAR);
      if (a == null || b == null) continue;
      score = b - a;
    } else {
      score = 0;
      for (let i = end - span + 1; i <= end; i++) score += slice[i].v;
    }
    if (!(score > 0) || (best && score <= best.score)) continue;
    let low = Infinity;
    let high = -Infinity;
    for (let i = end - span + 1; i <= end; i++) { low = Math.min(low, slice[i].l); high = Math.max(high, slice[i].h); }
    best = { score, zone: { low, high, from: first.t, to: last.t + BAR } };
  }
  return best?.zone ?? null;
}

const fmtPct = (v: number | null | undefined, d = 2) =>
  v == null || !Number.isFinite(v) ? '—' : `${v > 0 ? '+' : v < 0 ? '−' : ''}${Math.abs(v).toFixed(d)}%`;

interface Raw {
  series: AssetSeries;
  slice: Slice;
  changePct: number;
  side: Side;
  confirmPct: number | null;
  oiChangePct: number | null;
  rvol: number | null;
  takerBuyShare: number | null;
  buildUp: BuildUp;
  quality: FlowAsset['quality'];
}

function optionsVolumeFresh(series: AssetSeries, data: MarketData): boolean {
  const at = series.options?.asOf;
  return finiteNonnegative(at) && at <= data.asOf && data.asOf - at <= OPTION_VOLUME_LAG_LIMIT_MS
    && (data.session == null || at >= data.session.open);
}

export function buildFlow(data: MarketData, windowId: WindowId, opts: { symbols?: ReadonlySet<string> } = {}): Flow {
  if (!finiteNonnegative(data.asOf)) throw new Error('market asOf must be a finite timestamp');
  const win = windowDef(data.market, windowId);
  const start = windowStart(data, win);
  const confirmWin = windowDef(data.market, win.confirm);
  const confirmStart = windowStart(data, confirmWin);
  const usePrev = win.minutes == null;

  const raws: Raw[] = [];
  const excluded: Flow['quality']['excluded'] = [];
  for (const input of data.assets) {
    // Keep all secondary calculations (zones included) inside this snapshot.
    const optionsInFuture = finiteNonnegative(input.options?.asOf) && input.options!.asOf! > data.asOf;
    const series = {
      ...input,
      oi: validOi(input.oi ?? []).filter(p => p.t <= data.asOf),
      options: optionsInFuture ? null : input.options,
      oiUsd: input.oi?.some(p => Number.isFinite(p.t) && p.t > data.asOf) ? null : input.oiUsd,
    };
    if (opts.symbols && !opts.symbols.has(series.symbol) && series.symbol !== data.benchmark) continue;
    const slice = sliceWindow(series, start, data.asOf, usePrev);
    if (!slice) { excluded.push({ symbol: series.symbol, reason: 'invalid or unavailable price window' }); continue; }
    if (!slice.complete && !usePrev) { excluded.push({ symbol: series.symbol, reason: 'incomplete requested price window' }); continue; }
    const last = slice.candles[slice.candles.length - 1];
    const priceAsOf = Math.min(last.t + BAR, data.asOf);
    const priceLagMs = Math.max(0, data.asOf - priceAsOf);
    if (priceLagMs > PRICE_LAG_LIMIT_MS) { excluded.push({ symbol: series.symbol, reason: 'price bars exceed the snapshot freshness limit' }); continue; }
    const changePct = pctOf(last.c, slice.base);
    if (!Number.isFinite(changePct)) { excluded.push({ symbol: series.symbol, reason: 'invalid price change' }); continue; }
    const side: Side = Math.abs(changePct) >= win.floor ? (changePct > 0 ? 'bullish' : 'bearish') : 'rangebound';
    const cSlice = sliceWindow(series, confirmStart, data.asOf, confirmWin.minutes == null);
    const confirmPct = cSlice?.complete ? pctOf(cSlice.candles[cSlice.candles.length - 1].c, cSlice.base) : null;

    let oiChangePct: number | null = null;
    if (series.oi?.length) {
      const a = oiAt(series, start);
      const b = oiAt(series, priceAsOf);
      if (a != null && b != null) {
        const change = pctOf(b, a);
        if (Number.isFinite(change)) oiChangePct = change;
      }
    }
    const rvol = data.market === 'us' && slice.complete ? relativeVolume(series, slice.candles, data.session?.open) : null;
    let takerBuyShare: number | null = null;
    const vol = slice.candles.reduce((s, c) => s + c.v, 0);
    // Taker split over the bars that carry it, when they cover most of the window.
    const withTaker = slice.candles.filter(c => finiteNonnegative(c.tb) && c.tb <= c.v);
    const takerVol = withTaker.reduce((s, c) => s + c.v, 0);
    if (vol > 0 && withTaker.length >= slice.candles.length * 0.8 && takerVol >= vol * 0.8) {
      const share = withTaker.reduce((s, c) => s + (c.tb ?? 0), 0) / takerVol;
      if (Number.isFinite(share) && share >= 0 && share <= 1) takerBuyShare = share;
    }
    const buildUp = buildUpOf(data.market, sign(changePct), oiChangePct, rvol);
    const warnings: string[] = [];
    if (!slice.complete) warnings.push('Incomplete session bars: day change uses the previous close; volume confirmation unavailable.');
    if (last.t + BAR > data.asOf) warnings.push('The latest 5-minute candle is still forming.');
    if (priceLagMs > 0) warnings.push('Price bars lag this market snapshot.');
    if (data.market === 'crypto' && oiChangePct == null) warnings.push('Open interest does not cover both window endpoints with fresh observations.');
    raws.push({ series, slice, changePct, side, confirmPct, oiChangePct, rvol, takerBuyShare, buildUp,
      quality: { priceAsOf, priceLagMs, windowComplete: slice.complete, warnings } });
  }

  // Sectors: the median move of their members.
  const bySector = new Map<string, Raw[]>();
  for (const r of raws) {
    const list = bySector.get(r.series.sector) ?? [];
    list.push(r);
    bySector.set(r.series.sector, list);
  }
  const sectors: FlowSector[] = [...bySector.entries()].map(([id, list]) => {
    const changePct = median(list.map(r => r.changePct));
    const counts = { bullish: 0, bearish: 0, rangebound: 0 };
    for (const r of list) counts[r.side]++;
    const lean: FlowSector['lean'] = Math.abs(changePct) >= win.floor / 2 ? (changePct > 0 ? 'bullish' : 'bearish') : list.length > 1 && counts.bullish && counts.bearish ? 'mixed' : 'rangebound';
    return { id, label: sectorLabel(data.market, id), changePct, lean, ...counts, symbols: list.map(r => r.series.symbol) };
  }).sort((a, b) => b.changePct - a.changePct);
  const sectorOf = new Map(sectors.map(s => [s.id, s]));

  const bench = raws.find(r => r.series.symbol === data.benchmark) ?? null;
  const calPuts = raws.filter(r => optionsVolumeFresh(r.series, data)).map(r => cpRatio(r.series)).filter((x): x is number => x != null);
  const cpMedian = calPuts.length >= 5 ? median(calPuts) : null;

  const assets: FlowAsset[] = raws.map(r => {
    const { series, slice } = r;
    const last = slice.candles[slice.candles.length - 1];
    const spot = last.c;
    const isBenchmark = series.symbol === data.benchmark;
    const dir: Dir | null = r.side === 'rangebound' ? null : r.side;
    const sector = sectorOf.get(series.sector);
    const sectorUsable = sector && sector.symbols.length >= 3;
    const cp = cpRatio(series);
    const checks: Check[] = [];

    // 1. Participation moved with price
    if (data.market === 'crypto') {
      checks.push({
        id: 'fresh', label: 'New positions opened with the move',
        pass: dir == null || r.oiChangePct == null ? null : r.buildUp.fresh && r.buildUp.dir === dir,
        note: r.oiChangePct == null ? 'no fresh open interest at both window endpoints' : `open interest ${fmtPct(r.oiChangePct)} with price ${fmtPct(r.changePct)}; directional build-up is a heuristic`,
      });
    } else {
      checks.push({
        id: 'fresh', label: 'Heavy volume behind the move',
        pass: dir == null || r.rvol == null ? null : r.rvol >= 1,
        note: r.rvol == null ? 'no volume history to compare with' : `volume at ${r.rvol.toFixed(2)}× its usual pace for this time of day`,
      });
    }
    // 2. The shorter window agrees
    checks.push({
      id: 'confirm', label: `The last ${confirmWin.label === '1h' ? 'hour' : confirmWin.label === '15m' ? '15 minutes' : confirmWin.label === '5m' ? '5 minutes' : confirmWin.label} agrees`,
      pass: dir == null || r.confirmPct == null ? null : Math.abs(r.confirmPct) >= confirmWin.floor && (r.confirmPct > 0) === (dir === 'bullish'),
      note: r.confirmPct == null ? 'not enough bars yet' : `${fmtPct(r.confirmPct)} ${confirmWin.scope}`,
    });
    // 3. Aggressor / options flow
    if (data.market === 'crypto') {
      checks.push({
        id: 'flow', label: dir === 'bullish' ? 'Aggressive buyers lead' : 'Aggressive sellers lead',
        pass: dir == null || r.takerBuyShare == null ? null : dir === 'bullish' ? r.takerBuyShare > 0.5 : r.takerBuyShare < 0.5,
        note: r.takerBuyShare == null ? 'this venue does not report taker volume' : `${(r.takerBuyShare * 100).toFixed(1)}% of volume was market buys`,
      });
    } else {
      const optionsFresh = optionsVolumeFresh(series, data);
      const comparable = win.id === 'day' && optionsFresh;
      checks.push({
        id: 'flow', label: 'Session call/put volume proxy agrees',
        pass: dir == null || !comparable || cp == null || cpMedian == null ? null : dir === 'bullish' ? cp > cpMedian : cp < cpMedian,
        note: win.id !== 'day' ? 'session-total option volume cannot confirm an intraday window'
          : !optionsFresh ? 'option-volume timestamp is missing, outside this session, future-dated or more than 15 minutes old'
          : cp == null ? 'no usable options volume for this name'
          : `call/put volume ${cp.toFixed(2)} against a board median of ${cpMedian?.toFixed(2) ?? '—'}; this does not identify buyer/seller direction`,
      });
    }
    // 4. The benchmark agrees
    checks.push({
      id: 'market', label: `${data.benchmark} moves the same way`,
      pass: dir == null || isBenchmark || !bench ? null : bench.side === dir,
      note: isBenchmark ? `this is the benchmark` : !bench ? `${data.benchmark} is not on the board` : `${data.benchmark} ${fmtPct(bench.changePct)} ${win.scope}`,
    });
    // 5. The sector agrees
    checks.push({
      id: 'sector', label: 'The sector agrees',
      pass: dir == null || !sectorUsable ? null : sector!.lean === dir,
      note: !sectorUsable ? 'too few names in the sector to say' : `${sector!.label} median ${fmtPct(sector!.changePct)}`,
    });

    const counted = checks.filter(c => c.pass != null);
    const held = counted.filter(c => c.pass).length;

    const lookback = series.candles.filter(c => c.t > data.asOf - 2 * 1440 * MIN && c.t < data.asOf && validCandle(c));
    const strikes = series.options?.strikes.filter(validStrike) ?? [];
    const levels = strikes.length ? optionLevels(strikes, spot) : volumeLevels(lookback, spot);
    const zone = r.side === 'rangebound' ? null : readZone(slice.candles, series, r.side, data.market);

    return {
      symbol: series.symbol,
      name: series.name,
      sector: series.sector,
      sectorLabel: sector?.label ?? sectorLabel(data.market, series.sector),
      price: spot,
      base: slice.base,
      changePct: r.changePct,
      side: r.side,
      points: slice.points,
      buildUp: r.buildUp,
      oiChangePct: r.oiChangePct,
      rvol: r.rvol,
      takerBuyShare: r.takerBuyShare,
      funding: series.funding != null && Number.isFinite(series.funding) ? series.funding : null,
      oiValue: finiteNonnegative(series.oiUsd) ? series.oiUsd : null,
      callPutRatio: cp,
      checks,
      checksHeld: held,
      checksCounted: counted.length,
      strength: 0,
      rank: null,
      support: levels.support,
      resistance: levels.resistance,
      zone,
      profile: profileRows(series, spot, lookback),
      candles: slice.candles,
      isBenchmark,
      quality: r.quality,
    };
  });

  // Strength within each side: the move, the participation behind it, the checks.
  for (const side of ['bullish', 'bearish'] as const) {
    const list = assets.filter(a => a.side === side);
    const moves = list.map(a => Math.abs(a.changePct));
    const convs = list.map(conviction);
    for (const a of list) {
      const held = a.checksCounted ? a.checksHeld / a.checksCounted : 0;
      a.strength = MIX_MOVE * rankIn(moves, Math.abs(a.changePct)) + MIX_CONVICTION * rankIn(convs, conviction(a)) + MIX_CHECKS * held;
    }
    list.sort((a, b) => Math.abs(b.changePct) - Math.abs(a.changePct)).forEach((a, i) => { a.rank = i + 1; });
  }

  const sideList = (side: Side) => assets.filter(a => a.side === side).sort((a, b) => Math.abs(b.changePct) - Math.abs(a.changePct));
  const bullish = sideList('bullish');
  const bearish = sideList('bearish');
  const rangebound = sideList('rangebound');
  const pick = (list: FlowAsset[]) => [...list].filter(a => !a.isBenchmark).sort((a, b) => b.strength - a.strength).slice(0, CARDS_PER_SIDE);

  return {
    market: data.market,
    window: win,
    asOf: data.asOf,
    start,
    end: data.market === 'us' && data.session ? Math.max(data.session.close, data.asOf) : data.asOf,
    source: data.source,
    live: data.live,
    note: data.note,
    benchmark: assets.find(a => a.isBenchmark) ?? null,
    assets,
    bullish,
    bearish,
    rangebound,
    sectors,
    featured: { bullish: pick(bullish), bearish: pick(bearish) },
    quality: { excluded, priceLagLimitMs: PRICE_LAG_LIMIT_MS, interpretation: 'heuristic-not-probability' },
  };
}

function cpRatio(series: AssetSeries): number | null {
  const o = series.options;
  if (!o || !finiteNonnegative(o.callVol) || !finitePositive(o.putVol)) return null;
  const ratio = o.callVol / o.putVol;
  return Number.isFinite(ratio) ? ratio : null;
}

/** How much participation moved with the side: fresh in full, closing at half. */
function conviction(a: FlowAsset): number {
  if (a.oiChangePct != null) return a.buildUp.fresh ? Math.max(a.oiChangePct, 0) : Math.abs(a.oiChangePct) / 2;
  if (a.rvol != null) return a.buildUp.fresh ? a.rvol : a.rvol / 2;
  return 0;
}
