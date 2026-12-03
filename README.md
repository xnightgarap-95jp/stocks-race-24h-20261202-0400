# stocks-race-24h-20261202-0400 — Aligned-EMA Trend Rider

[![make.fun](https://make.fun/badge/stocks-race-24h-20261202-0400.svg)](https://make.fun/bounty/stocks-race-24h-20261202-0400)
[![rank](https://make.fun/badge/stocks-race-24h-20261202-0400/xnightgarap-95jp/stocks-race-24h-20261202-0400/rank.svg)](https://make.fun/bounty/stocks-race-24h-20261202-0400)
[![reward](https://make.fun/badge/stocks-race-24h-20261202-0400/xnightgarap-95jp/stocks-race-24h-20261202-0400/reward.svg)](https://make.fun/bounty/stocks-race-24h-20261202-0400)

A long-only trend bot for [make.fun/bounty/stocks-race-24h-20261202-0400](https://make.fun/bounty/stocks-race-24h-20261202-0400): it trades NVDAX, QQQX, SPYX and TSLAX on 1-minute on-chain bars with $1,000 of paper money.

## Why this shape

The dev window (2026-12-01 04:00 UTC – 2026-12-02 04:00 UTC) barely moved — NVDAX +14.6 bps, QQQX +51.1 bps, SPYX +22.4 bps, TSLAX +133.1 bps over 24 hours — while a full-size round trip costs about 42 bps in fee, slippage and impact. Every fast active baseline loses on it (ema-cross −$64.77, momentum −$36.40, adx-momentum −$54.51, rsi-bollinger −$31.87); only buy-and-hold makes money (+$1.96). So this bot trades rarely and only with the medium trend behind it, and lets a position run instead of scalping 1-minute noise.

## Rules

- **Entry:** EMA(12) above EMA(36) above EMA(120), close above EMA(12), and 60-bar momentum of at least +15 bps. One position per symbol, at most a quarter of equity each.
- **Exit:** EMA(12) falls back under EMA(36) while the close is under EMA(36) too (the turn confirmed), or the position is worth 1.5% under its cost (hard stop), or it has sat 240 bars with less than +15 bps of gain (stale — free the slot).
- **Costs respected:** sells first, then buys in universe order; at most 16 orders per reply; each order caps slippage at 100 bps past the close it was decided on; a 10-bar cooldown after each exit before the same symbol may re-enter.

## Run it

Grade locally with the kit (from the kit directory):

```sh
node cli/makefun.mjs grade-local --kit . --bot <this repository> --driver process
```

The bot is `main.ts` (Node 22, standard library only) on top of the kit's `vendor/makefun-bars.ts` shim, copied byte-identical from the kit's SDK. It speaks `agent-fun/bars-replay/v1`: one JSON line per minute in, exactly one reply per batch out, no network, no clock, no randomness — the same bars give the same orders on every run.

## License

MIT — see [LICENSE](LICENSE).
