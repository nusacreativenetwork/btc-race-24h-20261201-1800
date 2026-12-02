// Petualang modal: a long-only cbBTC trend ladder for the 24-hour bars race.
//
// Design notes (written for this competition's shape, not the 4-hour one):
//   - The race window is a full day of 1-minute bars, so slow evidence is
//     affordable: a 240-bar slow average still leaves 1,200 bars to act on.
//     The only race guardrails are >= 1 filled trade and <= 25% drawdown,
//     so there is no reason to churn; the bot trades rarely and in size.
//   - Exposure is a ladder between 0 and 100% of equity. Two trend tiers set
//     the target: price above a rising slow average is the strong tier, and
//     a fast average confirms or weakens it. The ladder walks one rung per
//     bar toward the target, each rung sized off current equity, so gains
//     compound and losses de-risk automatically.
//   - A dip rung: inside a strong trend, a sharp pullback that stays above
//     the slow average buys one extra rung early instead of waiting for the
//     averages to agree again.
//   - A risk brake watches equity, not price: past a 6% give-back from the
//     equity peak the target halves; past 10% the bot goes flat and stays
//     out until price reclaims the fast average.
//   - Adjustments smaller than 12% of equity are skipped, so the ladder
//     never pays the ~26 bps round trip to move a sliver.
// All decisions use only the bars seen so far; notionals are integer
// micro-USDC; indicator math is plain Number arithmetic in a fixed order,
// so two executions on the same tape agree byte for byte.

import { runBars, type OrderInput } from './vendor/makefun-bars.ts';

const SYMBOL = 'CBBTC';
const SLIP_BPS = 400;

// Indicator windows, in bars.
const FAST_N = 60; // fast average: about an hour
const SLOW_N = 240; // slow average: about four hours
const SLOPE_N = 30; // bars over which an average's slope is measured
const HIGH_N = 90; // trailing-high window for the dip rung

// Ladder behaviour.
const RUNG_BPS = 2000; // one rung = 20% of equity
const MIN_MOVE_BPS = 2000; // ignore target gaps under a full rung of equity
const ACT_EVERY = 6; // bars between ladder moves (risk exits exempt, below)
const DIP_DROP_BPS = 35; // pullback from the trailing high that arms a dip buy
const BRAKE_SOFT_BPS = 600; // equity give-back that halves the target
const BRAKE_HARD_BPS = 1000; // equity give-back that flattens the book
const TRAIL_EXIT_BPS = 160; // fall from the post-entry high that forces an exit

const closes: number[] = []; // close of every bar so far, in price ticks
let peakEquity = 0n;
let highSinceEntry: number | null = null; // highest close since the position opened
let brakedHard = false;
let lastActBar = -1000; // bar index of the last ladder move

// Mean of closes[end-n+1 .. end]; null until n closes exist.
function mean(end: number, n: number): number | null {
  if (end + 1 < n) return null;
  let sum = 0;
  for (let i = end - n + 1; i <= end; i++) sum += closes[i]!;
  return sum / n;
}

// Slope of the n-bar mean over the last m bars, in bps of its earlier value.
function slopeBps(end: number, n: number, m: number): number | null {
  const now = mean(end, n);
  const then = mean(end - m, n);
  if (now === null || then === null || then === 0) return null;
  return ((now - then) / then) * 10_000;
}

function trailingHigh(end: number, n: number): number {
  let hi = 0;
  for (let i = Math.max(0, end - n + 1); i <= end; i++) if (closes[i]! > hi) hi = closes[i]!;
  return hi;
}

// Target exposure in bps of equity for the bar just closed.
function targetBps(end: number, price: number): number {
  const slow = mean(end, SLOW_N);
  const fast = mean(end, FAST_N);
  if (slow === null || fast === null) {
    // Not enough history for the slow tier. A two-hour average, once it
    // exists, gates a three-quarter position; before that the fast average
    // alone gates a half position. The opening hours stay cautious but
    // not idle.
    if (fast === null) return 0;
    const med = mean(end, 120);
    if (med !== null) {
      const ms = slopeBps(end, 120, SLOPE_N);
      if (ms !== null && price > med && ms > 0) return 7500;
    }
    const fs = slopeBps(end, FAST_N, SLOPE_N);
    return price > fast && fs !== null && fs > 0 ? 5000 : 0;
  }
  const slowSlope = slopeBps(end, SLOW_N, SLOPE_N);
  if (slowSlope === null) return 0;
  const aboveSlow = price > slow;
  if (aboveSlow && slowSlope > 1) {
    // Strong tier. Full size when the fast average agrees, less when price
    // has slipped under it (a pullback inside the trend, not its end).
    return price > fast ? 10_000 : 8000;
  }
  // Everything else is flat: a downtrend, or price and slope disagreeing.
  // A small "mixed" position here only ever paid fees in testing: the
  // evidence is either strong enough for the strong tier or it is noise.
  return 0;
}

