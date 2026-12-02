import { buildThaiSnapshot, parseCsvRows, parseThaiCsv, sha256Text, type ThaiSeries, type ThaiSnapshot, type ThaiVenue } from '../../src/integrations/thai';

/** Reviewed public-source revision. Upgrading it is explicit and source versions remain inspectable. */
export const THAI_SOURCE_COMMIT = '7add6a2f8e75d19a53a8d3506607f9f968145492';
export const THAI_SOURCE_PUBLISHED_AT = '2026-12-02T09:31:13Z';
export const THAI_SOURCE_REPOSITORY = 'twongsi/thai-stock-quote';
export const DEFAULT_THAI_SYMBOLS = [
  'AAV', 'ADVANC', 'AMATA', 'AOT', 'AP', 'BBL', 'BCP', 'BDMS', 'BEM', 'BGRIM', 'BH', 'COM7',
  'CPALL', 'CPF', 'CPN', 'DELTA', 'GLOBAL', 'GPSC', 'GULF', 'JMT', 'KBANK', 'KTB', 'PTT', 'PTTEP',
  'SCB', 'SCC', 'SUN', 'TOP', 'TRUE', 'TU', 'VGI', 'WHA', 'RATCH', 'TISCO',
  'AU', 'BE8', 'BOL', 'FVC', 'KUMWEL', 'TNP', 'YUASA', 'ARROW'
] as const;

export interface ThaiLoadOptions {
  symbols?: readonly string[];
  commit?: string;
  revisionPublishedAt?: string;
  /** Fetch injection supports Node, browser and Cloudflare Workers without Node filesystem APIs. */
  fetcher?: typeof fetch;
  now?: Date;
  timeoutMs?: number;
  historyBars?: number;
}

export function thaiSourceUrl(path: string, commit = THAI_SOURCE_COMMIT): string {
  if (!/^[a-f0-9]{40}$/.test(commit)) throw new Error('pin an immutable 40-hex commit');
  if (path !== 'data/market/symbols.csv' && !/^data\/market\/prices\/[A-Z0-9][A-Z0-9_.&-]{0,19}\.csv$/.test(path)) throw new Error('source path not allowlisted');
  return `https://raw.githubusercontent.com/${THAI_SOURCE_REPOSITORY}/${commit}/${path}`;
}

export function parseThaiUniverse(csv: string): Map<string, { symbol: string; market: ThaiVenue; sector: string; industry: string }> {
  const rows = parseCsvRows(csv);
  const header = rows.shift() ?? [];
  if (!['symbol', 'market', 'sector', 'industry'].every(k => header.includes(k))) throw new Error('invalid Thai universe CSV');
  const result = new Map<string, { symbol: string; market: ThaiVenue; sector: string; industry: string }>();
  for (const row of rows) {
    if (row.length !== header.length) throw new Error('invalid Thai universe row');
    const get = (key: string) => row[header.indexOf(key)]?.trim() ?? '';
    const symbol = get('symbol'), market = get('market');
    if (market !== 'SET' && market !== 'mai') continue;
    if (result.has(symbol)) throw new Error(`duplicate universe symbol ${symbol}`);
    result.set(symbol, { symbol, market, sector: get('sector') || get('industry') || 'UNCLASSIFIED', industry: get('industry') || 'UNCLASSIFIED' });
  }
  return result;
}

/**
 * Pure HTTP loader; failure produces explicit missing coverage, never synthetic bars.
 * 42 prices + one universe request fit a 50-subrequest Worker budget. Source data is weekly.
 */
export async function loadThaiSnapshot(options: ThaiLoadOptions = {}): Promise<ThaiSnapshot> {
  const symbols = [...(options.symbols ?? DEFAULT_THAI_SYMBOLS)];
  if (!symbols.length || symbols.length > 45 || new Set(symbols).size !== symbols.length || symbols.some(s => !/^[A-Z0-9][A-Z0-9_.&-]{0,19}$/.test(s))) throw new Error('supply 1–45 unique valid Thai symbols');
  const commit = options.commit ?? THAI_SOURCE_COMMIT;
  const fetcher = options.fetcher ?? fetch;
  const now = options.now ?? new Date();
  const historyBars = options.historyBars ?? 53;
  if (!Number.isInteger(historyBars) || historyBars < 2 || historyBars > 260) throw new Error('historyBars must be 2–260');
  const retrieve = async (path: string): Promise<string> => {
    const response = await fetcher(thaiSourceUrl(path, commit), { signal: AbortSignal.timeout(options.timeoutMs ?? 12_000), headers: { Accept: 'text/csv,text/plain' } });
    if (!response.ok) throw new Error(`source HTTP ${response.status}`);
    const text = await response.text();
    if (text.length > 5_000_000) throw new Error('source exceeds size limit');
    return text;
  };
  let universe: ReturnType<typeof parseThaiUniverse>;
  try { universe = parseThaiUniverse(await retrieve('data/market/symbols.csv')); }
  catch (e) { return buildThaiSnapshot([], { now, requested: symbols.length, failed: symbols.map(symbol => ({ symbol, reason: `Universe unavailable: ${e instanceof Error ? e.message : 'source error'}` })) }); }
  const series: ThaiSeries[] = [], failed: { symbol: string; reason: string }[] = [];
  // Four at a time avoids flooding the public host and works on a constrained server.
  for (let start = 0; start < symbols.length; start += 4) {
    await Promise.all(symbols.slice(start, start + 4).map(async symbol => {
      try {
        const meta = universe.get(symbol);
        if (!meta) throw new Error('symbol absent from pinned source universe');
        const path = `data/market/prices/${symbol}.csv`, csv = await retrieve(path);
        const parsed = parseThaiCsv(csv, { ...meta, source: {
          provider: 'Yahoo Finance via twongsi/thai-stock-quote', url: thaiSourceUrl(path, commit), commit,
          sha256: await sha256Text(csv), retrievedAt: now.toISOString(), revisionPublishedAt: options.revisionPublishedAt ?? (commit === THAI_SOURCE_COMMIT ? THAI_SOURCE_PUBLISHED_AT : null), dataTimestamp: null,
          frequency: '1wk', dateSemantics: 'WEEK_START', priceBasis: 'YAHOO_ADJUSTED_PROXY_UNVERIFIED', independentVerification: false
        } });
        series.push({ ...parsed, bars: parsed.bars.slice(-historyBars) });
      } catch (e) { failed.push({ symbol, reason: e instanceof Error ? e.message : 'source error' }); }
    }));
  }
  series.sort((a, b) => symbols.indexOf(a.symbol) - symbols.indexOf(b.symbol));
  failed.sort((a, b) => symbols.indexOf(a.symbol) - symbols.indexOf(b.symbol));
  return buildThaiSnapshot(series, { now, requested: symbols.length, failed });
}
