# Paper execution audit and validation

## Scope and result

The example remains a forward paper simulator with no brokerage connection or real-order capability. The execution model and deterministic regression suite were added to address concrete problems in the original example. Passing these tests establishes the specified behavior on fixtures. It does not establish predictive accuracy, profitability, a historical Sharpe ratio, or live execution performance.

No historical or forward investment return is reported in this change. The price paths used by the tests are explicitly constructed fixtures.

## Changes supported by regression tests

| Original behavior | Revised behavior |
| --- | --- |
| Entry at the price observed in the signal snapshot | Signal reserves capacity; entry uses the open of the next five-minute bar strictly after signal creation, when that bar becomes observable |
| Stops and targets evaluated from the next sampled quote | Complete post-entry OHLC bars are evaluated chronologically; incomplete bars may prove a stop breach, but cannot earn a target fill |
| Exact stop price even after a gap | Adverse opening gap or observed stop price is used, followed by adverse slippage |
| No documented resolution when both levels occur within a bar | Stop first, with `uncertain=true` and reason `ambiguous-bar-stop-first` |
| Unknown interval could still lead to a profitable target | Missing completed bars cause a pessimistic assumed-stop exit, labeled `missing-bar-assumed-stop` and `uncertain=true`; missing entry bars cancel pending orders |
| No explicit transaction costs | Configurable fees and adverse slippage on both sides; entry sizing includes expected stop fees and slippage |
| Position size based only on fixed dollar risk | Initial equity, equity-linked risk, maximum position notional, gross notional and combined open/pending count limits |
| Fresh participation could be mistaken for fresh data | Separate ready/live-source gate, demo/file rejection, absolute board timestamp and per-symbol candle/quality checks |
| US session-end return occurred before state persistence | Every round persists in `finally`, including session close and data errors |
| Independent CSV append could diverge from saved state after interruption | JSON state is canonical and atomically replaced; the CSV is rebuilt atomically from all saved closed positions |

## Default assumptions

These values are reproducible simulation settings, not a quote for any broker or exchange.

| Variable | Default | Meaning |
| --- | --- | --- |
| `INITIAL_EQUITY_USD` | 10,000 | Initial paper equity |
| `RISK_USD` | 100 | Maximum planned stop risk before an adverse gap |
| `RISK_FRACTION` | 0.01 | Planned risk also limited to 1% of marked equity |
| `MAX_POSITION_FRACTION` | 0.20 | Up to 20% of equity reserved for each position |
| `MAX_GROSS_FRACTION` | 1.00 | Up to 100% gross notional, counting pending reservations |
| `MAX_OPEN` | 5 | Combined pending and open positions |
| `FEE_BPS` | 5 | Fee per entry/exit: 0.05% of transaction notional |
| `SLIPPAGE_BPS` | 5 | Adverse price adjustment per entry/exit: 0.05% |
| `REWARD_TO_RISK` | 2 | Price target distance divided by stop distance, before fees |
| `MIN_CHECKS` | 4 | Required held checks; participation must also be present |
| `MAX_DATA_AGE_MINUTES` | 15 | Absolute maximum data age for accepting a snapshot |
| `EVERY_MINUTES` | 5 | Polling interval |

Inputs are finite and bounded. Gross notional above one times equity is rejected. Pending orders reserve capacity before later exits release it. Price gaps can exceed the planned risk budget; the code records that loss instead of clamping it to the budget.

## Run and inspect

Start the board with a functioning data API, then run `npm run paper-bot` for US equities or `npm run paper-bot -- crypto` for perpetuals. `FLOW_URL` selects an already running board API. Run only one instance per market/state directory.

The authoritative state is `paper-state-us.json` or `paper-state-crypto.json`. The ledger is `paper-trades-us.csv` or `paper-trades-crypto.csv`. It includes gross P&L, fees, net P&L, assumed fee/slippage basis points, execution reasons, and uncertainty flags. Costs are stored per signal and remain attached to its trade when settings change.

Version-1 state cannot be silently combined with this execution model. Preserve previous files under a different name before a new experiment. Invalid state is rejected instead of discarding existing positions. Changing the initial-equity setting requires a separate experiment.

Run the focused regression suite with:

```bash
npx vitest run examples/paper-engine.test.mjs
```

The suite covers feed/data rejection, future and stale timestamps, candle integrity, state validation, strictly subsequent entry bars, cancelled entry gaps, net stop-risk sizing, tight-stop notional limits, pending capacity, bullish and bearish gap/ambiguous bars, partial-bar behavior, fee accounting, closed-session persistence, and idempotent ledger reconstruction.

## Interpretation limits that remain

- Five-minute OHLC cannot identify the order of all intrabar trades. Stop-first and missing-path loss rules are deliberately pessimistic assumptions. Keep uncertainty flags when analyzing results; do not treat those exits as observed exchange fills.
- The model uses fractional quantities, constant basis-point slippage, and market-like exits. It does not model tick/lot sizes, queue position, liquidity impact, borrow availability/fees, funding payments, exchange fee tiers, corporate actions, taxes or currency conversion.
- Notional limits are checked when accepting a signal. Later market movements can change portfolio weights; this example does not rebalance exposures to force weights back to those limits.
- The API's requested history may become too short after downtime. Orders are cancelled or losses conservatively assumed when the subsequent returned history proves a gap; unavailable/stale feeds leave positions unresolved and pause new entries.
- Data freshness and complete model windows are necessary execution gates, not evidence of a valid trading edge. Historical out-of-sample tests and forward observation across market conditions remain separate work.
- Thai weekly/GII research snapshots are not accepted as paper execution markets by this script.
