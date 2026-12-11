// Dip buyer for the Pump.fun 6h paper sprint.
//
// The bot watches every bonding curve it sees and only steps in after a
// sharp fall has already turned: the price must sit well below its recent
// high, must have climbed back off the low that followed, and the latest
// trades must show buyers actually returning. Each stake is the same size,
// exits are fixed rules, and nothing here reads the clock, the environment,
// or any random source, so two runs decide exactly the same orders. Sells
// are decided before buys in every batch, so a freed slot is never spent
// on the same coin in the same breath it was just left.
//
// Run by the grader as `node /bot/main.ts`; the wire shim lives beside it
// in vendor/makefun-bot.ts.

import {
  LAMPORTS_PER_SOL,
  runBot,
  type Batch,
  type BotState,
  type OrderInput,
} from "./vendor/makefun-bot.ts";

const SOL = LAMPORTS_PER_SOL;
const STAKE_LAMPORTS = SOL / 2n;
const MIN_REAL_SOL = 10n * SOL;
const PEAK_WINDOW_SLOTS = 1500;
const DIP_FLOOR = 0.5;
const DIP_CEILING = 0.7;
const BOUNCE_FACTOR = 1.06;
const FLOW_WINDOW = 6;
const FLOW_MIN_BUYS = 3;
const TAKE_PROFIT_GAIN = 0.4;
const STOP_LOSS_GAIN = -0.12;
const TRAIL_ARM_FACTOR = 1.1;
const TRAIL_DROP_FACTOR = 0.88;
const MAX_HOLD_SLOTS = 1200;
const COOLDOWN_SLOTS = 300;
const SLIPPAGE_BPS = 10_000;

interface PriceSample {
  slot: number;
  price: number;
}

interface FlowTrade {
  buy: boolean;
  sol: number;
}

interface OpenTrade {
  entryPrice: number;
  entrySlot: number;
  bestPrice: number;
  bestGain: number;
}

const samples = new Map<string, PriceSample[]>();
const flows = new Map<string, FlowTrade[]>();
const openTrades = new Map<string, OpenTrade>();
const lastExitSlot = new Map<string, number>();

function curvePrice(state: BotState, mint: string): number | null {
  const curve = state.curves.get(mint);
  if (curve === undefined) return null;
  if (curve.virtual_token_reserves <= 0n) return null;
  if (curve.virtual_quote_reserves <= 0n) return null;
  return Number(curve.virtual_quote_reserves) / Number(curve.virtual_token_reserves);
}

function recordTrade(mint: string, slot: number, price: number, buy: boolean, solLamports: bigint): void {
  let flow = flows.get(mint);
  if (flow === undefined) {
    flow = [];
    flows.set(mint, flow);
  }
  flow.push({ buy, sol: Number(solLamports) });
  if (flow.length > FLOW_WINDOW) flow.splice(0, flow.length - FLOW_WINDOW);
  let sampleList = samples.get(mint);
  if (sampleList === undefined) {
    sampleList = [];
    samples.set(mint, sampleList);
  }
  const last = sampleList[sampleList.length - 1];
  if (last === undefined || last.slot !== slot) {
    sampleList.push({ slot, price });
  } else {
    last.price = price;
  }
  while (sampleList.length > 0 && sampleList[0].slot < slot - PEAK_WINDOW_SLOTS) {
    sampleList.shift();
  }
}

function flowConfirms(mint: string): boolean {
  const flow = flows.get(mint);
  if (flow === undefined || flow.length < FLOW_WINDOW) return false;
  const latest = flow[flow.length - 1];
  if (!latest.buy) return false;
  let buys = 0;
  let netSol = 0;
  for (const trade of flow) {
    if (trade.buy) {
      buys += 1;
      netSol += trade.sol;
    } else {
      netSol -= trade.sol;
    }
  }
  return buys >= FLOW_MIN_BUYS && netSol >= 0;
}

function dipAndBounce(mint: string, price: number): boolean {
  const sampleList = samples.get(mint);
  if (sampleList === undefined || sampleList.length < 2) return false;
  let peak = -Infinity;
  let peakSlot = -1;
  for (const sample of sampleList) {
    if (sample.price > peak) {
      peak = sample.price;
      peakSlot = sample.slot;
    }
  }
  if (peak <= 0 || peakSlot < 0) return false;
  let low = Infinity;
  for (const sample of sampleList) {
    if (sample.slot >= peakSlot && sample.price < low) low = sample.price;
  }
  if (low === Infinity || low <= 0) return false;
  // Both the low and the current price must sit 30-50% under the peak:
  // the fall must be deep, and the recovery must not yet have run away.
  const dipRatio = low / peak;
  if (dipRatio < DIP_FLOOR || dipRatio > DIP_CEILING) return false;
  const ratio = price / peak;
  if (ratio < DIP_FLOOR || ratio > DIP_CEILING) return false;
  return price >= low * BOUNCE_FACTOR;
}

