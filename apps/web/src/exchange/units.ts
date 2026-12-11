import type { MarketInfo } from "@gothamdex/sdk";
import { parseUnits } from "viem";

/** A number as a user types it: digits, with at most one point. */
const DECIMAL = /^[0-9]+(\.[0-9]*)?$|^\.[0-9]+$/;

/** An amount of a token in its smallest unit, or `undefined` for what is not one above zero. */
export function parseAmount(text: string, decimals: number): bigint | undefined {
  const trimmed = text.trim();
  if (!DECIMAL.test(trimmed)) return undefined;
  // More digits than the token has would be rounded: refused instead.
  if ((trimmed.split(".")[1]?.length ?? 0) > decimals) return undefined;
  const value = parseUnits(trimmed, decimals);
  return value > 0n ? value : undefined;
}

/**
 * A price in ticks, from dollars for a market with a price feed and from
 * ticks otherwise. `undefined` for a price that is not a whole number of
 * ticks above zero.
 */
export function parsePrice(market: MarketInfo, text: string): bigint | undefined {
  const trimmed = text.trim();
  if (!DECIMAL.test(trimmed)) return undefined;
  const exponent = market.tickExponent;
  if (exponent === null) {
    return /^[0-9]+$/.test(trimmed) && BigInt(trimmed) > 0n ? BigInt(trimmed) : undefined;
  }
  if (exponent <= 0) {
    if ((trimmed.split(".")[1]?.length ?? 0) > -exponent) return undefined;
    const ticks = parseUnits(trimmed, -exponent);
    return ticks > 0n ? ticks : undefined;
  }
  if (!/^[0-9]+$/.test(trimmed)) return undefined;
  const step = 10n ** BigInt(exponent);
  const value = BigInt(trimmed);
  return value > 0n && value % step === 0n ? value / step : undefined;
}

/**
 * A size in lots, from the asset's own unit for a market with a price feed
 * and from lots otherwise. A size between two lots is brought down to
 * whole lots. `decimals` are those of the settlement token.
 */
export function parseSize(market: MarketInfo, text: string, decimals: number): bigint | undefined {
  const trimmed = text.trim();
  if (!DECIMAL.test(trimmed)) return undefined;
  const exponent = market.tickExponent;
  if (exponent === null) {
    return /^[0-9]+$/.test(trimmed) && BigInt(trimmed) > 0n ? BigInt(trimmed) : undefined;
  }
  // One lot is `unit × 10^(−decimals − exponent)` of the asset.
  const shift = decimals + exponent;
  const digits = 18;
  if ((trimmed.split(".")[1]?.length ?? 0) > digits) return undefined;
  const typed = parseUnits(trimmed, digits);
  const top = shift >= 0 ? typed * 10n ** BigInt(shift) : typed;
  const bottom = market.unit * 10n ** BigInt(digits) * (shift >= 0 ? 1n : 10n ** BigInt(-shift));
  const lots = top / bottom;
  return lots > 0n ? lots : undefined;
}

/** `12 Mar 14:05:09`, in the user's own time zone. */
export function timeText(timeMs: number): string {
  return new Date(timeMs).toLocaleString(undefined, {
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
}
