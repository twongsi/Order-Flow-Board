import { describe, expect, it, vi } from 'vitest';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BAR_MS, DEFAULTS, readConfig, newState, validateState, boardProblem, detailData, createSignal, fillPending, evaluateTrade, equity, committedNotional, csv } from './paper-engine.mjs';
import { runRound, saveState } from './paper-bot.mjs';

const T = Date.parse('2026-12-02T15:00:00Z');
const zeroCost = { ...DEFAULTS, feeBps: 0, slippageBps: 0 };
const status = { mode: 'live', phase: 'ready' };
const board = (overrides = {}) => ({ market: 'us', source: 'Yahoo Finance 5m', live: true, marketOpen: true, asOf: new Date(T).toISOString(), results: [], ...overrides });
const candle = (t, o = 100, h = 101, l = 99, c = 100) => ({ t, o, h, l, c, v: 1000 });
const data = (bars, price = bars.at(-1).c, asOf = bars.at(-1).t + BAR_MS) => ({ bars, price, asOf });
const detail = (overrides = {}) => ({ symbol: 'AAPL', side: 'bullish', isBenchmark: false, price: 100, support: { price: 95 }, resistance: { price: 105 },
  buildUp: { fresh: true, label: 'Bought on heavy volume' }, conviction: { held: 4, counted: 5 }, asOf: new Date(T).toISOString(),
  candles: [[T - BAR_MS, 100, 101, 99, 100, 1000]], quality: { priceAsOf: T, windowComplete: true }, ...overrides });
function order(config = zeroCost, overrides = {}) {
  return createSignal(detail(overrides), newState(config), 'us', T - 1, config).order;
}
function trade(config = zeroCost, overrides = {}) {
  return fillPending(order(config, overrides), data([candle(T)]), T + BAR_MS).trade;
}

describe('paper input and data gates', () => {
  it('uses explicit cost assumptions and rejects invalid numerical configuration', () => {
    expect(readConfig()).toEqual(DEFAULTS);
    for (const env of [{ FEE_BPS: '-1' }, { SLIPPAGE_BPS: 'NaN' }, { MAX_OPEN: '2.5' }, { MAX_GROSS_FRACTION: '2' }, { EVERY_MINUTES: '0' }]) expect(() => readConfig(env)).toThrow();
    expect(readConfig({ FEE_BPS: '0', SLIPPAGE_BPS: '10' }).slippageBps).toBe(10);
  });
  it('rejects demo/file/error feeds, stale or future snapshots and closed new entries', () => {
    expect(boardProblem(board(), status, 'us', T)).toBeNull();
    for (const s of [{ ...status, mode: 'demo' }, { ...status, mode: 'file' }, { ...status, phase: 'error' }]) expect(boardProblem(board(), s, 'us', T)).toBeTruthy();
    for (const b of [board({ source: 'simulated demo' }), board({ live: false }), board({ marketOpen: false }), board({ asOf: new Date(T - 16 * 60_000).toISOString() }), board({ asOf: new Date(T + 60_000).toISOString() })]) expect(boardProblem(b, status, 'us', T)).toBeTruthy();
    expect(boardProblem(board({ live: false, marketOpen: false }), status, 'us', T, DEFAULTS, false)).toBeNull();
  });
  it('validates per-symbol OHLC and absolute freshness independently of board time', () => {
    expect(detailData(detail(), T, T).problem).toBeNull();
    for (const d of [detail({ price: NaN }), detail({ candles: [[T - BAR_MS, 100, 90, 99, 100, 1000]] }), detail({ candles: [[T + BAR_MS, 100, 101, 99, 100, 1000]] }), detail({ candles: [[T - 30 * 60_000, 100, 101, 99, 100, 1000]] }), detail({ price: 110 }), detail({ quality: { priceAsOf: T, windowComplete: false } })]) expect(detailData(d, T, T).problem).toBeTruthy();
  });
  it('does not silently convert legacy or corrupt state into a fresh experiment', () => {
    expect(validateState(newState()).version).toBe(2);
    expect(() => validateState({ open: [], closed: [] })).toThrow();
    expect(() => validateState({ ...newState(), closed: [{ netPnl: NaN }] })).toThrow();
  });
  it('rejects missing identities and impossible confirmation counts', () => {
    for (const d of [detail({ symbol: '' }), detail({ conviction: { held: 6, counted: 5 } }), detail({ conviction: { held: 4, counted: 3 } })]) expect(createSignal(d, newState(), 'us', T).problem).toBeTruthy();
  });
});

