/** Thai research data stays separate from the intraday US/crypto flow model. */
export type ThaiFrequency = '1wk' | '1d';
export type ThaiVenue = 'SET' | 'mai';

export interface ThaiBar {
  date: string;
  open: number;
  high: number;
  low: number;
  close: number;
  adjustedClose: number;
  volume: number;
}

export interface ThaiSource {
  provider: string;
  url: string;
  commit: string | null;
  sha256: string | null;
  retrievedAt: string;
  /** Publication time of the immutable source revision, not a price observation time. */
  revisionPublishedAt: string | null;
  /** Null means that the source does not prove when the last price was observed. */
  dataTimestamp: string | null;
  frequency: ThaiFrequency;
  dateSemantics: 'WEEK_START' | 'TRADING_DATE';
  priceBasis: 'YAHOO_ADJUSTED_PROXY_UNVERIFIED' | 'UNVERIFIED_PRICE';
  independentVerification: false;
}

export interface ThaiSeries {
  symbol: string;
  market: ThaiVenue;
  sector: string;
  industry: string;
  frequency: ThaiFrequency;
  bars: ThaiBar[];
  source: ThaiSource;
}

export interface ThaiAsset extends ThaiSeries {
  latestDate: string;
  price: number;
  changePct: number | null;
  changeBasis: 'ADJUSTED_CLOSE_PROXY';
  /** Completed-period volume / mean of preceding 20 periods; unavailable for an open week. */
  volumeRatio: number | null;
  latestPeriodComplete: boolean;
  freshness: 'CURRENT_PERIOD_PROVISIONAL' | 'RECENT_PERIOD' | 'STALE' | 'UNKNOWN';
  dataTimestamp: string | null;
  qualityNotes: string[];
}

export interface ThaiSnapshot {
  schemaVersion: 'gii-thai-board/v1';
  generatedAt: string;
  sourceRetrievedAt: string | null;
  frequency: ThaiFrequency | 'mixed';
  dateSemantics: 'WEEK_START' | 'TRADING_DATE' | 'mixed';
  status: 'RESEARCH_SNAPSHOT' | 'PARTIAL' | 'UNAVAILABLE';
  live: false;
  dataTimestamp: string | null;
  latestDate: string | null;
  sources: ThaiSource[];
  coverage: {
    requested: number;
    loaded: number;
    failed: { symbol: string; reason: string }[];
    markets: { SET: number; mai: number };
    universe: 'SELECTED_WATCHLIST';
    selectionRule: string;
    complete: boolean;
  };
  assets: ThaiAsset[];
  limitations: string[];
  gii: {
    decision: 'RESEARCH_ONLY';
    productionEnabled: false;
    pointInTimeEligible: false;
    ordersEnabled: false;
    compatibleWeeklyImporter: 'gii.integrations.thai_quote.parse_weekly_csv';
  };
}

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const SHA = /^[a-f0-9]{40}$/;
const SYMBOL = /^[A-Z0-9][A-Z0-9_.&-]{0,19}$/;

function validDate(value: string): boolean {
  return DATE.test(value) && Number.isFinite(Date.parse(value)) && new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) === value;
}

function number(value: string | undefined, label: string, positive = true): number {
  if (value === undefined || !value.trim()) throw new Error(`missing ${label}`);
  const result = Number(value);
  if (!Number.isFinite(result) || (positive ? result <= 0 : result < 0)) throw new Error(`invalid ${label}`);
  return result;
}

/** RFC 4180 subset, including quoted fields, escaped quotes, CRLF and BOM. */
export function parseCsvRows(text: string): string[][] {
  if (text.length > 5_000_000) throw new Error('CSV exceeds 5 MB limit');
  const rows: string[][] = [];
  let row: string[] = [], field = '', quoted = false, afterQuote = false;
  const input = text.replace(/^\uFEFF/, '');
  for (let i = 0; i < input.length; i++) {
    const c = input[i];
    if (quoted) {
      if (c === '"') {
        if (input[i + 1] === '"') { field += '"'; i++; }
        else { quoted = false; afterQuote = true; }
      } else field += c;
      continue;
    }
    if (c === '"') {
      if (field || afterQuote) throw new Error('invalid CSV quotation');
      quoted = true;
    } else if (c === ',') { row.push(field); field = ''; afterQuote = false; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && input[i + 1] === '\n') i++;
      row.push(field);
      if (row.some(x => x.trim() !== '')) rows.push(row);
      row = []; field = ''; afterQuote = false;
    } else {
      if (afterQuote) throw new Error('characters after quoted CSV field');
      field += c;
    }
  }
  if (quoted) throw new Error('unterminated CSV quotation');
  row.push(field);
  if (row.some(x => x.trim() !== '')) rows.push(row);
  return rows;
}

