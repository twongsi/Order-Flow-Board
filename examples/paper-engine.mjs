/** Deterministic PAPER execution. No broker APIs or real orders. */
export const BAR_MS = 5 * 60_000;
const finite = v => typeof v === 'number' && Number.isFinite(v);
const positive = v => finite(v) && v > 0;
const timestamp = v => typeof v === 'number' ? v : Date.parse(v);
export const DEFAULTS = Object.freeze({
  everyMinutes: 5, minChecks: 4, maxOpen: 5, initialEquity: 10_000,
  riskUsd: 100, riskFraction: 0.01, positionFraction: 0.2, grossFraction: 1,
  feeBps: 5, slippageBps: 5, maxAgeMs: 15 * 60_000, rewardToRisk: 2,
});
export function readConfig(env = {}) {
  const number = (key, fallback, min, max, integer = false) => {
    const n = env[key] == null ? fallback : Number(env[key]);
    if (!Number.isFinite(n) || n < min || n > max || (integer && !Number.isInteger(n)))
      throw new Error(`${key} must be ${integer ? 'an integer' : 'a number'} between ${min} and ${max}`);
    return n;
  };
  return {
    everyMinutes: number('EVERY_MINUTES', DEFAULTS.everyMinutes, 0.1, 60),
    minChecks: number('MIN_CHECKS', DEFAULTS.minChecks, 0, 5, true),
    maxOpen: number('MAX_OPEN', DEFAULTS.maxOpen, 1, 100, true),
    initialEquity: number('INITIAL_EQUITY_USD', DEFAULTS.initialEquity, 1, 1e10),
    riskUsd: number('RISK_USD', DEFAULTS.riskUsd, 0.01, 1e8),
    riskFraction: number('RISK_FRACTION', DEFAULTS.riskFraction, 0.00001, 0.1),
    positionFraction: number('MAX_POSITION_FRACTION', DEFAULTS.positionFraction, 0.001, 1),
    grossFraction: number('MAX_GROSS_FRACTION', DEFAULTS.grossFraction, 0.001, 1),
    feeBps: number('FEE_BPS', DEFAULTS.feeBps, 0, 1000),
    slippageBps: number('SLIPPAGE_BPS', DEFAULTS.slippageBps, 0, 1000),
    maxAgeMs: number('MAX_DATA_AGE_MINUTES', DEFAULTS.maxAgeMs / 60_000, 1, 30) * 60_000,
    rewardToRisk: number('REWARD_TO_RISK', DEFAULTS.rewardToRisk, 0.1, 20),
  };
}
export function newState(config = DEFAULTS) {
  return { version: 2, initialEquity: config.initialEquity, pending: [], open: [], closed: [], lastRoundAt: null, lastIssues: [] };
}
export function validateState(state) {
  if (state?.version !== 2 || !positive(state.initialEquity) || !Array.isArray(state.pending) || !Array.isArray(state.open) || !Array.isArray(state.closed))
    throw new Error('This simulator needs version-2 state. Preserve any older paper state under a different filename before starting a new experiment.');
  if (state.open.some(t => !positive(t.entry) || !positive(t.qty) || !positive(t.stop) || !positive(t.target) || !finite(t.entryFee) || !finite(t.nextBarTime)) ||
      state.closed.some(t => !finite(t.netPnl)) || state.pending.some(t => !positive(t.maxNotional) || !positive(t.riskBudget) || !finite(t.entryBarTime)))
    throw new Error('Paper state contains invalid numbers; restore a valid state rather than resetting positions.');
  return state;
}
/** Wall-clock freshness is independent of the model's relative lag. */
export function boardProblem(board, status, market, now, config = DEFAULTS, opening = true) {
  if (status?.mode !== 'live' || status?.phase !== 'ready') return 'market server is not in ready/live-source mode';
  if (board?.market !== market || !['us', 'crypto'].includes(market)) return 'market does not match';
  if (typeof board.source !== 'string' || !board.source.trim() || /demo|simulat|replay|fixture/i.test(board.source)) return 'source is missing or simulated';
  const asOf = timestamp(board.asOf);
  if (!finite(asOf) || asOf > now + 1_000 || now - asOf > config.maxAgeMs) return 'board timestamp is stale, invalid, or in the future';
  if (opening && board.live !== true) return 'board is not following live data';
  if (opening && market === 'us' && board.marketOpen !== true) return 'US regular session is not confirmed open';
  if (opening && !Array.isArray(board.results)) return 'filtered results are missing';
  return null;
}
export function detailData(detail, boardAsOf, now, config = DEFAULTS) {
  const asOf = timestamp(detail?.asOf), boardTime = timestamp(boardAsOf);
  if (!finite(asOf) || !finite(boardTime) || asOf > now + 1_000 || asOf > boardTime + BAR_MS || now - asOf > config.maxAgeMs) return { problem: 'symbol timestamp is stale or invalid' };
  if (!positive(detail?.price) || !Array.isArray(detail.candles) || !detail.candles.length) return { problem: 'symbol price/candles are missing' };
  const bars = [];
  for (const row of detail.candles) {
    if (!Array.isArray(row) || row.length < 6) return { problem: 'invalid candle shape' };
    const [t, o, h, l, c, v] = row;
    if (![t, o, h, l, c, v].every(finite) || t <= 0 || ![o, h, l, c].every(positive) || v < 0 || h < Math.max(o, c) || l > Math.min(o, c) || h < l || t > asOf || (bars.length && t <= bars.at(-1).t))
      return { problem: 'invalid, duplicate, unordered, or future candle' };
    bars.push({ t, o, h, l, c, v });
  }
  const last = bars.at(-1), priceTime = Math.min(last.t + BAR_MS, asOf);
  if (now - priceTime > config.maxAgeMs || Math.abs(detail.price - last.c) / last.c > 0.0001) return { problem: 'symbol price is stale or inconsistent with its latest candle' };
  if (detail.quality) {
    const qTime = timestamp(detail.quality.priceAsOf);
    if (!finite(qTime) || qTime > now + 1_000 || now - qTime > config.maxAgeMs || detail.quality.windowComplete === false) return { problem: 'model marks this symbol incomplete or stale' };
  }
  return { bars, price: detail.price, asOf, priceTime, problem: null };
}
export function equity(state) {
  return state.initialEquity + state.closed.reduce((s, t) => s + t.netPnl, 0) + state.open.reduce((s, t) => {
    const mark = positive(t.lastPrice) ? t.lastPrice : t.entry;
    const gross = (t.direction === 'long' ? mark - t.entry : t.entry - mark) * t.qty;
    return s + gross - t.entryFee - mark * t.qty * t.assumptions.feeBps / 10_000;
  }, 0);
}
export function committedNotional(state) {
  return state.open.reduce((s, t) => s + Math.max(t.entry, t.lastPrice ?? t.entry) * t.qty, 0) + state.pending.reduce((s, o) => s + o.maxNotional, 0);
}
export function createSignal(detail, state, market, now, config = DEFAULTS) {
  if (typeof detail?.symbol !== 'string' || !detail.symbol.trim() || !['bullish', 'bearish'].includes(detail?.side) || detail.isBenchmark || !positive(detail.price)) return { problem: 'not an eligible directional setup' };
  if (!Number.isInteger(detail.conviction?.held) || !Number.isInteger(detail.conviction?.counted) || detail.conviction.held < config.minChecks || detail.conviction.held > detail.conviction.counted || detail.conviction.counted > 5 || detail.buildUp?.fresh !== true) return { problem: 'participation/check threshold not met' };
  if (state.open.length + state.pending.length >= config.maxOpen || [...state.open, ...state.pending].some(t => t.symbol === detail.symbol)) return { problem: 'position count or duplicate symbol limit' };
  const direction = detail.side === 'bullish' ? 'long' : 'short';
  const stop = direction === 'long' ? detail.support?.price : detail.resistance?.price;
  const priceRisk = direction === 'long' ? detail.price - stop : stop - detail.price;
  if (!positive(stop) || !positive(priceRisk) || priceRisk / detail.price > 0.08) return { problem: 'invalid or excessively distant stop' };
  const nav = equity(state), maxNotional = Math.min(nav * config.positionFraction, nav * config.grossFraction - committedNotional(state));
  const riskBudget = Math.min(config.riskUsd, nav * config.riskFraction);
  if (!positive(nav) || !positive(maxNotional) || !positive(riskBudget)) return { problem: 'equity/notional limit reached' };
  const entryBarTime = (Math.floor(now / BAR_MS) + 1) * BAR_MS;
  return { problem: null, order: {
    id: `${market}:${detail.symbol}:${now}`, market, symbol: detail.symbol, direction, stop,
    signalAt: now, signalAsOf: detail.asOf, signalPrice: detail.price,
    entryBarTime, expiresAt: entryBarTime + 30 * 60_000, maxNotional, riskBudget,
    rewardToRisk: config.rewardToRisk, assumptions: { feeBps: config.feeBps, slippageBps: config.slippageBps },
    why: `${detail.buildUp.label}; ${detail.conviction.held}/${detail.conviction.counted} checks`,
  } };
}
function entryPrice(p, direction, bps) { return p * (1 + (direction === 'long' ? 1 : -1) * bps / 10_000); }
function exitPrice(p, direction, bps) { return p * (1 + (direction === 'long' ? -1 : 1) * bps / 10_000); }
/** A signal cannot fill on a candle that began before it existed. */
export function fillPending(order, data, now) {
  if (now > order.expiresAt) return { cancel: 'pending signal expired' };
  const bar = data.bars.find(c => c.t === order.entryBarTime && c.t + BAR_MS <= data.asOf);
  if (!bar) return data.asOf >= order.entryBarTime + BAR_MS ? { cancel: 'next entry bar is missing; no fill assumed' } : { wait: true };
  const entry = entryPrice(bar.o, order.direction, order.assumptions.slippageBps);
  const distance = order.direction === 'long' ? entry - order.stop : order.stop - entry;
  if (!positive(entry) || !positive(distance) || distance / entry > 0.08) return { cancel: 'entry gap invalidated the stop' };
  const stopFill = exitPrice(order.stop, order.direction, order.assumptions.slippageBps);
  const loss = (order.direction === 'long' ? entry - stopFill : stopFill - entry) + (entry + stopFill) * order.assumptions.feeBps / 10_000;
  const qty = Math.min(order.riskBudget / loss, order.maxNotional / entry);
  const target = entry + (order.direction === 'long' ? 1 : -1) * distance * order.rewardToRisk;
  if (!positive(qty) || !positive(target)) return { cancel: 'invalid executable position size or target' };
  return { trade: { ...order, entry, target, qty, entryFee: entry * qty * order.assumptions.feeBps / 10_000,
    openedAt: bar.t, nextBarTime: bar.t, lastPrice: entry, executionModel: 'next-bar-open; adverse slippage; stop-first OHLC',
  } };
}
function exitTrade(trade, reference, reason, at, uncertain = false) {
  const price = exitPrice(reference, trade.direction, trade.assumptions.slippageBps);
  const grossPnl = (trade.direction === 'long' ? price - trade.entry : trade.entry - price) * trade.qty;
  const exitFee = price * trade.qty * trade.assumptions.feeBps / 10_000;
  return { ...trade, exit: price, closedAt: at, reason, uncertain, grossPnl, exitFee,
    fees: trade.entryFee + exitFee, netPnl: grossPnl - trade.entryFee - exitFee,
  };
}
/** Ambiguous bars use stop first; a missing full bar assumes a stop and flags uncertainty. */
export function evaluateTrade(trade, data, sessionClosed = false) {
  const t = { ...trade, lastPrice: data.price }, long = trade.direction === 'long';
  const worse = value => long ? Math.min(t.stop, value) : Math.max(t.stop, value);
  const bars = data.bars.filter(c => c.t >= t.nextBarTime && c.t + BAR_MS <= data.asOf);
  for (const c of bars) {
    if (c.t > t.nextBarTime) return { closed: exitTrade(t, worse(c.o), 'missing-bar-assumed-stop', c.t, true) };
    if (long ? c.o <= t.stop : c.o >= t.stop) return { closed: exitTrade(t, c.o, 'gap-stop', c.t) };
    const stopHit = long ? c.l <= t.stop : c.h >= t.stop;
    const targetHit = long ? c.h >= t.target : c.l <= t.target;
    if (stopHit) return { closed: exitTrade(t, t.stop, targetHit ? 'ambiguous-bar-stop-first' : 'stop', c.t + BAR_MS, targetHit) };
    if (targetHit) return { closed: exitTrade(t, t.target, 'target', c.t + BAR_MS) };
    t.nextBarTime = c.t + BAR_MS;
  }
  // A breached stop is observable; a profitable target requires the full path.
  if (data.asOf >= t.openedAt && (long ? data.price <= t.stop : data.price >= t.stop))
    return { closed: exitTrade(t, worse(data.price), 'observed-stop', data.asOf) };
  if (data.asOf >= t.nextBarTime + BAR_MS) return { closed: exitTrade(t, worse(data.price), 'missing-bar-assumed-stop', data.asOf, true) };
  if (sessionClosed) return { closed: exitTrade(t, data.price, 'session-end', data.asOf) };
  return { open: t };
}
export function csv(state) {
  const fields = ['closed_at','market','symbol','direction','signal_at','entry_at','entry','exit','stop','target','qty','gross_pnl_usd','fees_usd','net_pnl_usd','fee_bps','slippage_bps','uncertain','reason'];
  const escape = v => `"${String(v ?? '').replaceAll('"', '""')}"`;
  const rows = state.closed.map(t => [new Date(t.closedAt).toISOString(),t.market,t.symbol,t.direction,new Date(t.signalAt).toISOString(),new Date(t.openedAt).toISOString(),t.entry,t.exit,t.stop,t.target,t.qty,t.grossPnl,t.fees,t.netPnl,t.assumptions.feeBps,t.assumptions.slippageBps,t.uncertain,t.reason].map(escape).join(','));
  return fields.join(',') + '\n' + (rows.length ? rows.join('\n') + '\n' : '');
}
