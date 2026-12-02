import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { binanceFeed, bybitFeed, gateFeed, loadCrypto } from './crypto';
import { buildFlow } from '../model/flow';
import { requestBudget } from '../../server/request-budget';

const NOW = Date.parse('2026-11-08T10:00:00Z');
const BAR = 300_000;
const ALTS = ['SOL', 'XRP', 'DOGE', 'ADA', 'AVAX', 'LINK', 'SUI', 'TON', 'DOT', 'NEAR', 'APT', 'LTC'];

/** Responses shaped like the venues' documented public endpoints. */
function binanceRoutes(blocked = false) {
  return (url: string) => {
    const u = new URL(url);
    if (u.host === 'fapi.binance.com' && blocked) return new Response('{"code":0,"msg":"Service unavailable from a restricted location"}', { status: 451 });
    if (u.pathname === '/fapi/v1/ticker/24hr') {
      return Response.json([
        { symbol: 'BTCUSDT', quoteVolume: '9000000000', lastPrice: '104000' },
        { symbol: 'ETHUSDT', quoteVolume: '7000000000', lastPrice: '3600' },
        { symbol: '1000PEPEUSDT', quoteVolume: '900000000', lastPrice: '0.0078' },
        { symbol: 'USDCUSDT', quoteVolume: '99999999999', lastPrice: '1' },
        ...ALTS.map((a, i) => ({ symbol: `${a}USDT`, quoteVolume: String(1e8 - i), lastPrice: '1' })),
        { symbol: 'XAUUSDT', quoteVolume: '99999999999', lastPrice: '4000' }, // tokenised gold: not a coin
      ]);
    }
    if (u.pathname === '/fapi/v1/premiumIndex') return Response.json([{ symbol: 'BTCUSDT', lastFundingRate: '0.00010000' }]);
    if (u.pathname === '/fapi/v1/klines') {
      const sym = u.searchParams.get('symbol')!;
      const n = Number(u.searchParams.get('limit'));
      const p0 = sym === 'BTCUSDT' ? 100000 : sym === '1000PEPEUSDT' ? 0.0075 : 1;
      const up = sym === 'XRPUSDT' ? -1 : 1;
      return Response.json(Array.from({ length: n }, (_, i) => {
        const t = NOW - (n - i) * BAR;
        const c = p0 * (1 + up * 0.0001 * i);
        return [t, String(c), String(c * 1.001), String(c * 0.999), String(c), '100', t + BAR - 1, String(100 * c), 10, '60', String(60 * c), '0'];
      }));
    }
    if (u.pathname === '/futures/data/openInterestHist') {
      const n = Number(u.searchParams.get('limit'));
      return Response.json(Array.from({ length: n }, (_, i) => ({ symbol: u.searchParams.get('symbol'), sumOpenInterest: String(1000 + i), sumOpenInterestValue: String((1000 + i) * 100), timestamp: NOW - (n - i) * BAR })));
    }
    if (u.host === 'www.deribit.com') {
      return Response.json({ result: [
        { instrument_name: 'BTC-27NOV26-110000-C', open_interest: 900, volume: 10 },
        { instrument_name: 'BTC-27NOV26-95000-P', open_interest: 700, volume: 8 },
      ] });
    }
    if (u.host === 'api.bybit.com') {
      if (u.pathname === '/v5/market/tickers') {
        return Response.json({ retCode: 0, retMsg: 'OK', result: { list: [
          { symbol: 'BTCUSDT', turnover24h: '9e9', fundingRate: '0.0001', openInterestValue: '7e9' },
          { symbol: 'ETHUSDT', turnover24h: '7e9', fundingRate: '0.0001', openInterestValue: '4e9' },
          ...ALTS.map((a, i) => ({ symbol: `${a}USDT`, turnover24h: String(1e8 - i), fundingRate: '0', openInterestValue: '1e6' })),
        ] } });
      }
      if (u.pathname === '/v5/market/kline') {
        const n = Number(u.searchParams.get('limit'));
        return Response.json({ retCode: 0, retMsg: 'OK', result: { list: Array.from({ length: n }, (_, i) => {
          const t = NOW - (i + 1) * BAR; // newest first
          const c = 1 + 0.0001 * (n - i);
          return [String(t), String(c), String(c), String(c), String(c), '100', String(100 * c)];
        }) } });
      }
      if (u.pathname === '/v5/market/open-interest') {
        const n = Number(u.searchParams.get('limit'));
        const cursor = u.searchParams.get('cursor');
        const offset = cursor ? 200 : 0;
        return Response.json({ retCode: 0, retMsg: 'OK', result: { nextPageCursor: cursor ? '' : 'page2', list: Array.from({ length: n }, (_, i) => ({ openInterest: String(5000 - offset - i), timestamp: String(NOW - (offset + i + 1) * BAR) })) } });
      }
    }
    if (u.host === 'api.gateio.ws') {
      if (u.pathname.endsWith('/tickers')) {
        return Response.json([
          { contract: 'BTC_USDT', last: '104000', volume_24h_quote: '9000000000', funding_rate: '0.0001' },
          { contract: 'ETH_USDT', last: '3600', volume_24h_quote: '7000000000', funding_rate: '0.0001' },
          { contract: 'NVDA_USDT', last: '180', volume_24h_quote: '8000000000', funding_rate: '0' }, // tokenised stock: not a coin
          ...ALTS.map((a, i) => ({ contract: `${a}_USDT`, last: '1', volume_24h_quote: String(1e8 - i), funding_rate: '0' })),
        ]);
      }
      if (u.pathname.endsWith('/candlesticks')) {
        const n = Number(u.searchParams.get('limit'));
        return Response.json(Array.from({ length: n }, (_, i) => {
          const t = (NOW - (n - i) * BAR) / 1000;
          const c = 1 + 0.0001 * i;
          return { t, o: String(c), h: String(c), l: String(c), c: String(c), v: 1000, sum: String(100 * c) };
        }));
      }
      if (u.pathname.endsWith('/contract_stats')) {
        const from = Number(u.searchParams.get('from'));
        const limit = Number(u.searchParams.get('limit'));
        const rows = [];
        for (let t = Math.ceil(from / 300) * 300, k = 0; t * 1000 <= NOW && k < limit; t += 300, k++) {
          rows.push({ time: t, open_interest: 5000 + k, open_interest_usd: (5000 + k) * 10, long_taker_size: 60, short_taker_size: 40 });
        }
        return Response.json(rows);
      }
    }
    return new Response('not found', { status: 404 });
  };
}

