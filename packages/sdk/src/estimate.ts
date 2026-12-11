/**
 * What an order would cost, by the engine's own arithmetic: the same
 * rounding, so a figure shown before signing is the figure the engine
 * arrives at. The liquidation price is an estimate and is named so.
 *
 * Amounts are in the smallest unit of the settlement token, prices in
 * ticks and sizes in lots.
 */

import { formatUnits } from "viem";
import type { MarketInfo } from "./client";

const BPS = 10_000n;
const PPM = 1_000_000n;

const ceilDiv = (a: bigint, b: bigint): bigint => (a + b - 1n) / b;

// `Math.min` and `Math.max` do not take a bigint.
function least(a: bigint, b: bigint): bigint {
  if (a < b) return a;
  return b;
}
function greatest(a: bigint, b: bigint): bigint {
  if (a > b) return a;
  return b;
}

/** Value of `qty` lots at `price` ticks. Exact. */
export function notional(market: MarketInfo, price: bigint, qty: bigint): bigint {
  return price * qty * market.unit;
}

/**
 * Initial margin for an exposure worth `value`: every part of it at the
 * rate of the tier it falls in.
 */
export function initialMargin(market: MarketInfo, value: bigint): bigint {
  let required = 0n;
  let from = 0n;
  let rate = BigInt(market.initialMarginBps);
  for (const tier of market.tiers) {
    if (value <= tier.above) break;
    const part = tier.above > from ? tier.above - from : 0n;
    required += ceilDiv(part * rate, BPS);
    if (tier.above > from) from = tier.above;
    rate = BigInt(tier.initialMarginBps);
  }
  const part = value > from ? value - from : 0n;
  return required + ceilDiv(part * rate, BPS);
}

/** Margin a position worth `value` needs to stay open. */
export function maintenanceMargin(market: MarketInfo, value: bigint): bigint {
  return ceilDiv(value * BigInt(market.maintenanceMarginBps), BPS);
}

/**
 * The fee of a trade worth `value`, as the side that arrives or the side
 * that rested, for an account whose tier takes `discountBps` off.
 */
export function fee(market: MarketInfo, value: bigint, maker: boolean, discountBps = 0): bigint {
  const full = ceilDiv(value * BigInt(maker ? market.makerFeePpm : market.takerFeePpm), PPM);
  return full - (full * BigInt(discountBps)) / BPS;
}

/**
 * What an order on a spot market holds while it is open, and of which
 * token: a buy holds its value and the full taker fee in the settlement
 * token, a sale the lots it sells in the token of the market.
 */
export function spotHold(
  market: MarketInfo,
  isBuy: boolean,
  price: bigint,
  qty: bigint,
): { base: boolean; amount: bigint } {
  if (!isBuy) return { base: true, amount: qty * (market.spot?.lot ?? 0n) };
  const feePerLot = ceilDiv(notional(market, price, 1n) * BigInt(market.takerFeePpm), PPM);
  return { base: false, amount: notional(market, price, qty) + qty * feePerLot };
}

/** The most lots a spot order at `price` can be for, with `available` of the token it spends. */
export function spotMaxQty(
  market: MarketInfo,
  isBuy: boolean,
  price: bigint,
  available: bigint,
): bigint {
  const one = spotHold(market, isBuy, price, 1n).amount;
  if (one <= 0n || available <= 0n) return 0n;
  const most = available / one;
  if (most > market.maxQty) return market.maxQty;
  return most;
}

/** The highest leverage of the market, for a small position. */
export function maxLeverage(market: MarketInfo): number {
  return Math.max(1, Math.floor(Number(BPS) / market.initialMarginBps));
}

/** The lowest and highest price the engine takes an order at, around the reference price. */
export function priceBand(market: MarketInfo, reference: bigint): { low: bigint; high: bigint } {
  const band = (reference * BigInt(market.bandBps)) / BPS;
  return { low: greatest(reference - band, 1n), high: reference + band };
}

