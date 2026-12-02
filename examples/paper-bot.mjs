#!/usr/bin/env node
/** Forward PAPER trading only. See docs/PAPER_TRADING_VALIDATION.md. */
import { readFile, writeFile, rename } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { readConfig, newState, validateState, boardProblem, detailData, createSignal, fillPending, evaluateTrade, equity, csv } from './paper-engine.mjs';

export async function saveState(state, statePath, logPath) {
  // State is authoritative. Rebuild CSV so a restart cannot append duplicate
  // fills or resurrect positions closed at session end.
  const tmp = `${statePath}.tmp`;
  await writeFile(tmp, JSON.stringify(state, null, 2) + '\n');
  await rename(tmp, statePath);
  const logTmp = `${logPath}.tmp`;
  await writeFile(logTmp, csv(state));
  await rename(logTmp, logPath);
}

export async function runRound({ state, market, config, get, now = Date.now(), persist = async () => {} }) {
  const issues = [];
  try {
    const health = await get('/api/health');
    const board = await get(`/api/flow/${market}?minChecks=${config.minChecks}&fresh=true&limit=40`);
    const status = health.markets?.[market];
    const managementProblem = boardProblem(board, status, market, now, config, false);
    if (managementProblem) { issues.push(managementProblem); return; }
    const cache = new Map();
    const details = async symbol => {
      if (cache.has(symbol)) return cache.get(symbol);
      try {
        const detail = await get(`/api/flow/${market}/${encodeURIComponent(symbol)}`);
        const data = detail.symbol === symbol ? detailData(detail, board.asOf, now, config) : { problem: 'symbol response does not match the requested instrument' };
        const result = { detail, data };
        cache.set(symbol, result);
        return result;
      } catch (e) {
        const result = { detail: null, data: { problem: `${symbol}: ${e instanceof Error ? e.message : e}` } };
        cache.set(symbol, result);
        return result;
      }
    };
    // Fill reserved orders before releasing capital from later-known exits.
    for (const order of [...state.pending]) {
      const { data } = await details(order.symbol);
      if (data.problem) { issues.push(`${order.symbol}: ${data.problem}`); continue; }
      const result = fillPending(order, data, now);
      if (result.wait) {
        if (board.marketOpen === false && market === 'us') {
          state.pending = state.pending.filter(o => o.id !== order.id);
          issues.push(`${order.symbol}: pending signal cancelled at session close`);
        }
        continue;
      }
      state.pending = state.pending.filter(o => o.id !== order.id);
      if (result.trade) state.open.push(result.trade);
      else issues.push(`${order.symbol}: ${result.cancel}`);
    }
    let portfolioComplete = true;
    for (const trade of [...state.open]) {
      const { data } = await details(trade.symbol);
      if (data.problem) { issues.push(`${trade.symbol}: ${data.problem}`); portfolioComplete = false; continue; }
      const result = evaluateTrade(trade, data, market === 'us' && board.marketOpen === false);
      state.open = state.open.filter(t => t.id !== trade.id);
      if (result.closed) state.closed.push(result.closed);
      else state.open.push(result.open);
    }
    const openingProblem = boardProblem(board, status, market, now, config, true);
    if (openingProblem) { issues.push(openingProblem); return; }
    if (!portfolioComplete) { issues.push('new signals paused: an existing position could not be valued'); return; }
    const exited = new Set(state.closed.filter(t => t.closedAt >= now - config.maxAgeMs).map(t => t.symbol));
    for (const candidate of board.results) {
      if (state.open.length + state.pending.length >= config.maxOpen) break;
      if (candidate.isBenchmark || exited.has(candidate.symbol)) continue;
      const { detail, data } = await details(candidate.symbol);
      if (data.problem) { issues.push(`${candidate.symbol}: ${data.problem}`); continue; }
      const result = createSignal(detail, state, market, now, config);
      if (result.order) state.pending.push(result.order);
    }
  } catch (e) {
    issues.push(e instanceof Error ? e.message : String(e));
  } finally {
    state.lastRoundAt = new Date(now).toISOString();
    state.lastIssues = issues;
    // Persist unavailable data, closed markets and exceptions as well.
    await persist(state);
  }
}

async function main() {
  if (process.argv[2] && !['us', 'crypto'].includes(process.argv[2])) throw new Error('Use us or crypto. Thai research snapshots are not paper execution feeds.');
  const market = process.argv[2] ?? 'us';
  const config = readConfig(process.env);
  const base = (process.env.FLOW_URL ?? 'http://127.0.0.1:5199').replace(/\/$/, '');
  const statePath = `paper-state-${market}.json`, logPath = `paper-trades-${market}.csv`;
  const state = existsSync(statePath) ? validateState(JSON.parse(await readFile(statePath, 'utf8'))) : newState(config);
  if (state.initialEquity !== config.initialEquity) throw new Error('INITIAL_EQUITY_USD differs from the saved experiment. Preserve the existing state before starting a separate experiment.');
  const get = async path => {
    const res = await fetch(`${base}${path}`, { signal: AbortSignal.timeout(20_000), cache: 'no-store' });
    if (!res.ok) throw new Error(`${path}: HTTP ${res.status}`);
    return res.json();
  };
  console.log(`PAPER ONLY · ${market} · initial equity $${config.initialEquity} · assumed fees/slippage ${config.feeBps}/${config.slippageBps} bps per side`);
  console.log(`Signals enter on the next 5-minute bar. CSV: ${logPath}. No broker connection or real orders.`);
  let stopped = false, timer;
  const stop = () => { stopped = true; clearTimeout(timer); };
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
  const loop = async () => {
    await runRound({ state, market, config, get, persist: s => saveState(s, statePath, logPath) });
    const pnl = state.closed.reduce((sum, t) => sum + t.netPnl, 0);
    console.log(`${state.lastRoundAt} · pending ${state.pending.length} · open ${state.open.length} · closed ${state.closed.length} · net realized $${pnl.toFixed(2)} · marked equity $${equity(state).toFixed(2)}`);
    for (const issue of state.lastIssues) console.log(`  ${issue}`);
    if (!stopped) timer = setTimeout(() => { void loop().catch(e => { console.error(e); process.exitCode = 1; }); }, config.everyMinutes * 60_000);
  };
  await loop();
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  main().catch(e => { console.error(e instanceof Error ? e.message : e); process.exitCode = 1; });
