import type { MarketData, MarketId } from '../src/data/types';
import { loadCrypto } from '../src/data/crypto';
import { buildFlow, type WindowId } from '../src/model/flow';
import { selectUniverse, type UniverseId } from '../src/model/universe';
import { parseYahooChart } from './us/yahoo';
import { assembleUs, type SymbolState } from './us/assemble';
import { nyDate } from '../src/data/time';
import type { MarketSnapshot } from './store';
import members from '../src/data/sp500.json';
import { requestBudget } from './request-budget';

/** Cross-sector watchlist, not a full-index or a top-volume claim. */
export const HOSTED_US_SYMBOLS = ['SPY', 'QQQ', 'IWM', 'DIA', 'AAPL', 'MSFT', 'NVDA', 'AMZN', 'GOOGL', 'META', 'TSLA', 'AVGO', 'AMD', 'ORCL', 'JPM', 'BAC', 'BRK.B', 'XOM', 'CVX', 'UNH', 'JNJ', 'LLY', 'PG', 'KO', 'WMT', 'COST', 'CAT', 'GE', 'NEE', 'PLD'] as const;

export async function loadHostedUs(now = Date.now(), fetcher: typeof fetch = fetch): Promise<MarketData> {
  const lookup = new Map(members.members.map(([symbol, name, sector]) => [symbol, { name, sector }]));
  const states: SymbolState[] = [];
  const errors: string[] = [];
  for (let i = 0; i < HOSTED_US_SYMBOLS.length; i += 6) {
    await Promise.all(HOSTED_US_SYMBOLS.slice(i, i + 6).map(async symbol => {
      try {
        const response = await fetcher(`https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol.replace('.', '-'))}?interval=5m&range=5d&includePrePost=false`, { signal: AbortSignal.timeout(9_000), headers: { accept: 'application/json' } });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const parsed = parseYahooChart(await response.json());
        if (!parsed.candles.length) throw new Error('empty price history');
        const info = lookup.get(symbol);
        const latest = parsed.candles.at(-1)!;
        states.push({ symbol, name: info?.name ?? symbol, sector: info?.sector ?? 'index', group: info ? 'sp500' : 'etf', bars: parsed.candles,
          regular: parsed.regular, lastPrice: parsed.marketPrice && parsed.marketTime ? { price: parsed.marketPrice, t: parsed.marketTime } : null,
          // chartPreviousClose is before the entire requested range, not necessarily yesterday.
          officialPrev: parsed.chartPreviousClose && nyDate(parsed.candles[0].t).date === nyDate(latest.t).date ? { date: nyDate(latest.t).date, close: parsed.chartPreviousClose } : undefined,
        });
      } catch (e) { errors.push(`${symbol}: ${e instanceof Error ? e.message : 'source error'}`); }
    }));
  }
  const data = assembleUs(states, { now, benchmark: 'SPY', source: 'Yahoo Finance · hosted research watchlist',
    note: `Hosted watchlist: ${states.length}/${HOSTED_US_SYMBOLS.length} requested names. Not the full S&P 500 or market-wide breadth. Five-minute public bars; options are unavailable on this hosted route.${errors.length ? ` ${errors.length} providers/symbols unavailable.` : ''}` });
  if (!data) throw new Error(`US source unavailable (${errors.slice(0, 2).join('; ') || 'insufficient prior sessions'}).`);
  data.coverage = { universe: 'WATCHLIST', requested: HOSTED_US_SYMBOLS.length, loaded: data.assets.length, complete: data.assets.length === HOSTED_US_SYMBOLS.length };
  return data;
}

const snapshots = new Map<MarketId, MarketSnapshot>();
const fetched = new Map<MarketId, number>();
const pending = new Map<MarketId, Promise<void>>();

export function hostedSnapshot(data: MarketData, now = Date.now()): MarketSnapshot {
  const expectedCurrent = data.market === 'crypto' || data.marketOpen === true;
  const stale = !Number.isFinite(data.asOf) || data.asOf > now + 60_000 || (expectedCurrent && now - data.asOf > 10 * 60_000);
  return {
    data: stale ? { ...data, live: false } : data,
    version: `${data.market}-${data.asOf}-${now}`,
    status: { mode: 'live', phase: stale ? 'error' : 'ready',
      message: stale ? 'The provider returned stale or future observations. The original observation time is retained.' : null,
      source: data.source, lastRefresh: now, loaded: data.assets.length,
      total: data.coverage?.requested ?? data.assets.length, marketOpen: data.marketOpen, sessionDate: data.sessionDate },
  };
}

export async function ensureHostedMarket(market: MarketId): Promise<void> {
  const now = Date.now(), ttl = market === 'us' ? 180_000 : 60_000;
  if (now - (fetched.get(market) ?? 0) < ttl) return;
  if (pending.has(market)) return pending.get(market);
  const job = (async () => {
    try {
      const budget = requestBudget(45, 30_000);
      const data = market === 'us' ? await loadHostedUs(Date.now(), budget.fetch) : (await loadCrypto(10, 'auto', { fetcher: budget.fetch })).data;
      if (market === 'crypto') {
        data.coverage = { universe: 'WATCHLIST', requested: 10, loaded: data.assets.length, complete: data.assets.length === 10 };
        data.note = 'Hosted trial: up to 10 active perpetuals from one available venue. The full local server supports a larger universe.';
      }
      const lastRefresh = Date.now();
      snapshots.set(market, hostedSnapshot(data, lastRefresh));
      fetched.set(market, lastRefresh);
    } catch (e) {
      const old = snapshots.get(market);
      snapshots.set(market, { data: old?.data ? { ...old.data, live: false } : null, version: `${market}-error-${Date.now()}`, status: { mode: 'live', phase: 'error', message: e instanceof Error ? e.message : 'Market source unavailable', lastRefresh: old?.status.lastRefresh ?? null } });
      // Short retry pause is not a successful refresh timestamp.
      fetched.set(market, Date.now() - ttl + 30_000);
    }
  })().finally(() => pending.delete(market));
  pending.set(market, job);
  return job;
}

export const hostedStore = {
  snapshot(market: MarketId): MarketSnapshot {
    return snapshots.get(market) ?? { data: null, version: 'unloaded', status: { mode: 'live', phase: 'starting', message: 'Load the market to request current observations.' } };
  },
  flow(market: MarketId, windowId: WindowId, universe: UniverseId) {
    const snapshot = this.snapshot(market);
    if (!snapshot.data) return null;
    return { snapshot, flow: buildFlow(snapshot.data, windowId, { symbols: selectUniverse(snapshot.data, universe) }) };
  },
};
