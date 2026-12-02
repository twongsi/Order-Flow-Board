# GII Market Flow Board — v2.1

An evidence-labelled research dashboard for US equities, crypto perpetuals, and a separate SET/mai weekly research watchlist. This fork adds signal/data quality checks, a conservative paper execution example, a hosted Worker build, and an inspectable bridge to the existing GII weekly-data importer.

**Signals are participation heuristics. No validated probability of profit, institutional net-flow measurement, or production trading authorization is implied.** This repository places no real orders.

[Signal audit](docs/SIGNAL_AUDIT.md) · [Paper execution](docs/PAPER_TRADING_VALIDATION.md) · [SET/mai and GII](docs/THAI_GII_INTEGRATION.md) · [MIT license](LICENSE)

## Choose the runtime

| Feature | Hosted trial / `npm run dev` | Full local server / `npm start` |
| --- | --- | --- |
| US equities | Explicit 30-name cross-sector watchlist, including four ETFs; actual loaded coverage is disclosed | S&P 500 constituents, index ETFs, and configured additional names; unavailable inputs are excluded |
| Crypto perpetuals | Up to 10 supported active names from one available exchange | Configurable universe; default up to 80 names |
| US option walls | Unavailable; volume-based levels are used | Cboe delayed option data for configured names when available |
| SET/mai | Bundled weekly research snapshot and explicit source refresh | Same research contract and exports |
| Refresh | Requests trigger bounded loading and an in-memory cache; no background collection while the site is unused | Local engines refresh while the Node process runs |
| Execution | Research API and dashboard | Same API plus separately launched paper example; no real orders |

The hosted US/crypto loaders use a 45-request budget and a 30-second network deadline. Hosted breadth and rankings describe the loaded watchlist, not the whole S&P 500, SET, mai, or all crypto liquidity. Source failures are shown explicitly. A connection failure does **not** replace the board with invented prices; simulated US/crypto data requires an explicit demo action.

## Quick start

Requires **Node.js 22.12 or newer**. Python 3.10+ is needed only for the GII bridge; CI uses Python 3.12. Until this work is merged, select the development branch explicitly:

```bash
git clone --branch feature/gii-market-integration https://github.com/twongsi/Order-Flow-Board.git
cd Order-Flow-Board
npm ci
npm run dev
```