await runBars({
  onBatch(state): OrderInput[] {
    if (state.warmingUp) return [];
    const bar = state.latest.get(SYMBOL);
    if (bar === undefined) return [];
    const priceTicks = Number(bar.c);
    closes.push(priceTicks);
    const end = closes.length - 1;

    if (state.equity > peakEquity) peakEquity = state.equity;

    const pos = state.positions.get(SYMBOL);
    const heldQty = pos?.qty ?? 0n;
    const heldValue = heldQty === 0n ? 0n : state.value(SYMBOL, heldQty);
    const equity = state.equity;
    if (equity <= 0n) return [];
    const heldBps = Number((heldValue * 10_000n) / equity);

    if (heldQty === 0n) highSinceEntry = null;
    else if (highSinceEntry === null || priceTicks > highSinceEntry) highSinceEntry = priceTicks;

    // --- decide the target -------------------------------------------------
    let target = targetBps(end, priceTicks);

    // Dip rung: a sharp pullback inside a strong trend earns one extra rung.
    if (target >= 6500 && heldBps < target) {
      const hi = trailingHigh(end, HIGH_N);
      if (hi > 0 && ((hi - priceTicks) / hi) * 10_000 >= DIP_DROP_BPS) {
        target = Math.min(10_000, target + RUNG_BPS);
      }
    }

    // Risk brake, on equity give-back from the peak.
    if (peakEquity > 0n) {
      const giveBack = Number(((peakEquity - equity) * 10_000n) / peakEquity);
      if (giveBack >= BRAKE_HARD_BPS) brakedHard = true;
      if (giveBack >= BRAKE_SOFT_BPS && target > 0) target = Math.floor(target / 2);
    }
    if (brakedHard) {
      const fast = mean(end, FAST_N);
      if (fast !== null && priceTicks > fast) brakedHard = false; // trend reclaimed
      else target = 0;
    }

    // Trailing exit: a deep fall from the post-entry high that also breaks
    // the slow average closes the position outright — a real trend break,
    // not a wobble around the fast average.
    let riskExit = false;
    if (heldQty > 0n && highSinceEntry !== null) {
      const slow = mean(end, SLOW_N);
      const fell = ((highSinceEntry - priceTicks) / highSinceEntry) * 10_000;
      if (fell >= TRAIL_EXIT_BPS && slow !== null && priceTicks < slow) {
        target = 0;
        riskExit = true;
      }
    }
    if (brakedHard && target === 0 && heldQty > 0n) riskExit = true;

    // --- walk one rung toward the target -----------------------------------
    const gap = target - heldBps;
    if (Math.abs(gap) < MIN_MOVE_BPS) return [];
    // Ladder moves are paced; risk exits are not.
    if (!riskExit && end - lastActBar < ACT_EVERY) return [];

    if (gap > 0) {
      // Buy one rung (or the whole gap, when it is under two rungs).
      const stepBps = Math.min(gap, RUNG_BPS);
      let notional = (equity * BigInt(stepBps)) / 10_000n;
      const room = state.weightRoom(SYMBOL);
      if (notional > room) notional = room;
      if (notional > state.cash) notional = state.cash;
      if (notional < BigInt(state.hello.fees.min_notional_quote_units)) return [];
      lastActBar = end;
      return [{ side: 'buy', symbol: SYMBOL, notional_quote_units: notional, max_slippage_bps: SLIP_BPS }];
    }

    // Sell: one rung of the position, or all of it when the target is flat
    // or the remaining gap is the whole position.
    if (target === 0 || gap <= -heldBps) {
      lastActBar = end;
      return [{ side: 'sell', symbol: SYMBOL, qty: heldQty, max_slippage_bps: SLIP_BPS }];
    }
    const sellBpsOfPosition = Math.min(RUNG_BPS, -gap);
    const qty = (heldQty * BigInt(sellBpsOfPosition)) / BigInt(Math.max(heldBps, 1));
    if (qty <= 0n) return [];
    lastActBar = end;
    return [{ side: 'sell', symbol: SYMBOL, qty, max_slippage_bps: SLIP_BPS }];
  },
});