export function parseThaiCsv(csv: string, metadata: Omit<ThaiSeries, 'bars' | 'frequency'>): ThaiSeries {
  if (!SYMBOL.test(metadata.symbol)) throw new Error('invalid symbol');
  if (metadata.market !== 'SET' && metadata.market !== 'mai') throw new Error('market must be SET or mai');
  const source = metadata.source;
  if (!source.url.startsWith('https://') || !Number.isFinite(Date.parse(source.retrievedAt))) throw new Error('source URL and retrieval timestamp required');
  if (source.commit !== null && !SHA.test(source.commit)) throw new Error('source commit must be an immutable SHA');
  if (source.sha256 !== null && !/^[a-f0-9]{64}$/.test(source.sha256)) throw new Error('invalid source SHA-256');
  if (source.frequency !== '1wk' && source.frequency !== '1d') throw new Error('frequency must be explicit');
  const expectedSemantics = source.frequency === '1wk' ? 'WEEK_START' : 'TRADING_DATE';
  if (source.dateSemantics !== expectedSemantics) throw new Error('frequency/date semantics mismatch');
  if (source.dataTimestamp !== null && (!Number.isFinite(Date.parse(source.dataTimestamp)) || Date.parse(source.dataTimestamp) > Date.parse(source.retrievedAt))) throw new Error('invalid price observation timestamp');
  if (source.revisionPublishedAt !== null && (!Number.isFinite(Date.parse(source.revisionPublishedAt)) || Date.parse(source.revisionPublishedAt) > Date.parse(source.retrievedAt))) throw new Error('invalid revision publication timestamp');
  const rows = parseCsvRows(csv);
  if (rows.length < 3) throw new Error('at least two valid bars required');
  const header = rows.shift()!.map(x => x.trim().toLowerCase().replaceAll('_', ' '));
  const columns = ['date', 'open', 'high', 'low', 'close', 'volume'];
  if (new Set(header).size !== header.length || columns.some(x => !header.includes(x))) throw new Error('missing or duplicate OHLCV CSV columns');
  const index = (key: string) => header.indexOf(key);
  const adjusted = header.includes('adj close') ? 'adj close' : header.includes('adjusted close') ? 'adjusted close' : null;
  if (source.priceBasis === 'YAHOO_ADJUSTED_PROXY_UNVERIFIED' && !adjusted) throw new Error('adjusted close required for Yahoo weekly proxy');
  const seen = new Set<string>();
  const retrievedDate = bangkokDate(new Date(source.retrievedAt));
  const bars = rows.map((row, n) => {
    if (row.length !== header.length) throw new Error(`column count mismatch at row ${n + 2}`);
    const date = row[index('date')].trim();
    if (!validDate(date) || date > retrievedDate) throw new Error(`invalid or future bar date at row ${n + 2}`);
    if (seen.has(date)) throw new Error(`duplicate bar date ${date}`);
    if (source.frequency === '1wk' && new Date(`${date}T00:00:00Z`).getUTCDay() !== 1) throw new Error(`weekly date must be Monday: ${date}`);
    seen.add(date);
    const open = number(row[index('open')], 'Open');
    const high = number(row[index('high')], 'High');
    const low = number(row[index('low')], 'Low');
    const close = number(row[index('close')], 'Close');
    const volume = number(row[index('volume')], 'Volume', false);
    if (high + 1e-8 < Math.max(open, close, low) || low - 1e-8 > Math.min(open, close, high)) throw new Error(`inconsistent OHLC at ${date}`);
    return { date, open, high, low, close, adjustedClose: adjusted ? number(row[index(adjusted)], adjusted) : close, volume };
  }).sort((a, b) => a.date.localeCompare(b.date));
  return { ...metadata, frequency: source.frequency, bars };
}