describe('position sizing and causally ordered entries', () => {
  it('enters strictly after the signal and waits until that complete bar exists', () => {
    const signal = createSignal(detail(), newState(), 'us', T, zeroCost).order;
    expect(signal.entryBarTime).toBe(T + BAR_MS);
    expect(fillPending(signal, data([candle(T)]), T + BAR_MS)).toEqual({ wait: true });
    expect(fillPending(signal, data([candle(T + BAR_MS, 101, 102, 100, 101)]), T + 2 * BAR_MS).trade.entry).toBe(101);
  });
  it('cancels missing entry bars and invalidating price gaps', () => {
    expect(fillPending(order(), data([candle(T + BAR_MS)]), T + 2 * BAR_MS).cancel).toMatch(/missing/);
    expect(fillPending(order(), data([candle(T, 94, 95, 93, 94)]), T + BAR_MS).cancel).toMatch(/invalidated/);
  });
  it('includes fees and adverse stop slippage in the risk sizing budget', () => {
    const config = { ...DEFAULTS, positionFraction: 1 };
    const t = trade(config);
    const result = evaluateTrade(t, data([candle(T, 100, 101, 94, 96)])).closed;
    expect(t.entry).toBeGreaterThan(100);
    expect(result.exit).toBeLessThan(95);
    expect(result.netPnl).toBeCloseTo(-100, 7);
    expect(result.fees).toBeGreaterThan(0);
  });
  it('caps very tight stops by position notional instead of infinite leverage', () => {
    const t = trade(DEFAULTS, { support: { price: 99.99 } });
    expect(t.entry * t.qty).toBeCloseTo(DEFAULTS.initialEquity * DEFAULTS.positionFraction, 7);
  });
  it('reserves pending notional and enforces duplicate/count/gross/equity caps', () => {
    const state = newState();
    for (let i = 0; i < 5; i++) state.pending.push(createSignal(detail({ symbol: `S${i}` }), state, 'us', T, DEFAULTS).order);
    expect(committedNotional(state)).toBe(10_000);
    expect(createSignal(detail({ symbol: 'S6' }), state, 'us', T).problem).toBeTruthy();
    expect(createSignal(detail({ symbol: 'S1' }), state, 'us', T).problem).toBeTruthy();
    const small = { ...newState(), closed: [{ netPnl: -9_000 }] };
    expect(createSignal(detail(), small, 'us', T).order.riskBudget).toBe(10);
  });
});

