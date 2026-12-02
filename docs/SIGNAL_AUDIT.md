# Signal and data reliability audit

Audit date: 2 December 2026 (Asia/Bangkok). Reviewed upstream commit: `d17ef6063d953df594d4399c926395cb2ae7a9e4`.

## Scope and interpretation

This audit covers the implemented US/crypto signal calculations, exchange refresh behavior, and deterministic regression tests. It does not establish profitability, causal institutional fund flows, or a probability that a trade will succeed. The accompanying SET/mai/GII work uses its own data contract and must retain its own provenance and validation status.

The existing model remains a set of explicit heuristics:

- Crypto build-up combines price direction with changes in perpetual open interest. Taker volume, when reported by the venue, is a separate participation measurement.
- US build-up combines price direction with volume relative to the same five-minute slots in prior sessions. Call/put volume is a session-level proxy and does not identify whether an option trade was initiated by a buyer or seller.
- Strength mixes move percentile (45%), participation percentile (35%), and the fraction of available checks passed (20%). It is a relative ranking within a board and side, not a calibrated probability.
- Option walls are concentrations of open interest. The volume-profile fallback allocates a candle's estimated traded value to its typical-price bin; it is not tick-by-tick volume at price or visible order-book depth.

## Findings and implemented corrections

| Finding in reviewed code | Correction | Regression coverage |
|---|---|---|
| A zero reference price returned a fabricated zero-percent change; nonfinite or invalid OHLCV could contaminate classification and profiles. | Invalid windows are excluded with a reason. Price, volume, OI, option OI, funding and taker inputs are checked. A bad source candle batch is rejected rather than silently repaired. | Invalid/zero/nonfinite prices and volumes, unusable option levels and overflow in profiles. |
| OI lookup fell forward to the first observation after a missing baseline and used the final OI observation even when it was after the requested snapshot. | OI comes only from valid observations at/before each endpoint, within the freshness policy. Future-dated option snapshots and OI dollar amounts are also withheld. | Future OI, missing starting OI, stale OI, unsorted OI, future candles and future option walls. |
| A newly listed asset or missing bars could be compared as though it covered the full selected intraday window. | Intraday windows require a usable starting reference and contiguous five-minute bars. Exclusions are recorded. Day returns may still use a valid previous close, with an incomplete-session warning and no RVOL confirmation. | Short histories, internal gaps, invalid prior close and freshness exclusions. |
| The US 15-minute board's supposedly shorter confirmation was the previous hour. Very small same-sign changes counted as directional confirmation. | The 15-minute view now confirms against five minutes. Each confirmation must exceed that confirmation window's existing/modelled directional floor. Rangebound assets do not receive directional check passes. | A 15-minute increase with a five-minute reversal; sub-threshold same-sign movement. |
| Session-total call/put volume could confirm a 15-minute/hour signal, and fetched option time was not retained in the market contract. | Session-total option volume only contributes to the day view. Confirmation requires a timestamp in the current session, no later than the snapshot, and within 15 minutes. The board median uses only timestamp-eligible observations. Ratios may remain informational context on intraday views. | Intraday mismatch; missing, old and future timestamps; invalid ratios and insufficient usable median population. |
| Taker coverage was assessed mainly by number of bars, allowing the missing-volume bars to contain most of the trading. | Taker observations must cover at least 80% of both bars and volume. A taker buy value outside `[0, total volume]` is unavailable. | A high-volume bar without taker data; impossible taker buy volume. |
| Missing/zero expected-volume slots reduced the RVOL denominator without matching the numerator. | A missing or nonpositive slot baseline makes that window's RVOL unavailable. | Zero and nonfinite slot baselines. |
| Each crypto adapter returned cached assets on request failure and advanced market `asOf` regardless; a wholly failed refresh could appear fresh. | All three adapters reject empty, corrupt, future or stale quote batches. A wholly failed refresh throws and leaves the prior snapshot untouched. Partial refreshes retain old series and report how many assets refreshed. | All-failed and stale-HTTP-success replies for Binance, Bybit and Gate; partial success; empty universe and corrupt quote replies. |
| The server could continue presenting a failed crypto refresh as live and clear its error state. | The engine keeps the successful observation time, marks the retained snapshot non-live, records the error, and restores ready/live state on successful recovery. | Deterministic failure/recovery and partial-warning tests. |
| Mocked crypto tests used a fixed November date but the real clock, so fixed option expiries failed after they expired. | Mocked venue tests now freeze the clock to the same date as their fixtures and restore it afterward. Production expiry filtering is unchanged. | Existing Deribit-wall assertions continue to pass with an internally consistent clock. |