function mockFetch(route: (url: string) => Response) {
  vi.stubGlobal('fetch', vi.fn(async (input: string | URL) => route(String(input))));
}

// Every mocked response below belongs to NOW, including option expiries.
beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(NOW); });
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

describe('live crypto feed (mocked venues)', () => {
  it('reads Binance perps into a full board', async () => {
    mockFetch(binanceRoutes());
    const { data, feed } = await loadCrypto(10);
    expect(feed).toBe(binanceFeed);
    expect(data.source).toBe('Binance perps');
    expect(data.assets.map(a => a.symbol).slice(0, 3)).toEqual(['BTC', 'ETH', 'PEPE']);
    expect(data.assets.some(a => a.symbol === 'USDC')).toBe(false);
    const pepe = data.assets.find(a => a.symbol === 'PEPE')!;
    expect(pepe.candles.at(-1)!.c).toBeLessThan(0.00001); // 1000x contract unwrapped
    const btc = data.assets.find(a => a.symbol === 'BTC')!;
    expect(btc.options?.strikes.length).toBe(2);
    expect(btc.funding).toBeCloseTo(0.0001);
    expect(btc.candles.at(-1)!.tb).toBe(60);

    const flow = buildFlow({ ...data, asOf: NOW }, '24h');
    expect(flow.assets.length).toBe(10);
    expect(data.assets.some(a => a.symbol === 'XAU')).toBe(false);
    const xrp = flow.assets.find(a => a.symbol === 'XRP')!;
    expect(xrp.side).toBe('bearish');
    expect(xrp.buildUp.code).toBe('SHORT_BUILD');
    expect(flow.assets.find(a => a.symbol === 'BTC')!.resistance?.price).toBe(110000);
  });

  it('pulls only the latest bars on refresh', async () => {
    mockFetch(binanceRoutes());
    const { data, feed } = await loadCrypto(4);
    const before = data.assets[0].candles.length;
    const next = await feed.refresh(data);
    expect(next.assets[0].candles.length).toBe(before);
    const calls = (fetch as unknown as { mock: { calls: string[][] } }).mock.calls.map(c => String(c[0]));
    expect(calls.filter(u => u.includes('klines') && u.includes('limit=3')).length).toBe(4);
  });

  it('falls back to Bybit when Binance is blocked in the region', async () => {
    mockFetch(binanceRoutes(true));
    const { data } = await loadCrypto(8);
    expect(data.source).toBe('Bybit perps');
    expect(data.assets.length).toBe(8);
    const btc = data.assets.find(a => a.symbol === 'BTC')!;
    expect(btc.candles[0].t).toBeLessThan(btc.candles.at(-1)!.t); // reordered oldest first
    expect(btc.oi!.length).toBeGreaterThan(200); // two pages of OI history
    const flow = buildFlow({ ...data, asOf: NOW }, '4h');
    expect(flow.bullish.length + flow.bearish.length + flow.rangebound.length).toBe(8);
  });

  it('falls back to Gate.io where Binance and Bybit refuse (e.g. the US)', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(NOW);
    const route = binanceRoutes(true);
    mockFetch(url => (new URL(url).host === 'api.bybit.com' ? new Response('{}', { status: 403 }) : route(url)));
    const { data, feed } = await loadCrypto(8);
    expect(data.source).toBe('Gate.io perps');
    expect(data.assets.map(a => a.symbol).slice(0, 2)).toEqual(['BTC', 'ETH']);
    expect(data.assets.some(a => a.symbol === 'NVDA')).toBe(false);
    const btc = data.assets.find(a => a.symbol === 'BTC')!;
    expect(btc.oi!.length).toBeGreaterThan(250); // paged OI history
    expect(btc.candles.at(-1)!.tb).toBeCloseTo(btc.candles.at(-1)!.v * 0.6);
    expect(btc.venueSymbol).toBe('BTC_USDT');
    const flow = buildFlow({ ...data, asOf: NOW }, '24h');
    const sol = flow.assets.find(a => a.symbol === 'SOL')!;
    expect(sol.takerBuyShare).toBeCloseTo(0.6);
    expect(sol.buildUp.code).toBe('LONG_BUILD');
    const next = await feed.refresh(data);
    expect(next.assets.length).toBe(8);
    vi.useRealTimers();
  });

  it('reports why when no venue answers', async () => {
    mockFetch(() => new Response('nope', { status: 503 }));
    await expect(loadCrypto(10)).rejects.toThrow(/503/);
  });

  it.each([
    ['binance', binanceFeed], ['bybit', bybitFeed], ['gate', gateFeed],
  ] as const)('%s does not advance asOf when every quote request fails', async (_name, feed) => {
    mockFetch(binanceRoutes());
    const data = await feed.load(4);
    vi.setSystemTime(NOW + 60_000);
    mockFetch(() => new Response('upstream unavailable', { status: 503 }));
    await expect(feed.refresh(data)).rejects.toThrow(/no assets returned usable fresh candles/);
    expect(data.asOf).toBe(NOW);
  });

  it.each([
    ['binance', binanceFeed], ['bybit', bybitFeed], ['gate', gateFeed],
  ] as const)('%s rejects stale replies despite successful HTTP responses', async (_name, feed) => {
    mockFetch(binanceRoutes());
    const data = await feed.load(4);
    vi.setSystemTime(NOW + 30 * 60_000);
    // Responses still contain the old NOW candles, not the advanced clock.
    await expect(feed.refresh(data)).rejects.toThrow(/no assets returned usable fresh candles/);
    expect(data.asOf).toBe(NOW);
  });

  it('retains the timestamped series for a failed symbol and reports partial refresh', async () => {
    const route = binanceRoutes();
    mockFetch(route);
    const data = await binanceFeed.load(4);
    vi.setSystemTime(NOW + 60_000);
    mockFetch(url => {
      const u = new URL(url);
      return u.pathname.endsWith('/klines') && u.searchParams.get('symbol') === 'BTCUSDT'
        ? new Response('failed', { status: 503 }) : route(url);
    });
    const next = await binanceFeed.refresh(data);
    expect(next.assets[0]).toBe(data.assets[0]);
    expect(next.assets[0].candles.at(-1)!.t).toBe(NOW - BAR);
    expect(next.asOf).toBe(NOW + 60_000);
    expect(next.note).toMatch(/3\/4 assets refreshed/);
  });

  it('rejects an empty source universe rather than reporting a live empty board', async () => {
    mockFetch(url => new URL(url).pathname === '/fapi/v1/ticker/24hr' ? Response.json([]) : binanceRoutes()(url));
    await expect(binanceFeed.load(4)).rejects.toThrow(/too few perps/);
  });

  it('rejects corrupt refreshed candles instead of replacing valid cached prices', async () => {
    const route = binanceRoutes();
    mockFetch(route);
    const data = await binanceFeed.load(4);
    mockFetch(url => {
      const u = new URL(url);
      if (u.pathname.endsWith('/klines')) return Response.json([[NOW - BAR, '1', '1', '1', 'Infinity', '100', NOW, '100', 10, '60', '60', '0']]);
      return route(url);
    });
    await expect(binanceFeed.refresh(data)).rejects.toThrow(/no assets returned usable fresh candles/);
    expect(data.assets.every(a => a.candles.every(c => Number.isFinite(c.c)))).toBe(true);
  });
});