describe('conservative exit resolution', () => {
  it.each(['bullish', 'bearish'])('uses the stop first when both barriers appear in one %s bar', side => {
    const t = trade(zeroCost, { side });
    const result = evaluateTrade(t, data([candle(T, 100, 112, 88, 100)])).closed;
    expect(result.reason).toBe('ambiguous-bar-stop-first');
    expect(result.uncertain).toBe(true);
    expect(result.netPnl).toBeLessThan(0);
  });
  it.each([['bullish', 90], ['bearish', 110]])('executes a %s gap stop at the adverse open', (side, open) => {
    const t = trade(zeroCost, { side });
    const result = evaluateTrade(t, data([candle(T, open, open + 1, open - 1, open)])).closed;
    expect(result.reason).toBe('gap-stop');
    expect(result.exit).toBe(open);
  });
  it('does not award a favorable gap beyond the target', () => {
    const t = trade();
    const result = evaluateTrade(t, data([candle(T, 115, 117, 114, 116)])).closed;
    expect(result.exit).toBe(t.target);
  });
  it('treats missing completed bars as an explicitly uncertain assumed stop', () => {
    const t = trade();
    const result = evaluateTrade(t, data([candle(T + BAR_MS, 115, 117, 114, 116)])).closed;
    expect(result.reason).toBe('missing-bar-assumed-stop');
    expect(result.netPnl).toBeLessThan(0);
    expect(result.uncertain).toBe(true);
  });
  it('does not award a target from a partial bar alone', () => {
    const t = trade();
    expect(evaluateTrade(t, data([candle(T, 100, 115, 99, 114)], 114, T + 60_000)).open).toBeDefined();
  });
  it('can close an observed breached stop before the complete bar arrives', () => {
    const t = trade();
    const result = evaluateTrade(t, data([candle(T, 100, 101, 90, 90)], 90, T + 60_000)).closed;
    expect(result.reason).toBe('observed-stop');
    expect(result.exit).toBe(90);
  });
  it('subtracts both entry and exit fees from net P&L', () => {
    const t = trade({ ...DEFAULTS, slippageBps: 0 });
    const result = evaluateTrade(t, data([candle(T, 100, 101, 99, 100)]), true).closed;
    expect(result.grossPnl).toBe(0);
    expect(result.netPnl).toBe(-result.fees);
    // $100 risk / ($5 price risk + $0.0975 round-trip stop fees) shares.
    expect(result.fees).toBeCloseTo(1.96174595389897, 8);
    expect(equity({ ...newState(), closed: [result] })).toBeCloseTo(9_998.038254046101, 8);
  });
});

describe('state persistence and safe forward round', () => {
  it('persists session-end closures before returning from a closed market', async () => {
    const state = newState(), t = trade();
    state.open = [t];
    const now = T + BAR_MS, persist = vi.fn();
    const get = vi.fn(async path => path === '/api/health' ? { markets: { us: status } } : path.includes('?') ? board({ live: false, marketOpen: false, asOf: new Date(now).toISOString() }) : detail({ asOf: new Date(now).toISOString(), candles: [[T, 100, 101, 99, 100, 1000]], quality: { priceAsOf: now, windowComplete: true } }));
    await runRound({ state, market: 'us', config: DEFAULTS, now, get, persist });
    expect(state.open).toHaveLength(0);
    expect(state.closed).toHaveLength(1);
    expect(state.closed[0].reason).toBe('session-end');
    expect(persist).toHaveBeenCalledExactlyOnceWith(state);
  });
  it('persists errors and creates no pending signals from a demo feed', async () => {
    const state = newState(), persist = vi.fn();
    const get = vi.fn(async path => path === '/api/health' ? { markets: { us: { mode: 'demo', phase: 'ready' } } } : board({ results: [detail()] }));
    await runRound({ state, market: 'us', config: DEFAULTS, now: T, get, persist });
    expect(state.pending).toHaveLength(0);
    expect(state.lastIssues.join(' ')).toMatch(/live-source/);
    expect(persist).toHaveBeenCalledOnce();
  });
  it('queues an eligible signal without pretending an immediate fill', async () => {
    const state = newState();
    const get = async path => path === '/api/health' ? { markets: { us: status } } : path.includes('?') ? board({ results: [{ symbol: 'AAPL' }] }) : detail();
    await runRound({ state, market: 'us', config: DEFAULTS, now: T, get });
    expect(state.pending).toHaveLength(1);
    expect(state.open).toHaveLength(0);
    expect(state.pending[0].entryBarTime).toBeGreaterThan(T);
  });
  it('atomically saves canonical state and rebuilds the ledger without duplicate rows', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'order-flow-paper-'));
    try {
      const state = newState();
      state.closed.push(evaluateTrade(trade(), data([candle(T)]), true).closed);
      const file = join(dir, 'state.json'), log = join(dir, 'trades.csv');
      await saveState(state, file, log);
      await saveState(state, file, log);
      expect(JSON.parse(await readFile(file, 'utf8')).closed).toHaveLength(1);
      expect(await readFile(log, 'utf8')).toBe(csv(state));
      expect((await readFile(log, 'utf8')).trim().split('\n')).toHaveLength(2);
    } finally { await rm(dir, { recursive: true, force: true }); }
  });
});
