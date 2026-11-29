[![make.fun · btc-race-4h-20261129-1500](https://make.fun/badge/btc-race-4h-20261129-1500.svg)](https://make.fun/bounty/btc-race-4h-20261129-1500)
[![rank](https://make.fun/badge/btc-race-4h-20261129-1500/KaiserHxZ/btc-scalp-race-4h/rank.svg)](https://make.fun/bounty/btc-race-4h-20261129-1500)
[![reward](https://make.fun/badge/btc-race-4h-20261129-1500/KaiserHxZ/btc-scalp-race-4h/reward.svg)](https://make.fun/bounty/btc-race-4h-20261129-1500)

# BTC scalp bot — 4-hour race on 1-minute cbBTC bars

An entry for the [BTC scalp race on 1-minute bars](https://make.fun/bounty/btc-race-4h-20261129-1500) bounty on make.fun: a deterministic Node 22 bot that trades Coinbase Wrapped BTC (cbBTC) against USDC, one closed 1-minute bar at a time, starting from 1,000 USDC of paper money. Simulation only — nothing is traded for real.

## Strategy

Two mechanisms, one position, no clock, no randomness, no network. Every decision is a pure function of the closed bars seen so far.

- **Pace churn.** The bot counts its fills over the trailing 240 bars and, when it falls behind a goal of 25, buys a $100 churn position — preferably on a shallow 3 bps dip below the 5-bar mean, immediately when the deficit is large. Churn exits take +20 bps, cut at −12 bps, or give up after 12 bars. The dip preference is what keeps churn cheap: buying local lows instead of arbitrary minutes.
- **Recovery ride.** When the close has recovered 70 bps from the 120-bar low and sits above its 30-bar EMA, buy an $800 core. While riding, add a $100 board on each new 20-bar high (spaced 4 bars apart, position capped at $950) and harvest $105 chunks into strength — each 10 bps rise above the last harvest (or add) sells one chunk, locking profit and adding fills without shrinking the core much. Sell everything on a 120 bps fall from the ride's peak or a 35 bps loss from average cost. Sheds under the EMA were tried and removed: they whipsawed, selling dips and re-adding at highs, for a $7.55 loss on the dev window.

Small $100 churn fills keep each fill's pool impact near 1.6 bps, so a $100 round trip costs about 15 bps in fees, slippage and impact, instead of the roughly 43 bps a full-size $1,000 round trip pays at this pool's depth. That is what makes frequent trading survivable at all on 1-minute bars, where the average absolute 1-bar move on the dev window is only about 2.4 bps.

## Measured dev-window numbers

Graded locally with the kit (`grade-local --driver process --worktree`, the kit's own dev window of 1,440 one-minute bars). These are the bot's real local-grade numbers, not a backtest estimate:

- **Net PnL: +$7.091794 USDC** (7,091,794 micro-USDC) — above $0, so it passes the dev gate.
- **Trades: 144** (fees paid: $6.324137 USDC).
- **Maximum drawdown: 1.10%** (0.010979669) — far below the 25% guardrail cap.
- **Return: +0.71%**, Sharpe (per bar): 0.02.
- **Rolling 240-bar trade counts** (same bars and fill rules, replayed locally; totals cross-checked against the grade above to within $0.0001): **minimum 20, median 24, 10th percentile 22, maximum 27** — every 240-bar stretch of the dev window clears the race window's 20-trade bar.

Honest limit: the worst rolling stretch sits at exactly 20 trades, with no buffer beyond the bar, and the dev profit is concentrated in the final trend stretch (the last 240 bars), where the ride does most of its work. The race window is unseen, so whether it holds 20 trades there depends on how it actually trades minute by minute — the pace rule forces fills whenever the trailing count slips, which is the best guarantee a bot that cannot see the future can give. Earlier variants make the tradeoff concrete: the previous dip+ride bot earned +$6.53 with only 30 trades (about 5 per 240 bars on average), and pure forced-churn variants lost money; this version keeps the profit and buys the trade count with dip-timed churn and harvest fills.

## Run

```sh
node main.ts
```

The bot speaks `agent-fun/bars-replay/v1` (newline-delimited JSON on stdin/stdout) through the kit SDK shim copied byte-for-byte into `vendor/makefun-bars.ts`. It uses the standard library only and reads nothing outside this repository.

## Files

- `main.ts` — the bot (entrypoint).
- `vendor/makefun-bars.ts` — the kit's SDK shim, byte-for-byte.
- `LICENSE` — MIT.
- `.makefun/owner.json` — wallet claim file for the entry.
