# SET/mai research board and GII integration

## Implemented scope

The Thai board is a separate research data contract. It does not pass weekly observations into the US/crypto five-minute flow formulas. The existing `MarketId` remains `us | crypto`.

- `src/integrations/thai.ts`: CSV intake, frequency and timestamp validation, research snapshot, exact GII-compatible weekly CSV export and evidence bundle.
- `server/thai/provider.ts`: fetch-only, immutable-revision HTTP loader, compatible with Node and Cloudflare Workers. It makes no filesystem calls.
- `src/integrations/thaiCalendar.ts`: domestic SET/mai session phases in Asia/Bangkok. A weekday is not reported open without an explicitly supplied calendar covering that date.
- `scripts/import-gii-snapshot.ts`: reproducible build-time snapshot from raw CSV evidence or the pinned public HTTP source.
- `integrations/gii/order_flow_bridge.py`: read-only HTTP/local client, strict contract validation and per-symbol CSV/manifest export. When supplied a GII source checkout, it runs GII's actual `parse_weekly_csv` on every exported series.

The source is an **unverified Yahoo adjusted-price proxy** from the user's public `twongsi/thai-stock-quote` repository. It is not a licensed live market feed, authenticated official daily close, institutional net-flow series, or historical point-in-time dataset.

## Inspected versions and data meaning

| Item | Inspected evidence |
|---|---|
| Thai source repository | `twongsi/thai-stock-quote` |
| Source commit | `7add6a2f8e75d19a53a8d3506607f9f968145492` |
| Source revision published | 2026-12-02 09:31:13 UTC |
| Source files | `data/market/symbols.csv` and `data/market/prices/{SYMBOL}.csv` |
| Source frequency | `1wk` |
| Date semantics | Monday **week start**, not daily close or Friday closing time |
| Latest included week start | 2026-11-30; incomplete at the inspected source revision |
| GII main parser revision | `72b6305104347673c93c2dda154f2fb27c19c65a` |
| GII newer research branch inspected | `feature/gii-rv-v02-governed-research` at `f5461c78220c765ad4d65c00579a16e697adb213` |

Sources:

- [Thai downloader](https://github.com/twongsi/thai-stock-quote/blob/7add6a2f8e75d19a53a8d3506607f9f968145492/market_download.py)
- [Thai universe](https://github.com/twongsi/thai-stock-quote/blob/7add6a2f8e75d19a53a8d3506607f9f968145492/data/market/symbols.csv)
- [GII weekly parser](https://github.com/twongsi/global-investment-intelligence/blob/72b6305104347673c93c2dda154f2fb27c19c65a/src/gii/integrations/thai_quote.py)
- [GII source-governance documentation](https://github.com/twongsi/global-investment-intelligence/blob/72b6305104347673c93c2dda154f2fb27c19c65a/docs/INTEGRATION_OPERATIONS.md)

The explicit cross-sector watchlist requests 42 securities: 34 SET and 8 mai. It includes BCP, VGI, JMT and SUN from the user's research interests. Membership comes from the pinned source universe; for example, SUN is classified as SET in this revision. It is not selected by recent winners, and it is not a capitalization-weighted or liquidity-ranked market sample. Its breadth must not be labeled the breadth of the whole SET or mai.

The bundled snapshot contains **38 accepted securities (31 SET, 7 mai), 53 weekly observations each, 2,014 observations total**. The original full CSV for each security was validated before retaining the last 53 observations. The four failures remain explicitly listed in `coverage.failed`:

| Security | Invalid source week | Source inconsistency | Intake result |
|---|---|---|---|
| CPF | 2023-07-31 | Close 19.5 is below low approximately 19.6 | Entire series rejected |
| SCC | 2023-07-31 | Close 320 is below low 321 | Entire series rejected |
| TRUE | 2023-06-12 | Close approximately 6.6 is below low approximately 6.65 | Entire series rejected |
| BOL | 2023-06-12 | Close approximately 10.2 is below low approximately 10.3 | Entire series rejected |

The importer does not silently delete or repair these observations, nor replace missing prices with demo data. This is a source-quality failure, not a claim that these securities cannot be researched using corrected evidence.

## Contract

`loadThaiSnapshot(options?) -> Promise<ThaiSnapshot>` accepts `symbols`, `commit`, `revisionPublishedAt`, `fetcher`, `now`, `timeoutMs` and `historyBars`. A maximum of 45 requested securities bounds source requests. The default 42 prices plus one universe request fit within 50 subrequests.

The `gii-thai-board/v1` object includes:

- `frequency` and `dateSemantics`: explicit; daily input can never silently become weekly input.
- `generatedAt`: when the snapshot was constructed or assessed.
- `sourceRetrievedAt`: when source content was retrieved. This is **not** a price timestamp.
- `dataTimestamp`: `null` when the source supplies no verified price-observation time.
- `source.revisionPublishedAt`: when the immutable source revision was published. It is not a quote timestamp either.
- `coverage`: requested, loaded, failures, SET/mai counts and selection rule.
- `assets[].bars`: dated OHLCV and adjusted close; all prices must be positive finite numbers, volume must be nonnegative, and OHLC bounds must agree.
- `changePct`: percentage change in **adjusted-close proxy** between the final two observations. `changeBasis` explicitly identifies that basis; `price` is raw close.
- `volumeRatio`: complete-period volume divided by the arithmetic mean of the preceding 20 periods. The current period is excluded from the baseline. An incomplete week, insufficient baseline or zero baseline produces `null`.
- `gii`: fixed research-only gates; `productionEnabled`, `pointInTimeEligible` and `ordersEnabled` are false.

Period completeness depends on evidence available at the source revision, not on the date a user opens the old snapshot. Thus a week captured on Wednesday cannot later become a completed weekly observation merely because it is displayed the following Monday. A missing source publication/observation timestamp also prevents a completeness claim.

## Rebuild

Fetch the pinned public source:

```bash
node --import tsx scripts/import-gii-snapshot.ts --out public/data/thai-snapshot.json
```

Or build from already retrieved source CSVs (include `symbols.csv` and one `{SYMBOL}.csv` per requested security):

```bash
node --import tsx scripts/import-gii-snapshot.ts \
  --source-dir /path/to/retrieved-csvs \
  --retrieved-at 2026-12-02T16:57:37Z \
  --out public/data/thai-snapshot.json
```

Use the actual retrieval timestamp for each rebuild. To move to another source revision, review the revision, pass an immutable commit and its publication timestamp, and retain the new hashes. The checked-in provider intentionally does not float to `main`.

## Proven GII round trip

```bash
python integrations/gii/order_flow_bridge.py \
  --input public/data/thai-snapshot.json \
  --out /tmp/gii-weekly \
  --gii-root /path/to/global-investment-intelligence
```

The client can read the running board instead:

```bash
python integrations/gii/order_flow_bridge.py \
  --url http://localhost:5199/api/thai \
  --out /tmp/gii-weekly \
  --gii-root /path/to/global-investment-intelligence
```

During this implementation, the actual GII `src/gii/integrations/thai_quote.py` from the inspected main revision was loaded in an isolated source directory. Every one of the 38 exported series passed that parser, totaling 2,014 rows. The bridge reported `GII_PARSER_VALIDATED`. This proves schema consumption by the existing GII parser; it does not establish investment performance, independent price verification, or activation of the live scanner.

`manifest.json` preserves the original source SHA-256 and the exported CSV SHA-256 separately. The exported file includes only the retained observations, so its hash must not be represented as the hash of the original full source CSV. Existing GII parsers accept columns `Date,Close,Adj Close,Volume`; the exports additionally retain `Open,High,Low` without changing those required fields.

## Calendar and daily-data boundary

[Official SET trading hours](https://www.set.or.th/en/market/information/trading-procedure/trading-hours) were checked on 2 December 2026. Domestic ordinary equities have morning continuous trading after the 09:55–10:00 opening auction through 12:30, afternoon continuous trading after the 13:55–14:00 auction through 16:30, and a 16:35–16:40 closing auction. The code deliberately labels auction windows separately instead of pretending to know the random opening/closing instant. Off-hour trade reports are separate from continuous trading. Foreign-underlying products require their own schedules.

The [official SET holiday page](https://www.set.or.th/en/about/event-calendar/holiday) must supply a calendar with a covered date range before weekday market-open claims are enabled. The bundled research snapshot does not make live market-open claims.

No verified daily OHLCV feed was established during this work. The existing GII Supabase project's read-only table listing returned an accessibility error; no database or role changes were attempted. Weekly source observations are therefore preserved as weekly data. The parser can accept explicitly labeled daily CSVs as separate research series, but GII weekly export rejects them. Authoritative EOD, intraday liquidity and live scanner release require their own source evidence and validation.

## Validation

```bash
node node_modules/vitest/vitest.mjs run src/integrations/thai.test.ts
python -m unittest discover -s integrations/gii -p 'test_*.py' -v
node node_modules/typescript/bin/tsc --noEmit
```

Tests cover malformed/duplicate/future dates, daily-to-weekly relabeling, impossible OHLC and nonfinite values, current-week volume bias, stale snapshots, previous-period-only volume baselines, source failures without demo substitution, immutable source paths, Bangkok session boundaries, required calendar coverage, hash separation, research gates and GII export behavior. Synthetic fixtures appear only in tests; the bundled snapshot is sourced from the pinned repository.
