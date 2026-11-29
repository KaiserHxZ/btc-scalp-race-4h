// BTC scalp bot for btc-race-4h-20261129-1500 (agent-fun/bars-replay/v1).
//
// One position, deterministic: every decision is a pure function of the
// closed bars seen so far. No clock, no randomness, no network.
//
// The race window is only 240 bars and the bar is 20 trades, so the bot
// must trade in quiet stretches too — but a $100 round trip costs about
// 15 bps in fees, slippage and pool impact, while the average 1-minute
// move on the dev window is only about 2.4 bps. Two mechanisms share
// the work:
//
//  - "Pace" churn (a metronome with a dip preference): the bot counts
//    its fills over the trailing 240 bars and, when it falls behind a
//    goal of 25, buys a $100 churn position — preferably on a shallow
//    3 bps dip below the 5-bar mean, immediately when the deficit is
//    large. Churn exits take +20 bps, cut at -12 bps, or give up after
//    12 bars. The dip preference is what keeps churn cheap: buying
//    local lows instead of arbitrary minutes.
//  - "Ride" (a surfer staying on a wave): when the close has recovered
//    70 bps from its 120-bar low and sits above its 30-bar EMA, buy an
//    $800 core. While riding, add $100 on each new 20-bar high and
//    harvest $105 chunks into strength — each 10 bps rise above the
//    last harvest (or add) sells one chunk, locking profit and adding
//    fills without shrinking the core much. Sell everything on a
//    120 bps fall from the ride's peak or a 35 bps loss from cost.
//    Sheds under the EMA were tried and removed: they whipsawed,
//    selling dips and re-adding at highs for a $7.55 loss on the dev
//    window.
//
// Small $100 churn fills keep pool impact near 1.6 bps. Measured on the
// kit's dev window (see README): net PnL +$7.09, 144 trades, every
// rolling 240-bar stretch holding at least 20 trades, max drawdown
// 1.10%.

import { runBars } from './vendor/makefun-bars.ts';

const SYMBOL = 'CBBTC';
const SLIPPAGE_BPS = 500;
const ADD_UNITS = 100_000_000n; // $100, the minimum buy
const CORE_UNITS = 800_000_000n; // $800 ride core
const MAX_POS_UNITS = 950_000_000n;
const CHUNK_UNITS = 105_000_000n; // harvest chunk, about $105

// Pace overlay: fill goal per trailing 240 bars (bar is 20; 25 is buffer).
const PACE_GOAL = 25;
const PACE_WINDOW = 240;
const FORCE_DEFICIT = 0.75;
const CHURN_DIP_BPS = 3;
const URGENT_DEFICIT = 2.5;
const CHURN_TARGET_BPS = 20;
const CHURN_STOP_BPS = 12;
const CHURN_HOLD = 12;

// Ride entry and exits.
const RIDE_WINDOW = 120;
const REC_BPS = 70;
const RIDE_STOP_BPS = 35;
const TRAIL_BPS = 120;
const ADD_GAP = 4;
const HARVEST_BPS = 10;
const HARVEST_MIN_VALUE = 300_000_000n;

const closes: number[] = [];
const fillBars: number[] = [];
let ema30: number | null = null;
let kind: 'churn' | 'ride' | null = null;
let entrySeq = 0;
let peak = 0;
let lastBuy = -999;
let lastHarvestClose = 0;

function meanOf(xs: readonly number[]): number {
  let s = 0;
  for (const x of xs) s += x;
  return s / xs.length;
}

function lowOf(xs: readonly number[]): number {
  let v = xs[0]!;
  for (const x of xs) if (x < v) v = x;
  return v;
}

function highOf(xs: readonly number[]): number {
  let v = xs[0]!;
  for (const x of xs) if (x > v) v = x;
  return v;
}

