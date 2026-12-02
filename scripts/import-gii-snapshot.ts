/** Build an inspectable Thai snapshot from previously retrieved CSV evidence, or public pinned HTTP. */
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { buildThaiSnapshot, parseThaiCsv, sha256Text, type ThaiSeries } from '../src/integrations/thai';
import { DEFAULT_THAI_SYMBOLS, loadThaiSnapshot, parseThaiUniverse, thaiSourceUrl, THAI_SOURCE_COMMIT, THAI_SOURCE_PUBLISHED_AT } from '../server/thai/provider';

const args = process.argv.slice(2);
const option = (key: string) => { const index = args.indexOf(key); return index < 0 ? undefined : args[index + 1]; };
const output = option('--out') ?? 'public/data/thai-snapshot.json';
const sourceDir = option('--source-dir');
const retrievedAt = option('--retrieved-at');
if (sourceDir && !retrievedAt) throw new Error('--source-dir requires the actual --retrieved-at timestamp');
const now = retrievedAt ? new Date(retrievedAt) : new Date();
if (!Number.isFinite(now.getTime())) throw new Error('invalid retrieval time');
const symbols = option('--symbols')?.split(',') ?? [...DEFAULT_THAI_SYMBOLS];
let snapshot;
if (sourceDir) {
  const universe = parseThaiUniverse(await readFile(resolve(sourceDir, 'symbols.csv'), 'utf8'));
  const series: ThaiSeries[] = [], failed: { symbol: string; reason: string }[] = [];
  for (const symbol of symbols) {
    try {
      if (!/^[A-Z0-9][A-Z0-9_.&-]{0,19}$/.test(symbol)) throw new Error('invalid symbol');
      const meta = universe.get(symbol);
      if (!meta) throw new Error('missing source universe metadata');
      const csv = await readFile(resolve(sourceDir, `${symbol}.csv`), 'utf8');
      const parsed = parseThaiCsv(csv, { ...meta, source: {
        provider: 'Yahoo Finance via twongsi/thai-stock-quote', url: thaiSourceUrl(`data/market/prices/${symbol}.csv`),
        commit: THAI_SOURCE_COMMIT, sha256: await sha256Text(csv), retrievedAt: now.toISOString(), revisionPublishedAt: THAI_SOURCE_PUBLISHED_AT,
        dataTimestamp: null, frequency: '1wk', dateSemantics: 'WEEK_START', priceBasis: 'YAHOO_ADJUSTED_PROXY_UNVERIFIED', independentVerification: false
      } });
      series.push({ ...parsed, bars: parsed.bars.slice(-53) });
    } catch (e) { failed.push({ symbol, reason: e instanceof Error ? e.message : 'source error' }); }
  }
  snapshot = buildThaiSnapshot(series, { now, requested: symbols.length, failed });
} else snapshot = await loadThaiSnapshot({ symbols, now });
if (!snapshot.assets.length) throw new Error('no valid source observations; existing snapshot was not replaced');
await mkdir(dirname(resolve(output)), { recursive: true });
await writeFile(output, JSON.stringify(snapshot));
console.log(JSON.stringify({ output, status: snapshot.status, coverage: snapshot.coverage, latestDate: snapshot.latestDate, rows: snapshot.assets.reduce((n, a) => n + a.bars.length, 0), sourceCommit: THAI_SOURCE_COMMIT }));
