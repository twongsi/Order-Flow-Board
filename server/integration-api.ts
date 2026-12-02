import bundled from '../public/data/thai-snapshot.json';
import { buildThaiSnapshot, exportGiiWeeklyCsv, type ThaiSnapshot } from '../src/integrations/thai';
import { loadThaiSnapshot } from './thai/provider';
import { requestBudget } from './request-budget';

export const jsonResponse = (body: unknown, status = 200, headers: Record<string, string> = {}) => new Response(JSON.stringify(body), {
  status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', ...headers },
});

/** Refresh derived age flags, never replace a source observation time with a request time. */
export function savedThaiSnapshot(now = new Date()): ThaiSnapshot {
  const saved = bundled as ThaiSnapshot;
  return buildThaiSnapshot(saved.assets, { now, requested: saved.coverage.requested, failed: saved.coverage.failed });
}

let refreshed: ThaiSnapshot | null = null;
let refreshing: Promise<ThaiSnapshot> | null = null;

export async function handleIntegrationApi(url: URL): Promise<Response | null> {
  if (url.pathname === '/api/thai') {
    if (url.searchParams.get('refresh') === '1') {
      refreshing ??= loadThaiSnapshot({ fetcher: requestBudget(45, 60_000).fetch, timeoutMs: 6000 }).finally(() => { refreshing = null; });
      const loaded = await refreshing;
      if (!loaded.assets.length) return jsonResponse({ error: 'Public source unavailable; the saved research snapshot remains accessible.', failures: loaded.coverage.failed }, 503);
      refreshed = loaded;
    }
    return jsonResponse(refreshed ? buildThaiSnapshot(refreshed.assets, { requested: refreshed.coverage.requested, failed: refreshed.coverage.failed }) : savedThaiSnapshot());
  }
  if (url.pathname === '/api/gii/export') {
    const snapshot = refreshed ? buildThaiSnapshot(refreshed.assets, { requested: refreshed.coverage.requested, failed: refreshed.coverage.failed }) : savedThaiSnapshot();
    if (url.searchParams.get('format') === 'json') return jsonResponse(snapshot, 200, { 'content-disposition': 'attachment; filename="gii-thai-evidence.json"' });
    const symbol = (url.searchParams.get('symbol') ?? '').toUpperCase();
    const asset = snapshot.assets.find(a => a.symbol === symbol);
    if (!asset) return jsonResponse({ error: 'Choose a symbol in /api/thai, or use ?format=json for the complete evidence snapshot.' }, 400);
    try {
      return new Response(exportGiiWeeklyCsv(asset), { headers: { 'content-type': 'text/csv; charset=utf-8', 'content-disposition': `attachment; filename="${symbol}-weekly-gii.csv"`, 'x-data-frequency': '1wk', 'x-gii-decision': 'RESEARCH_ONLY', 'cache-control': 'no-store' } });
    } catch (e) { return jsonResponse({ error: e instanceof Error ? e.message : 'Export unavailable' }, 422); }
  }
  if (url.pathname === '/api/gii/status') return jsonResponse({
    schemaVersion: 'order-flow-gii/v1',
    researchIntegration: 'available', productionEnabled: false, ordersEnabled: false,
    routes: { snapshot: '/api/thai', evidence: '/api/gii/export?format=json', weeklyCsv: '/api/gii/export?symbol=BCP' },
    requiredForProduction: ['Verified daily or intraday source', 'Point-in-time historical data', 'Independent performance validation including costs'],
  });
  return null;
}