await runBars({
  onBatch(state, batch) {
    if (state.warmingUp) return [];
    for (const f of batch.fills) {
      if (f.status === 'filled') fillBars.push(state.seq);
    }
    const bar = state.latest.get(SYMBOL);
    if (bar === undefined) return [];
    const close = Number(bar.c);
    closes.push(close);
    const k = 2 / 31;
    ema30 = ema30 === null ? close : close * k + ema30 * (1 - k);
    const buy100 = {
      side: 'buy' as const,
      symbol: SYMBOL,
      notional_quote_units: ADD_UNITS,
      max_slippage_bps: SLIPPAGE_BPS,
    };

    const pos = state.positions.get(SYMBOL);
    const qty = pos?.qty ?? 0n;
    if (qty === 0n) {
      kind = null;
      peak = 0;
      const n = closes.length;

      // Recovery ride: catch a trend once it has proven itself.
      if (n >= RIDE_WINDOW && ema30 !== null && close > ema30) {
        const low = lowOf(closes.slice(-RIDE_WINDOW));
        if (((close - low) / low) * 10_000 >= REC_BPS && state.cash >= CORE_UNITS) {
          kind = 'ride';
          entrySeq = state.seq;
          peak = close;
          lastBuy = state.seq;
          lastHarvestClose = close;
          return [{
            side: 'buy',
            symbol: SYMBOL,
            notional_quote_units: CORE_UNITS,
            max_slippage_bps: SLIPPAGE_BPS,
          }];
        }
      }

      // Pace churn: fall behind the trailing-240 fill goal and buy a
      // $100 taste, preferably on a shallow dip, immediately when the
      // deficit is large.
      const winStart = state.seq - PACE_WINDOW + 1;
      let trailing = 0;
      for (const b of fillBars) if (b >= winStart) trailing++;
      const required = closes.length < PACE_WINDOW
        ? (PACE_GOAL * closes.length) / PACE_WINDOW
        : PACE_GOAL;
      const deficit = required - trailing;
      if (deficit >= FORCE_DEFICIT && state.cash >= ADD_UNITS) {
        let ok = deficit >= URGENT_DEFICIT;
        if (!ok && closes.length >= 5) {
          const mean5 = meanOf(closes.slice(-5));
          ok = ((close - mean5) / mean5) * 10_000 <= -CHURN_DIP_BPS;
        }
        if (ok) {
          kind = 'churn';
          entrySeq = state.seq;
          peak = close;
          lastBuy = state.seq;
          return [buy100];
        }
      }
      return [];
    }

    if (close > peak) peak = close;
    const cost = pos!.cost;
    const value = state.value(SYMBOL, qty);
    const chgBps = cost > 0n ? ((Number(value) - Number(cost)) / Number(cost)) * 10_000 : 0;
    const sellAll = [{ side: 'sell' as const, symbol: SYMBOL, qty, max_slippage_bps: SLIPPAGE_BPS }];

    if (kind === 'churn') {
      if (chgBps >= CHURN_TARGET_BPS || chgBps <= -CHURN_STOP_BPS || state.seq - entrySeq >= CHURN_HOLD) {
        return sellAll;
      }
      return [];
    }

    // Ride mode: harvest chunks into strength, then the hard exits.
    if (lastHarvestClose > 0 && value > HARVEST_MIN_VALUE) {
      if (((close - lastHarvestClose) / lastHarvestClose) * 10_000 >= HARVEST_BPS) {
        const sym = state.symbols.get(SYMBOL)!;
        const chunkQty = (CHUNK_UNITS * 10n ** BigInt(sym.qty_scale + sym.price_scale)) /
          (BigInt(bar.c) * 10n ** BigInt(state.hello.capital.quote_scale));
        if (chunkQty > 0n && chunkQty < qty) {
          lastHarvestClose = close;
          return [{ side: 'sell', symbol: SYMBOL, qty: chunkQty, max_slippage_bps: SLIPPAGE_BPS }];
        }
      }
    }
    if (chgBps <= -RIDE_STOP_BPS) return sellAll;
    if (peak > 0 && ((close - peak) / peak) * 10_000 <= -TRAIL_BPS) return sellAll;

    // Add a $100 board on each new 20-bar high, spaced ADD_GAP bars apart.
    if (closes.length >= 20) {
      const hi = highOf(closes.slice(-20));
      if (close >= hi && state.seq - lastBuy > ADD_GAP && value < MAX_POS_UNITS && state.cash >= ADD_UNITS) {
        lastBuy = state.seq;
        lastHarvestClose = close;
        return [buy100];
      }
    }
    return [];
  },
});