describe('per-invocation request injection', () => {
  it.each([45, 50])('keeps Gate fallback usable within the hosted %i-request budget, omitting optional walls if exhausted', async limit => {
    const route = binanceRoutes();
    const sent: string[] = [];
    const globalFetch = vi.fn(() => { throw new Error('global fetch must not be used'); });
    vi.stubGlobal('fetch', globalFetch);
    const transport: typeof fetch = async input => {
      const url = String(input);
      sent.push(url);
      const host = new URL(url).host;
      if (host === 'fapi.binance.com') return new Response('unavailable', { status: 451 });
      if (host === 'api.bybit.com') return new Response('unavailable', { status: 403 });
      return route(url);
    };
    const budget = requestBudget(limit, 30_000, transport);
    const { data } = await loadCrypto(10, 'auto', { fetcher: budget.fetch });
    expect(data.source).toBe('Gate.io perps');
    expect(data.assets).toHaveLength(10);
    expect(sent.length).toBeLessThanOrEqual(limit);
    expect(budget.requests).toBe(sent.length);
    expect(sent.filter(url => url.includes('/contract_stats'))).toHaveLength(30);
    expect(data.assets.every(a => (a.oi?.length ?? 0) > 250)).toBe(true);
    expect(sent.filter(url => new URL(url).host === 'www.deribit.com')).toHaveLength(limit === 45 ? 1 : 2);
    expect(sent).toHaveLength(limit === 45 ? 45 : 46);
    if (limit === 45) expect(data.assets.find(a => a.symbol === 'ETH')?.options).toBeUndefined();
    expect(globalFetch).not.toHaveBeenCalled();
    expect(globalThis.fetch).toBe(globalFetch);
  });

  it('cannot bypass an exhausted budget through another venue or optional helper', async () => {
    const route = binanceRoutes(true);
    let sent = 0;
    const globalFetch = vi.fn(() => { throw new Error('unbudgeted request'); });
    vi.stubGlobal('fetch', globalFetch);
    const fetcher: typeof fetch = async input => {
      if (sent >= 7) throw new Error('request budget exhausted');
      sent++;
      return route(String(input));
    };
    await expect(loadCrypto(10, 'auto', { fetcher })).rejects.toThrow();
    expect(sent).toBe(7);
    expect(globalFetch).not.toHaveBeenCalled();
  });

  it('isolates concurrent loaders and keeps a returned refresh on its own fetcher', async () => {
    const route = binanceRoutes();
    const first: string[] = [];
    const second: string[] = [];
    const globalFetch = vi.fn(() => { throw new Error('unexpected global fetch'); });
    vi.stubGlobal('fetch', globalFetch);
    const fetchA: typeof fetch = async input => { first.push(String(input)); return new Response('blocked', { status: 451 }); };
    const fetchB: typeof fetch = async input => { second.push(String(input)); return route(String(input)); };
    const [a, b] = await Promise.allSettled([
      loadCrypto(4, 'binance', { fetcher: fetchA }),
      loadCrypto(4, 'bybit', { fetcher: fetchB }),
    ]);
    expect(a.status).toBe('rejected');
    expect(b.status).toBe('fulfilled');
    expect(first.every(url => new URL(url).host === 'fapi.binance.com')).toBe(true);
    expect(second.every(url => ['api.bybit.com', 'www.deribit.com'].includes(new URL(url).host))).toBe(true);
    if (b.status !== 'fulfilled') throw new Error('second loader should succeed');
    const previousCalls = second.length;
    await b.value.feed.refresh(b.value.data);
    expect(second.length).toBeGreaterThan(previousCalls);
    expect(globalFetch).not.toHaveBeenCalled();
    expect(globalThis.fetch).toBe(globalFetch);
  });

  it('sends rate-limit retries through the same injected fetcher', async () => {
    const route = binanceRoutes();
    let tickerAttempts = 0;
    const globalFetch = vi.fn(() => { throw new Error('unbudgeted retry'); });
    vi.stubGlobal('fetch', globalFetch);
    const fetcher: typeof fetch = async input => {
      const url = String(input);
      if (new URL(url).pathname === '/fapi/v1/ticker/24hr' && ++tickerAttempts === 1) return new Response('slow down', { status: 429 });
      return route(url);
    };
    const { data } = await loadCrypto(4, 'binance', { fetcher });
    expect(data.assets).toHaveLength(4);
    expect(tickerAttempts).toBe(2);
    expect(globalFetch).not.toHaveBeenCalled();
  });
});