Primary implementation evidence: [`flow.ts`](../src/model/flow.ts), [`quality.ts`](../src/data/quality.ts), [`crypto.ts`](../src/data/crypto.ts), [`engine.ts`](../server/crypto/engine.ts), and the timestamp contract in [`types.ts`](../src/data/types.ts)/[`assemble.ts`](../server/us/assemble.ts).

## Quality contract

`Flow.quality` contains:

```ts
{
  excluded: Array<{ symbol: string; reason: string }>;
  priceLagLimitMs: number;
  interpretation: 'heuristic-not-probability';
}
```

Each included `FlowAsset.quality` contains:

```ts
{
  priceAsOf: number;
  priceLagMs: number;
  windowComplete: boolean;
  warnings: string[];
}
```

`priceAsOf` is derived coverage of the latest five-minute candle, capped at the supplied market snapshot time. It is not an exact exchange tick timestamp. `priceLagMs` is measured against that supplied snapshot, so the calculation remains deterministic for a historical replay. A bot or live consumer must independently compare the board and observations with its wall clock and reject demo, stale or otherwise ineligible inputs.

The price/OI lag limit is currently ten minutes; the option-volume confirmation limit is fifteen minutes. These are explicit quality policies chosen to prevent incompatible observations from confirming one another. They have not been fitted or validated as profitable trading thresholds. `buildUp.fresh` retains its original meaning of new/heavier participation; it does not mean that the source is freshly observed.

## Verification

Focused test command:

```sh
npm test -- src/model/flow.test.ts src/model/reliability.test.ts src/data/crypto.test.ts server/crypto/engine.test.ts
```

The new reliability cases are deterministic, use synthetic observations or mocked venue responses, and exercise failure modes that previously produced misleading signals. They do not call live exchanges or establish live data availability. The original model/venue tests remain part of the command.

Recorded focused result: **4 test files passed, 54 tests passed**. The repository also passed `npm run typecheck` after the parallel integration files were available. Full integration/build/deployment checks are recorded separately by the integration task.

Regression files: [`reliability.test.ts`](../src/model/reliability.test.ts), [`crypto.test.ts`](../src/data/crypto.test.ts), [`engine.test.ts`](../server/crypto/engine.test.ts), with the existing [`flow.test.ts`](../src/model/flow.test.ts).

## Remaining empirical and operational gaps

1. **No validated trading edge.** A historical, point-in-time evaluation is still needed, with train/tune/holdout separation, delistings and changing universes, transaction costs, slippage, execution latency, and benchmarks. Passing unit tests verifies these defined behaviors; it does not verify returns or drawdowns.
2. **Incomplete observation timestamps.** Cboe `asOf` currently records collection time carried from the server, not a verified timestamp of every underlying option trade. Daily OI, session volume and price bars do not have the same update frequency. Funding and OI dollar values may have different collection times. Avoid describing all fields as simultaneous real-time observations.
3. **Partially forming candles.** These are identified in asset warnings. Price, volume and OI may still evolve before the bar closes, and comparison with a complete historical slot can understate current-slot relative volume. A strategy requiring closed bars must apply that eligibility rule explicitly.
4. **Feed coverage and substitutions.** The crypto loader selects one venue and falls back if necessary; it does not aggregate liquidity across venues. Its known-coin filter and current turnover-selected universe can create coverage/selection bias in historical use.
5. **Sample-dependent ranks.** Strength and cross-sectional checks depend on which assets have usable observations. An outage or a small universe can change rankings without a corresponding change in economic conditions. Missing checks remain unavailable rather than being fabricated, and minimum coverage requirements belong in downstream eligibility rules.
6. **Provider/calendar and runtime validation.** Live provider availability, licensing/terms, holiday/half-day behavior, production timeouts and cache semantics must be validated for the deployed runtime. The focused tests use mocks and do not substitute for those checks.

These corrections make the implemented readings more defensible as research inputs. Promotion to a trading system remains conditional on source integrity, operational verification and independent empirical validation.