Open [http://localhost:5199](http://localhost:5199). Use `?m=us`, `?m=crypto`, or `?m=th` to select a market. The SET/mai page can display its bundled source snapshot without a live provider connection.

For the full local collection process:

```bash
npm start
```

For full local collection with development reload:

```bash
npm run dev:full
```

Stop the running process with `Ctrl+C`. `npm run demo` starts explicitly simulated US/crypto markets. Adding `?demo` to a US/crypto page also explicitly selects simulation; the status bar labels it.

### Commands

| Command | Purpose |
| --- | --- |
| `npm run dev` | Development UI with the bounded hosted data path |
| `npm run dev:full` | Development UI with the original full local collection engines |
| `npm start` | Build the browser UI and start the full local Node server |
| `npm run demo` | Explicit simulated US/crypto markets |
| `npm run build:local` | Typecheck and build browser assets in `dist/` |
| `npm run build` | Typecheck, build browser assets, and bundle the Worker at `dist/server/index.js` |
| `npm test` | Deterministic JavaScript/TypeScript regression tests |
| `npm run typecheck` | TypeScript checks only |
| `node scripts/smoke-worker.mjs` | Exercise the built Worker, static assets, Thai evidence and GII CSV routes; run after build |
| `npm run flow -- us --symbol AAPL` | Read an already running board through its local API |
| `npm run mcp` | Start the included stdio MCP adapter for a running board |
| `npm run paper-bot` | Run the US paper example against an already running API |
| `npm run paper-bot -- crypto` | Run the crypto paper example |
| `npm run update:sp500` | Update the built-in constituent list |

A build does not deploy a website. The Worker bundle embeds browser assets and the reviewed Thai snapshot. The tracked `.openai/hosting.json` is the Sites deployment manifest; publication is performed separately with the matching source commit and build artifact.

## What the readings mean

- **US participation:** price direction and relative volume against the same five-minute slots in preceding sessions. A session-total call/put-volume check is eligible only for the day view and must meet timestamp requirements.
- **Crypto participation:** price direction and changes in open interest, with taker volume where available. One exchange is selected; venue liquidity is not aggregated.
- **Confirmation:** participation, a shorter directional window, eligible options/taker observations, benchmark direction, and sector direction. Missing observations remain unavailable.
- **Strength:** 45% move percentile, 35% participation percentile, and 20% available checks passed. These are relative rankings within the current sample, not calibrated probabilities.
- **Levels:** option open-interest concentrations or an approximate candle-volume profile. They are not guaranteed support/resistance or tick-level order-book liquidity.

The audit fixes future-data look-ahead in OI, incomplete windows, invalid OHLCV, stale observations, inappropriate intraday option confirmation, biased relative-volume denominators, and crypto refreshes that could previously appear successful after all symbol requests failed. The 15-minute US view now checks the shorter five-minute window.

API output includes `quality.excluded` and per-symbol quality metadata, including `priceAsOf`, `priceLagMs`, `windowComplete`, and warnings. `priceAsOf` describes candle coverage, not a verified exchange tick time. **`buildUp.fresh` means participation, not timestamp freshness.** Consumers must also compare observations with their wall clock and check live/demo/error status. See the [signal audit](docs/SIGNAL_AUDIT.md) for formulas, policies, regression evidence, and remaining empirical work.

## SET/mai: a weekly research snapshot

The pinned source is [twongsi/thai-stock-quote](https://github.com/twongsi/thai-stock-quote/tree/7add6a2f8e75d19a53a8d3506607f9f968145492), revision `7add6a2f8e75d19a53a8d3506607f9f968145492`, published on 2 December 2026. It contains Yahoo adjusted-price proxies with **weekly** frequency and **Monday week-start** date labels.

The bundled intake requested 42 securities and accepted **38 securities: 31 SET and 7 mai, with 53 observations each and 2,014 observations total**. CPF, SCC, TRUE and BOL were rejected because their source CSVs contain inconsistent historical OHLC. Those failures remain visible rather than being silently repaired. The latest included week-start label is **30 November 2026**, incomplete at the pinned source revision.

The dashboard distinguishes raw close from the adjusted-close change calculation. It withholds relative-volume comparisons for incomplete periods. Retrieval time and source publication time are retained separately from price observation time; the latter remains unverified. Opening a saved Wednesday snapshot next Monday does not turn it into a completed weekly bar.

The source-refresh button rechecks the **same pinned revision**. It does not advance to a newer commit or turn this into a daily/live feed. Updating the revision is an explicit, evidence-preserving change. The research contract keeps `productionEnabled`, `pointInTimeEligible`, and `ordersEnabled` false. Details, source links, rejected rows and calendar boundaries are in [SET/mai and GII integration](docs/THAI_GII_INTEGRATION.md).

### Export to the existing GII parser

Use the downloaded evidence JSON or the bundled snapshot:

```bash
python integrations/gii/order_flow_bridge.py --input public/data/thai-snapshot.json --out gii-export --gii-root /path/to/global-investment-intelligence
```

Or read a running local board:

```bash
python integrations/gii/order_flow_bridge.py --url http://localhost:5199/api/thai --out gii-export --gii-root /path/to/global-investment-intelligence
```

The bridge validates the research gates, exports one weekly CSV per symbol, records original-source and exported-file hashes separately, and invokes GII's actual `gii.integrations.thai_quote.parse_weekly_csv` when `--gii-root` is supplied. Omitting that option validates the bridge schema only. The implementation's documented round trip passed the inspected GII parser for all 38 accepted series; this does not activate GII's daily scanner.

## Read-only API

The running server and hosted Worker expose these routes:

| Route | Result |
| --- | --- |
| `GET /api` | US/crypto API routes and parameters |
| `GET /api/health` | Loading, source mode and latest successful refresh status |
| `GET /api/market/us` | Raw US observations plus status |
| `GET /api/flow/us?side=bullish&minChecks=4&limit=10` | Filtered heuristic readings and quality metadata |
| `GET /api/flow/us/AAPL` | One symbol with five-minute candles |
| `GET /api/flow/crypto?window=4h` | Crypto readings for a supported window |
| `GET /api/flow/us?format=text` | Plain-text research brief |
| `GET /api/thai` | Current assessment of the saved/pinned Thai research snapshot |
| `GET /api/thai?refresh=1` | Recheck the pinned source; preserve explicit failures |
| `GET /api/gii/export?format=json` | Thai evidence JSON |
| `GET /api/gii/export?symbol=BCP` | GII-compatible weekly CSV |
| `GET /api/gii/status` | Research integration status and disabled production gates |

Copy for AI includes source/quality context. The included MCP adapter provides `get_market_board`, `find_setups`, `get_symbol`, and `get_status` for US/crypto through the same running API. `FLOW_URL` changes the API base URL for CLI/MCP/paper clients. A hosted Site may require owner authentication; a plain external script does not inherit a browser session.

## Conservative paper execution

The example creates a pending signal, enters on the next five-minute bar after signal creation, and evaluates post-entry observations. Stops use adverse gap prices; ambiguous stop-and-target bars use stop first. Missing completed bars produce a clearly flagged pessimistic assumption. It rejects simulated/stale/invalid data and persists state on session close and errors.

Default simulation assumptions are **$10,000 initial equity**, up to **$100 and 1% equity planned risk**, **20% position notional**, **100% gross notional**, and **five open/pending positions**. Fees and adverse slippage are each **5 basis points per side**. These values are configurable assumptions, not broker quotations. Gaps can exceed planned stop risk.

State lives in `paper-state-us.json` or `paper-state-crypto.json`; ledgers are `paper-trades-us.csv` and `paper-trades-crypto.csv`. Run one instance per market/state directory. Older state is not silently mixed with the new execution model. The [paper validation document](docs/PAPER_TRADING_VALIDATION.md) lists every setting and remaining omissions, including funding/borrow costs, lot sizes and market impact.

## Validation and limitations

```bash
npm ci
npm test
python -m unittest discover -s integrations/gii -p "test_*.py" -v
npm run build
node scripts/smoke-worker.mjs
```

CI runs these checks on Linux and Windows with Node 22/24 and Python 3.12. It does not deploy or schedule collection. Tests use synthetic fixtures/mocked provider responses; the Worker smoke check uses the bundled evidence and does not establish live provider availability.

Public sources can be delayed, unavailable or revised. Hosted caches are transient and request-driven. Historical point-in-time universes, independent price verification, full execution costs and out-of-sample strategy performance remain separate validation requirements. Passing tests verifies specified code behavior and schemas; it does not establish returns, drawdowns, or a reliable trading edge.

## Configuration and layout

For the full local server, copy `flow.config.example.json` to `flow.config.json`. Defaults bind to `127.0.0.1:5199`, refresh US data every three minutes, fetch Cboe options for up to 100 names, and refresh up to 80 crypto names every minute. Hosted limits are implemented separately in `server/hosted-market.ts`.

```text
src/model/          audited US/crypto calculations and export views
src/data/           source adapters, validation, and explicit demo data
src/integrations/   Thai weekly contract and Bangkok calendar helpers
src/ui/             market boards and Thai evidence interface
server/             Node API, bounded hosted loaders, and Worker entry point
public/data/        pinned Thai research evidence
integrations/gii/   Python bridge and regression tests
examples/           paper execution example and tests
scripts/            CLI, source snapshot import, and Worker build/smoke checks
docs/               audits, assumptions, source provenance, and integration evidence
```

## Credits and license

This is a fork of [Global Order Flow by Roan Maverick](https://github.com/roan-maverick/Order-Flow-Board). Its original board design and reading method credit [Order Flow by Mr. Chartist](https://github.com/MrChartist/order-flow), including build-up quadrants, confirmation checks and the 45/35/20 strength mix. This fork adds the audit corrections, hosted research path, conservative paper example and Thai/GII integration described above.

The upstream copyright and [MIT license](LICENSE) are retained. Market-data provider terms are separate from the code license.
