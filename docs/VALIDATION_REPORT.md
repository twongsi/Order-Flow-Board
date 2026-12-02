# GII Market Flow: integration validation

Validation completed across 2–3 December 2026, Asia/Bangkok. Starting repository revision: `d17ef6063d953df594d4399c926395cb2ae7a9e4`. This report records software and data-contract checks; it is not a strategy-performance evaluation.

## Automated checks

| Check | Observed result |
| --- | --- |
| Complete Vitest suite | **119 passed, 0 failed, 8 files** |
| Python GII bridge suite | **8 passed, 0 failed** |
| TypeScript and production build (`npm run build`) | Passed; browser assets and self-contained Worker produced |
| Built Worker smoke | Passed: HTML, referenced JS/CSS, Thai evidence, weekly CSV, 404, read-only methods and HEAD |
| Actual existing GII parser | **38 series / 2,014 observations** accepted; `GII_PARSER_VALIDATED` |
| Git whitespace/conflict check | `git diff --check` passed |

The Vitest total comprises 23 paper-execution cases, 9 hosted/API cases, 13 existing server cases, 2 crypto-engine cases, 19 venue-loader cases, 15 Thai-contract cases, 13 original flow cases and 25 flow-reliability cases. Mocked provider fixtures and fixed clocks are used for deterministic behavior tests. They do not establish availability of a future provider response.

Reproduce the automated checks from the repository root:

```bash
npm ci
npm test
python -m unittest discover -s integrations/gii -p "test_*.py" -v
npm run build
node scripts/smoke-worker.mjs
```

CI is configured for Linux and Windows with Node 22/24 and Python 3.12. The results above are from the implementation environment; they are not a claim that every remote CI job has already completed.

## Real-source and interface checks

- The hosted US loader returned all **30 requested names** from Yahoo Finance during the check. The browser displayed their chart and the actual loaded watchlist coverage. It explicitly disclosed unavailable hosted options and limited market coverage.
- The final built Worker returned **HTTP 200**, `phase: ready`, `source: Binance perps`, and **10/10** crypto coverage through `/api/market/crypto`. This was a live-provider check in the local runtime, not a guarantee of provider access from every hosting region.
- The SET/mai interface displayed **38/42** accepted names, **31 SET / 7 mai**, and the weekly source date. Browser interaction verified BCP search, the 53-week detail chart, a completed CSV download, the seven-name mai filter and Copy for AI with weekly/research context.
- The built Worker served the Thai evidence and BCP CSV without requiring a new upstream fetch. No external provider calls are needed for that smoke test.

## Hosted resource limits

US/crypto refreshes have a per-invocation limit of **45 outgoing requests** and a **30-second overall network deadline**. Each invocation has its own injected fetch function; there is no global fetch mutation. The Thai refresh has its own bounded request budget and longer deadline.

An exact-limit regression verifies automatic fallback after Binance and Bybit fail: 2 Binance requests + 1 Bybit request + 1 Gate ticker request + 10 Gate candle requests + 30 Gate OI-page requests + 1 optional Deribit request = **45 actual outgoing requests**. All ten Gate series remain usable with more than 250 OI observations each. The other optional options request is omitted when the budget is exhausted. Provider retries may consume the limit earlier; exhaustion produces an unavailable/retained-snapshot state rather than fabricated observations.

## Thai evidence and GII round trip

Source revision: `7add6a2f8e75d19a53a8d3506607f9f968145492` in `twongsi/thai-stock-quote`, published `2026-12-02T09:31:13Z`. The bundled data was retrieved at `2026-12-02T16:57:37Z`. It contains weekly observations with Monday week-start labels; the latest label is **2026-11-30**, incomplete at that source revision. A verified price-observation timestamp is unavailable.

The importer requested 42 securities and rejected the entire CPF, SCC, TRUE and BOL series for inconsistent historical OHLC. The retained 38 series each have 53 observations. Original source hashes, export hashes and research restrictions are retained in the [round-trip manifest](validation/gii-roundtrip-manifest.json).

The actual unchanged `gii.integrations.thai_quote.parse_weekly_csv` from `twongsi/global-investment-intelligence` revision `72b6305104347673c93c2dda154f2fb27c19c65a` consumed every exported series. This verifies compatibility with the existing weekly parser. It does not claim that the remote GII service, database, daily scanner or order system was changed.

Reproduce that check with a checkout of the inspected GII revision:

```bash
python integrations/gii/order_flow_bridge.py --input public/data/thai-snapshot.json --out gii-export --gii-root /path/to/global-investment-intelligence
```

## Scope that remains research-only

1. The Thai source is a pinned, unverified Yahoo adjusted-price proxy. It is not verified daily EOD, licensed live SET/mai data or a point-in-time history. Rechecking the source does not advance its pinned revision.
2. Read-only access to the existing GII Supabase tables could not be established. No database, role, scheduled scanner or production order settings were changed.
3. US/crypto outputs are participation heuristics with disclosed quality exclusions. Strength is a relative sample-dependent rank, not a probability of profit or a measurement of institutional net buying.
4. The paper engine's 23 regression cases verify modeled execution behavior, costs and state handling. No return, drawdown, Sharpe ratio or profitable backtest is asserted.
5. Hosted caches are transient and requests trigger refreshes. Provider availability from the deployed environment must be observed independently; errors preserve original observation times and never activate demo mode automatically.

Implementation details and remaining assumptions: [signal audit](SIGNAL_AUDIT.md), [paper execution](PAPER_TRADING_VALIDATION.md), and [Thai/GII integration](THAI_GII_INTEGRATION.md).