export function bangkokDate(date: Date): string {
  return new Date(date.getTime() + 7 * 3_600_000).toISOString().slice(0, 10);
}

export function mondayOf(date: string): string {
  if (!validDate(date)) throw new Error('invalid date');
  const dt = new Date(`${date}T00:00:00Z`);
  dt.setUTCDate(dt.getUTCDate() - (dt.getUTCDay() + 6) % 7);
  return dt.toISOString().slice(0, 10);
}

export function buildThaiSnapshot(series: ThaiSeries[], options: {
  now?: Date;
  requested?: number;
  failed?: { symbol: string; reason: string }[];
} = {}): ThaiSnapshot {
  const now = options.now ?? new Date();
  const today = bangkokDate(now), currentWeek = mondayOf(today);
  const keys = new Set<string>();
  const assets: ThaiAsset[] = series.map(s => {
    if (keys.has(s.symbol)) throw new Error(`duplicate symbol ${s.symbol}`);
    keys.add(s.symbol);
    if (s.bars.length < 2) throw new Error(`insufficient bars for ${s.symbol}`);
    if (Date.parse(s.source.retrievedAt) > now.getTime()) throw new Error('snapshot predates source retrieval');
    const last = s.bars.at(-1)!, previous = s.bars.at(-2)!;
    const evidenceTime = s.source.revisionPublishedAt ?? s.source.dataTimestamp;
    const evidenceDate = evidenceTime ? bangkokDate(new Date(evidenceTime)) : null;
    const latestPeriodComplete = evidenceDate !== null && (s.frequency === '1wk' ? last.date < mondayOf(evidenceDate) : s.source.dataTimestamp !== null && last.date < evidenceDate);
    const distance = (Date.parse(today) - Date.parse(last.date)) / 86_400_000;
    const freshness: ThaiAsset['freshness'] = s.frequency === '1wk'
      ? last.date === currentWeek ? 'CURRENT_PERIOD_PROVISIONAL' : distance > 14 ? 'STALE' : 'RECENT_PERIOD'
      : s.source.dataTimestamp === null ? 'UNKNOWN' : distance > 4 ? 'STALE' : 'RECENT_PERIOD';
    const earlier = s.bars.slice(-21, -1);
    const baseline = earlier.length === 20 ? earlier.reduce((sum, b) => sum + b.volume, 0) / earlier.length : 0;
    const changePct = 100 * (last.adjustedClose / previous.adjustedClose - 1);
    const qualityNotes: string[] = [];
    if (!latestPeriodComplete) qualityNotes.push(s.frequency === '1wk' ? 'Current week is incomplete; relative volume is withheld.' : 'Final daily close has not been independently verified.');
    if (s.source.dataTimestamp === null) qualityNotes.push('Price observation time is not supplied; retrieval time is not a quote timestamp.');
    if (freshness === 'STALE') qualityNotes.push('Stored data is older than the research freshness threshold.');
    if (earlier.length < 20) qualityNotes.push('Fewer than 20 prior observations; relative volume is unavailable.');
    if (s.frequency === '1wk' && (Date.parse(last.date) - Date.parse(previous.date)) !== 7 * 86_400_000) qualityNotes.push('Gap between the last observations; change is over the observed gap, not one week.');
    if (s.bars.some(b => b.volume === 0)) qualityNotes.push('Zero-volume observations are retained, not interpreted as buying or selling.');
    return { ...s, latestDate: last.date, price: last.close, changePct, changeBasis: 'ADJUSTED_CLOSE_PROXY', volumeRatio: latestPeriodComplete && baseline > 0 ? last.volume / baseline : null,
      latestPeriodComplete, freshness, dataTimestamp: s.source.dataTimestamp, qualityNotes };
  });
  const failed = options.failed ?? [];
  const requested = options.requested ?? assets.length + failed.length;
  if (!Number.isInteger(requested) || requested < assets.length) throw new Error('invalid coverage count');
  const frequencies = new Set(assets.map(a => a.frequency));
  const semantics = new Set(assets.map(a => a.source.dateSemantics));
  const timestamps = assets.map(a => a.source.dataTimestamp);
  return {
    schemaVersion: 'gii-thai-board/v1', generatedAt: now.toISOString(),
    sourceRetrievedAt: assets.map(a => a.source.retrievedAt).sort().at(-1) ?? null,
    frequency: frequencies.size === 1 ? assets[0].frequency : 'mixed',
    dateSemantics: semantics.size === 1 ? assets[0].source.dateSemantics : 'mixed',
    status: !assets.length ? 'UNAVAILABLE' : failed.length || assets.length !== requested ? 'PARTIAL' : 'RESEARCH_SNAPSHOT',
    live: false, dataTimestamp: timestamps.length && timestamps.every(t => t !== null && t === timestamps[0]) ? timestamps[0] : null,
    latestDate: assets.map(a => a.latestDate).sort().at(-1) ?? null,
    sources: assets.map(a => a.source),
    coverage: { requested, loaded: assets.length, failed, markets: { SET: assets.filter(a => a.market === 'SET').length, mai: assets.filter(a => a.market === 'mai').length }, universe: 'SELECTED_WATCHLIST', selectionRule: 'Explicit cross-sector research watchlist; includes BCP, VGI, JMT and SUN. Not selected or ranked by recent returns, market capitalisation, or liquidity.', complete: failed.length === 0 && assets.length === requested },
    assets,
    limitations: [
      'Selected watchlist only; breadth does not represent all SET/mai securities.',
      'Weekly dates are week starts, not daily or Friday closing timestamps. Current weeks may be incomplete.',
      'Historical prices use the current source revision; historical point-in-time availability and membership are not established.',
      'Price/volume proxies do not measure institutional net flows or establish trading profitability.',
      'No authoritative Thai benchmark, order book, options confirmation, live execution, or production GII signals are provided.'
    ],
    gii: { decision: 'RESEARCH_ONLY', productionEnabled: false, pointInTimeEligible: false, ordersEnabled: false, compatibleWeeklyImporter: 'gii.integrations.thai_quote.parse_weekly_csv' }
  };
}

