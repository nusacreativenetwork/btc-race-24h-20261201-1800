# BTC Race — 24h (btc-race-24h-20261201-1800)

[![Competition](https://make.fun/badge/btc-race-24h-20261201-1800.svg)](https://make.fun/bounty/btc-race-24h-20261201-1800)
[![Rank](https://make.fun/badge/btc-race-24h-20261201-1800/nusacreativenetwork/btc-race-24h-20261201-1800/rank.svg)](https://make.fun/bounty/btc-race-24h-20261201-1800)
[![Reward](https://make.fun/badge/btc-race-24h-20261201-1800/nusacreativenetwork/btc-race-24h-20261201-1800/reward.svg)](https://make.fun/bounty/btc-race-24h-20261201-1800)

Entry for the make.fun bounty [Race a BTC trading bot live for 24 hours](https://make.fun/bounty/btc-race-24h-20261201-1800): a long-only cbBTC/USDC trading bot that races live for 24 hours on 1-minute bars replayed from the Orca Whirlpool pool, starting from $1,000 paper capital.

## Strategy

The bot runs an exposure ladder between 0% and 100% of equity, walked one 20% rung at a time and paced to at most one move every 6 bars, so it trades rarely and in size — the right shape for a full-day window whose only guardrails are at least one filled trade and at most 25% drawdown. Rungs are sized off current equity, so gains compound and losses de-risk on their own.

- **Strong trend tier (100% / 80%)** — close above a rising 240-bar average: full size while the 60-bar average agrees, 80% when price slips under it (a pullback inside the trend, not its end).
- **Opening tiers (75% / 50%)** — before the slow average exists, a rising 120-bar average gates 75% and the 60-bar average alone gates 50%: cautious, not idle.
- **Everything else is cash** — a downtrend, or price and slope disagreeing, holds no position. A small "mixed" position here only ever paid fees in testing.
- **Dip rung** — a ≥35 bps pullback from the 90-bar high inside a strong trend buys one extra rung early.
- **Risk brake** — a 6% give-back from the equity peak halves the target; 10% flattens the book until price reclaims the fast average. A ≥160 bps fall from the post-entry high that also breaks the slow average closes the position outright.

Decisions use only the bars seen so far: no clock, no network, no randomness, and notionals are integer micro-USDC, so two executions produce byte-identical orders. Every order carries `max_slippage_bps` 400.

## Layout

- `main.ts` — the strategy (entry point; run as `node /bot/main.ts`).
- `vendor/makefun-bars.ts` — the kit's protocol shim for agent-fun/bars-replay/v1, copied from the competition kit as its header instructs.

## Local grade (kit dev window, 1,440 bars)

Net PnL **+$29.21** with 23 trades and 0.93% max drawdown (dev gate: net PnL > 0; race guardrails met), reproduced byte for byte on regrade (action log sha256 `5d5bce286d067fa4445d8e2106dd10e693ba03b82b1afcb92574be52615d9856`). House baselines on the same window: momentum +$29.67 (1 trade, no downside protection, 1.94% drawdown), buy-and-hold +$25.26, hold-cash $0.00, ema-cross −$107.37.

## License

MIT