function hasPendingBuy(state: BotState, mint: string): boolean {
  for (const pending of state.pending.values()) {
    if (pending.order.side === "buy" && pending.order.mint === mint) return true;
  }
  return false;
}

function syncOpenTrades(state: BotState, slot: number): void {
  for (const [mint, holding] of state.positions) {
    if (openTrades.has(mint)) continue;
    const price = curvePrice(state, mint);
    const tokens = Number(holding.token_amount);
    const cost = Number(holding.cost_lamports);
    if (price === null || tokens <= 0 || cost <= 0) continue;
    // Entry is the market price when the fill first showed up; the cost
    // basis only sets the stake size, while exits read the price move.
    openTrades.set(mint, {
      entryPrice: price,
      entrySlot: slot,
      bestPrice: price,
      bestGain: 0,
    });
  }
  for (const mint of [...openTrades.keys()]) {
    if (!state.positions.has(mint) && !hasPendingBuy(state, mint)) {
      openTrades.delete(mint);
      lastExitSlot.set(mint, slot);
    }
  }
}

await runBot({
  onBatch(state, batch: Batch): OrderInput[] {
    const slot = state.slot;
    const orders: OrderInput[] = [];
    const traded = new Set<string>();
    for (const event of batch.events) {
      if (event.event !== "TradeEvent") continue;
      const price = curvePrice(state, event.mint);
      if (price === null) continue;
      recordTrade(event.mint, slot, price, event.is_buy, BigInt(event.sol_amount));
      traded.add(event.mint);
    }

    syncOpenTrades(state, slot);

    const txFee = state.txFeeLamports();
    let freeCash = state.freeCashLamports();

    for (const [mint, holding] of state.positions) {
      const trade = openTrades.get(mint);
      if (trade === undefined) continue;
      const price = curvePrice(state, mint);
      if (price === null) continue;
      const tokens = Number(holding.token_amount);
      const cost = Number(holding.cost_lamports);
      if (tokens <= 0 || cost <= 0) continue;
      if (price > trade.bestPrice) trade.bestPrice = price;
      const gain = price / trade.entryPrice - 1;
      if (gain > trade.bestGain) trade.bestGain = gain;
      // The trailing exit reads the gain, not the price: once the best gain
      // reaches +10%, giving back 12 points of that gain ends the trade.
      const armed = trade.bestGain >= TRAIL_ARM_FACTOR - 1;
      const trailingFires = armed && gain <= trade.bestGain - (1 - TRAIL_DROP_FACTOR);
      const heldTooLong = slot - trade.entrySlot >= MAX_HOLD_SLOTS;
      if (gain >= TAKE_PROFIT_GAIN || gain <= STOP_LOSS_GAIN || trailingFires || heldTooLong) {
        orders.push({
          side: "sell",
          mint,
          token_amount: holding.token_amount,
          max_slippage_bps: SLIPPAGE_BPS,
        });
        freeCash -= txFee;
      }
    }

    const openSlots = state.hello.caps.max_open_positions - state.committedPositionCount();
    if (openSlots > 0) {
      let buysSent = 0;
      for (const mint of traded) {
        if (buysSent >= openSlots) break;
        if (orders.length >= state.hello.caps.max_orders_per_batch) break;
        if (state.positions.has(mint) || hasPendingBuy(state, mint)) continue;
        const curve = state.curves.get(mint);
        if (curve === undefined || curve.complete) continue;
        if (curve.real_quote_reserves < MIN_REAL_SOL) continue;
        const cooled = lastExitSlot.get(mint);
        if (cooled !== undefined && slot - cooled < COOLDOWN_SLOTS) continue;
        const price = curvePrice(state, mint);
        if (price === null) continue;
        if (!dipAndBounce(mint, price)) continue;
        if (!flowConfirms(mint)) continue;
        const cap = state.maxBuyLamports(mint);
        if (cap <= 0n) continue;
        const amount = cap < STAKE_LAMPORTS ? cap : STAKE_LAMPORTS;
        if (freeCash < amount + txFee) continue;
        orders.push({
          side: "buy",
          mint,
          quote_lamports: amount,
          max_slippage_bps: SLIPPAGE_BPS,
        });
        freeCash -= amount + txFee;
        buysSent += 1;
      }
    }

    return orders;
  },
});
