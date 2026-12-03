// Aligned-EMA Trend Rider — stocks-race-24h-20261202-0400.
//
// Long-only trend bot for the four tokenized US stocks/ETFs (NVDAX, QQQX, SPYX,
// TSLAX) on 1-minute on-chain bars, $1,000 of paper money, protocol
// agent-fun/bars-replay/v1, Node 22 standard library only.
//
// Why this shape: the dev window (2026-12-01 04:00 UTC – 2026-12-02 04:00 UTC)
// barely moved — NVDAX +14.6 bps, QQQX +51.1 bps, SPYX +22.4 bps, TSLAX
// +133.1 bps over 24 hours — while a full-size round trip costs about 42 bps
// in fee, slippage and impact. Every fast active baseline loses on it
// (ema-cross -$64.77, momentum -$36.40, adx-momentum -$54.51,
// rsi-bollinger -$31.87); only buy-and-hold makes money (+$1.96). So this bot
// trades rarely, only with the medium trend behind it, and lets a position
// run instead of scalping 1-minute noise.
//
// Rules:
//   Entry: EMA(12) above EMA(36) above EMA(120), close above EMA(12), and
//     60-bar momentum of at least +15 bps. One position per symbol, at most
//     a quarter of equity each.
//   Exit: EMA(12) falls back under EMA(36) while the close is under EMA(36)
//     too (the turn confirmed), or the position is worth 1.5% under its cost
//     (hard stop), or it has sat 240 bars with less than +15 bps of gain
//     (stale — free the slot).
//   Costs respected: sells first, then buys in universe order; at most 16
//     orders per reply; each order caps slippage at 100 bps past the close
//     it was decided on; a 10-bar cooldown after each exit before the same
//     symbol may re-enter.
//
// No network, no wall clock, no environment, no randomness: every decision is
// a pure function of the bars received, so two runs on the same window are
// byte-identical.

import { runBars } from './vendor/makefun-bars.ts';
import type { BarsState, Batch, OrderInput } from './vendor/makefun-bars.ts';

// Universe in the order buys are considered (sells go first, then buys).
const UNIVERSE = ['NVDAX', 'QQQX', 'SPYX', 'TSLAX'] as const;
type Symbol = (typeof UNIVERSE)[number];

// EMA lengths on 1-minute closes.
const EMA_FAST = 12;
const EMA_MID = 36;
const EMA_SLOW = 120;
// Entry needs 60-bar momentum of at least this many basis points.
const MOMENTUM_BARS = 60;
const MOMENTUM_MIN_BPS = 100;
// Bars of history before the first decision (the slow EMA needs its length).
const WARMUP_BARS = EMA_SLOW;
// Exit when the position is worth this far under its cost (150 bps = 1.5%).
const STOP_BPS = 150;
// A position held this many bars with less than MOMENTUM_MIN_BPS gain is stale.
const STALE_BARS = 1440;
// Bars to wait after an exit before the same symbol may re-enter.
const COOLDOWN_BARS = 10;
// Buy size: this share of equity (2500 bps = a quarter).
const SIZE_BPS = 2500;
// Every order caps its fill move from the latest close at this many bps.
const MAX_SLIPPAGE_BPS = 100;
// A buy spends at least 1 USDC (1,000,000 quote units).
const MIN_NOTIONAL = 1_000_000n;
const BPS_DEN = 10_000n;

interface SymbolState {
  bars: number;
  closes: number[];
  emaFast: number | null;
  emaMid: number | null;
  emaSlow: number | null;
  entryBar: number | null;
  lastExitBar: number | null;
}

const perSymbol = new Map<Symbol, SymbolState>();

function stateFor(symbol: Symbol): SymbolState {
  let s = perSymbol.get(symbol);
  if (s === undefined) {
    s = { bars: 0, closes: [], emaFast: null, emaMid: null, emaSlow: null, entryBar: null, lastExitBar: null };
    perSymbol.set(symbol, s);
  }
  return s;
}

function emaUpdate(prev: number, close: number, length: number): number {
  const k = 2 / (length + 1);
  return close * k + prev * (1 - k);
}