/**
 * The limit price of an order meant to trade at once: `slippageBps` beyond
 * the reference price, and never outside the band, where the engine would
 * refuse it.
 */
export function marketableLimit(
  market: MarketInfo,
  reference: bigint,
  isBuy: boolean,
  slippageBps: number,
): bigint {
  const { low, high } = priceBand(market, reference);
  const move = ceilDiv(reference * BigInt(Math.max(0, Math.floor(slippageBps))), BPS);
  if (isBuy) {
    return least(reference + move, high);
  }
  return greatest(reference > move ? reference - move : 1n, low);
}

/**
 * The most lots that `collateral` carries at `price` with `leverage`,
 * after the taker fee, and within what the market allows for one order.
 */
export function maxQty(
  market: MarketInfo,
  collateral: bigint,
  price: bigint,
  leverage: number,
): bigint {
  if (price <= 0n || collateral <= 0n) return 0n;
  const most = BigInt(Math.min(Math.max(1, Math.floor(leverage)), maxLeverage(market)));
  let low = 0n;
  let high = market.maxQty;
  // The margin has tiers, so the answer is searched for, not solved.
  while (low < high) {
    const mid = (low + high + 1n) / 2n;
    const value = notional(market, price, mid);
    const margin = initialMargin(market, value);
    const byLeverage = ceilDiv(value, most);
    const needed = greatest(margin, byLeverage) + fee(market, value, false);
    if (needed <= collateral) low = mid;
    else high = mid - 1n;
  }
  return low;
}

/**
 * The mark price at which a position would be liquidated, were it the only
 * one of the account and `collateral` all that backs it. An estimate: other
 * positions, funding and fees move the real one. `null` when no price
 * above zero liquidates it.
 *
 * `size` is negative for a short.
 */
export function liquidationPrice(
  market: MarketInfo,
  position: { size: bigint; entryPrice: bigint },
  collateral: bigint,
): bigint | null {
  const { size, entryPrice } = position;
  if (size === 0n) return null;
  const lots = size < 0n ? -size : size;
  const perTick = lots * market.unit;
  const rate = BigInt(market.maintenanceMarginBps);
  const cost = perTick * entryPrice;
  if (size > 0n) {
    // collateral + perTick × (p − entry) = perTick × p × rate
    const top = (cost - collateral) * BPS;
    const bottom = perTick * (BPS - rate);
    if (top <= 0n || bottom <= 0n) return null;
    return ceilDiv(top, bottom);
  }
  // collateral + perTick × (entry − p) = perTick × p × rate
  return ((collateral + cost) * BPS) / (perTick * (BPS + rate));
}

/** What a position has gained or lost at `mark`, without funding. */
export function unrealized(
  market: MarketInfo,
  position: { size: bigint; entryPrice: bigint },
  mark: bigint,
): bigint {
  return position.size * (mark - position.entryPrice) * market.unit;
}

/** A power of ten times `value`, as text. */
function scaled(value: bigint, exponent: number): string {
  if (exponent >= 0) return (value * 10n ** BigInt(exponent)).toString();
  return formatUnits(value, -exponent);
}

/** A price in dollars, or in ticks for a market without a price feed. */
export function priceText(market: MarketInfo, ticks: bigint): string {
  return market.tickExponent === null ? ticks.toString() : scaled(ticks, market.tickExponent);
}

/**
 * A size in the asset the market is about, or in lots for a market without
 * a price feed. `decimals` are those of the settlement token.
 */
export function sizeText(market: MarketInfo, lots: bigint, decimals: number): string {
  if (market.tickExponent === null) return lots.toString();
  return scaled(lots * market.unit, -decimals - market.tickExponent);
}

/** How the app labels a price and a size of the market. */
export function units(market: MarketInfo): { price: string; size: string } {
  return market.tickExponent === null
    ? { price: "ticks", size: "lots" }
    : { price: "USD", size: market.name.split(/[-/]/)[0] ?? "units" };
}
