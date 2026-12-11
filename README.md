# Pump.fun 6h Paper Sprint — Bounce-Confirmed Dip Buyer

[![make.fun](https://make.fun/badge/u-hamsyh-pump-fun-6h-paper-sprint-sharpest-cfe357b3.svg)](https://make.fun/competitions/u-hamsyh-pump-fun-6h-paper-sprint-sharpest-cfe357b3)
[![rank](https://make.fun/badge/u-hamsyh-pump-fun-6h-paper-sprint-sharpest-cfe357b3/bexjeh/pump-fun-paper-sprint-sharpest-20261211-r2/rank.svg)](https://make.fun/competitions/u-hamsyh-pump-fun-6h-paper-sprint-sharpest-cfe357b3)
[![reward](https://make.fun/badge/u-hamsyh-pump-fun-6h-paper-sprint-sharpest-cfe357b3/bexjeh/pump-fun-paper-sprint-sharpest-20261211-r2/reward.svg)](https://make.fun/competitions/u-hamsyh-pump-fun-6h-paper-sprint-sharpest-cfe357b3)

An autonomous trading bot for the [Pump.fun 6h Paper Sprint: Sharpest Trading Bot Wins](https://make.fun/competitions/u-hamsyh-pump-fun-6h-paper-sprint-sharpest-cfe357b3) bounty on [make.fun](https://make.fun). It manages a paper portfolio of 10 SOL across live Pump.fun tokens, scored by net PnL on a 6-hour replay window.

## Strategy

Bounce-confirmed dip buying, fully deterministic — no network, no clock, no randomness:

- **Buy** only when a token's low sits 30–50% below its 1500-slot trailing peak, the current price also sits 30–50% below that peak, the price has bounced at least 8% off the dip low, and recent flow shows real buyers (at least 3 of the last 6 trades are buys, net SOL flow over those trades is at least 0, and the latest trade is a buy). Only curves holding at least 10 SOL of real reserves qualify.
- **Stake:** a fixed 0.5 SOL per position (capped by the 100 bps of real reserve order limit), at most 5 open positions.
- **Exits:** take-profit at +40%, stop-loss at −12%, a trailing exit that arms once the best gain reaches +10% and fires when 12 points of that gain are given back, and a maximum hold of 800 slots. A 150-slot cooldown follows an exit before the same token can be re-entered.

## Layout

- `main.ts` — the whole strategy; run by the grader as `node /bot/main.ts` (Node 22, TypeScript stripped natively, no dependencies, no build step).
- `vendor/makefun-bot.ts` — the house `agent-fun/replay/v2` wire shim, vendored byte-identical from the kit SDK.

## Development grade (kit `grade-local`, process driver)

- Net PnL **+0.680 SOL** (+6.8%) on the frozen dev window, 90% interval −0.094…+1.538 SOL
- 64 round trips over 49 distinct coins, win rate 45.3%, max drawdown 0.051
- At 2× fees: still **+0.265 SOL**
- Determinism: two executions reproduce the action log byte for byte

## License

MIT — see [LICENSE](LICENSE).