/** Exact columns consumed by the current GII weekly CSV parser. No daily-to-weekly relabeling. */
export function exportGiiWeeklyCsv(asset: ThaiSeries): string {
  if (asset.frequency !== '1wk' || asset.source.dateSemantics !== 'WEEK_START') throw new Error('GII weekly export requires actual weekly bars');
  return 'Date,Open,High,Low,Close,Adj Close,Volume\n' + asset.bars.map(b => [b.date, b.open, b.high, b.low, b.close, b.adjustedClose, b.volume].join(',')).join('\n') + '\n';
}

export async function sha256Text(text: string): Promise<string> {
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return Array.from(new Uint8Array(hash), b => b.toString(16).padStart(2, '0')).join('');
}

export async function exportGiiBundle(snapshot: ThaiSnapshot) {
  return {
    schemaVersion: 'gii-order-flow-research/v1' as const,
    exportedAt: new Date().toISOString(), snapshotGeneratedAt: snapshot.generatedAt,
    decision: 'RESEARCH_ONLY' as const, productionEnabled: false, pointInTimeEligible: false,
    series: await Promise.all(snapshot.assets.filter(a => a.frequency === '1wk').map(async a => {
      const csv = exportGiiWeeklyCsv(a);
      return { symbol: a.symbol, market: a.market, sector: a.sector, sourceId: a.source.url, sourceUri: a.source.url,
        sourceCommit: a.source.commit, sourceSha256: a.source.sha256, csvSha256: await sha256Text(csv),
        frequency: '1wk' as const, dateSemantics: 'WEEK_START' as const, priceBasis: a.source.priceBasis,
        licensing: 'RESEARCH_ONLY' as const, csv };
    })),
    excludedDailySeries: snapshot.assets.filter(a => a.frequency !== '1wk').map(a => a.symbol),
    limitations: snapshot.limitations
  };
}