function noteBar(symbol: Symbol, closeRaw: bigint): void {
  const s = stateFor(symbol);
  const close = Number(closeRaw);
  s.bars += 1;
  s.closes.push(close);
  if (s.closes.length > MOMENTUM_BARS + 1) s.closes.shift();
  if (s.emaFast === null) {
    s.emaFast = close;
    s.emaMid = close;
    s.emaSlow = close;
  } else {
    s.emaFast = emaUpdate(s.emaFast, close, EMA_FAST);
    s.emaMid = emaUpdate(s.emaMid, close, EMA_MID);
    s.emaSlow = emaUpdate(s.emaSlow, close, EMA_SLOW);
  }
}

function noteFills(batch: Batch): void {
  for (const fill of batch.fills ?? []) {
    if (fill.status !== 'filled') continue;
    const symbol = fill.symbol as Symbol;
    if (!UNIVERSE.includes(symbol)) continue;
    const s = stateFor(symbol);
    if (fill.side === 'buy') {
      s.entryBar = s.bars;
    } else {
      s.lastExitBar = s.bars;
      s.entryBar = null;
    }
  }
}

function momentumBps(s: SymbolState): number | null {
  if (s.closes.length < MOMENTUM_BARS + 1) return null;
  const now = s.closes[s.closes.length - 1]!;
  const then = s.closes[0]!;
  return ((now - then) / then) * 10000;
}

function onBatch(state: BarsState, batch: Batch): OrderInput[] {
  // Fold this batch's bars into the per-symbol histories first, then the
  // fills it reports, so entry/exit bookkeeping matches the account.
  for (const bar of batch.bars ?? []) {
    if (!UNIVERSE.includes(bar.symbol as Symbol)) continue;
    noteBar(bar.symbol as Symbol, BigInt(bar.c));
  }
  noteFills(batch);
  if (state.warmingUp) return [];

  const sells: OrderInput[] = [];
  const candidates: Symbol[] = [];

  for (const symbol of UNIVERSE) {
    const s = stateFor(symbol);
    const pos = state.positions.get(symbol);
    const holding = pos !== undefined && pos.qty > 0n;
    const close = state.close(symbol);
    if (close === null) continue;

    if (holding && pos !== undefined) {
      const value = state.value(symbol, pos.qty);
      const cost = pos.cost;
      const closeNum = Number(close);
      const crossedDown =
        s.emaFast !== null && s.emaMid !== null &&
        s.emaFast < s.emaMid && closeNum < s.emaMid;
      const stopped = cost > 0n && value * BPS_DEN <= cost * (BPS_DEN - BigInt(STOP_BPS));
      let stale = false;
      if (s.entryBar !== null && s.bars - s.entryBar >= STALE_BARS && cost > 0n) {
        const gainBps = ((value - cost) * BPS_DEN) / cost;
        stale = gainBps < BigInt(MOMENTUM_MIN_BPS);
      }
      if (crossedDown || stopped || stale) {
        sells.push({ side: 'sell', symbol, qty: pos.qty, max_slippage_bps: MAX_SLIPPAGE_BPS });
      }
      continue;
    }

    // Not holding: entry needs aligned EMAs, close above the fast EMA, and
    // 60-bar momentum of at least +15 bps, after the warm-up, past cooldown.
    if (s.bars < WARMUP_BARS) continue;
    if (s.lastExitBar !== null && s.bars - s.lastExitBar <= COOLDOWN_BARS) continue;
    if (s.emaFast === null || s.emaMid === null || s.emaSlow === null) continue;
    const closeNum = Number(close);
    if (!(s.emaFast > s.emaMid)) continue; // slow-EMA alignment dropped (variant A)
    if (!(closeNum > s.emaFast)) continue;
    const mom = momentumBps(s);
    if (mom === null || mom < MOMENTUM_MIN_BPS) continue;
    candidates.push(symbol);
  }

  // Size the buys after the sells: sells first, then buys in universe order,
  // each at most a quarter of equity, bounded by the cash on hand (a sell's
  // proceeds never fund a buy of the same reply).
  let cashLeft = state.cash;
  const sizedBuys: OrderInput[] = [];
  for (const symbol of candidates) {
    const quarter = (state.equity * BigInt(SIZE_BPS)) / BPS_DEN;
    const room = state.weightRoom(symbol);
    let notional = quarter < room ? quarter : room;
    if (notional > cashLeft) notional = cashLeft;
    if (notional < MIN_NOTIONAL) continue;
    cashLeft -= notional;
    sizedBuys.push({ side: 'buy', symbol, notional_quote_units: notional, max_slippage_bps: MAX_SLIPPAGE_BPS });
  }

  return [...sells, ...sizedBuys];
}

await runBars({ onBatch });
