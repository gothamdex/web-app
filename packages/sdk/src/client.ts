/**
 * Client of the temporary HTTP interface of a node (one-node networks).
 * The access node replaces that interface; this class then changes and its
 * callers do not.
 *
 * The node writes integers that may not fit a JSON number as decimal
 * strings. They are `bigint` here.
 */

import type { Address, Hex } from "viem";
import type { ActionKind } from "./eip712";

export type MarketInfo = {
  id: number;
  name: string;
  shard: number;
  /** Value of one lot at one tick, in the smallest unit of the settlement token. */
  unit: bigint;
  minQty: bigint;
  maxQty: bigint;
  minNotional: bigint;
  bandBps: number;
  initialMarginBps: number;
  /** Higher initial margin for the part of an exposure worth more than `above`. */
  tiers: { above: bigint; initialMarginBps: number }[];
  /** Margin below which the positions of an account are liquidated. */
  maintenanceMarginBps: number;
  /** Fees in millionths of the value traded. */
  takerFeePpm: number;
  makerFeePpm: number;
  /**
   * Set for a spot market: the token it trades against the settlement
   * token, and the smallest units of that token in one lot. `null` for a
   * perp market.
   */
  spot: { baseToken: number; lot: bigint } | null;
  /** A price in ticks times ten to this power is the price in dollars; `null` without a price feed. */
  tickExponent: number | null;
  /** Fixed reference price in ticks, on a development network. */
  devPrice: bigint | null;
};

/** Who pays which fee on the network. */
export type FeeInfo = {
  /** Lower fees from a volume of the last 14 days on, ascending. */
  tiers: { volume: bigint; discountBps: number }[];
  /** Share of the taker fee of a referred account that goes to its referrer and back to it. */
  referralBps: number;
  /** Share of all maker volume, in millionths, from which an account gets the maker rebate; 0 for none. */
  makerRebateSharePpm: number;
  /** The rebate on a perp trade, in millionths of its value. */
  makerRebatePpm: number;
  /** Orders an account may place in a day for each of its fills, and beyond those; 0 for no limit. */
  ordersPerFill: number;
  freeOrders: number;
  /** What each order beyond the limit costs, in the settlement token. */
  spamFee: bigint;
};

export type NodeInfo = {
  chainId: number;
  /** The Vault contract the node expects in the EIP-712 domain. */
  vault: Address;
  settlementToken: number;
  /** Development network: deposits through the interface are on. */
  dev: boolean;
  tokens: { id: number; symbol: string; address: Address }[];
  markets: MarketInfo[];
  fees: FeeInfo;
};

export type NodeStatus = {
  step: number;
  timeMs: number;
  stateRoot: Hex;
  queued: number;
  accounts: number;
};

/** One price of a book and the lots open at it. */
export type Level = { price: bigint; qty: bigint };

export type BookSnapshot = {
  market: number;
  /** Best first. */
  bids: Level[];
  asks: Level[];
  /** Oldest first: what traded in each micro-batch. */
  trades: { timeMs: number; price: bigint; volume: bigint }[];
};

export type OpenOrder = {
  market: number;
  nonce: bigint;
  isBuy: boolean;
  price: bigint;
  /** Lots open at the last settled micro-batch. */
  qty: bigint;
  flags: number;
  deadline: bigint;
};

export type AccountSnapshot = {
  address: Address;
  cancelEpoch: number;
  balances: { token: number; amount: bigint }[];
  /** `size` is negative for a short; `cost` is what the lots were bought for less what lots were sold for. */
  positions: { market: number; size: bigint; cost: bigint }[];
  orders: OpenOrder[];
};

/**
 * What became of a message. `accepted` means the node took it into a
 * micro-batch, not that it traded, and not that it is final on L1.
 */
export type Receipt =
  | { status: "queued" }
  | { status: "accepted"; step: number }
  | { status: "rejected"; step: number; reason: string };

type Json = Record<string, unknown>;

/** Bigints are sent as decimal strings. */
function encode(value: unknown): unknown {
  if (typeof value === "bigint") return value.toString();
  if (Array.isArray(value)) return value.map(encode);
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, encode(v)]));
  }
  return value;
}

const big = (value: unknown): bigint => BigInt(value as string | number);

/** Reads the answer of `/v1/info`, which a validator node and an access node give alike. */
export function parseInfo(json: Json): NodeInfo {
  const markets = (json.markets as Json[]).map((m) => ({
    id: m.id as number,
    name: m.name as string,
    shard: m.shard as number,
    unit: big(m.unit),
    minQty: big(m.minQty),
    maxQty: big(m.maxQty),
    minNotional: big(m.minNotional),
    bandBps: m.bandBps as number,
    initialMarginBps: m.initialMarginBps as number,
    tiers: ((m.tiers as Json[] | undefined) ?? []).map((t) => ({
      above: big(t.above),
      initialMarginBps: t.initialMarginBps as number,
    })),
    // A node that does not say is taken to liquidate as early as it can.
    maintenanceMarginBps:
      (m.maintenanceMarginBps as number | undefined) ?? (m.initialMarginBps as number),
    takerFeePpm: (m.takerFeePpm as number | undefined) ?? 0,
    makerFeePpm: (m.makerFeePpm as number | undefined) ?? 0,
    spot:
      m.spot == null
        ? null
        : {
            baseToken: (m.spot as Json).baseToken as number,
            lot: big((m.spot as Json).lot),
          },
    tickExponent: (m.tickExponent as number | null | undefined) ?? null,
    devPrice: m.devPrice == null ? null : big(m.devPrice),
  }));
  const fees = (json.fees as Json | undefined) ?? {};
  return {
    chainId: json.chainId as number,
    vault: json.vault as Address,
    settlementToken: json.settlementToken as number,
    dev: json.dev === true,
    tokens: json.tokens as NodeInfo["tokens"],
    markets,
    fees: {
      tiers: ((fees.tiers as Json[] | undefined) ?? []).map((t) => ({
        volume: big(t.volume),
        discountBps: t.discountBps as number,
      })),
      referralBps: (fees.referralBps as number | undefined) ?? 0,
      makerRebateSharePpm: (fees.makerRebateSharePpm as number | undefined) ?? 0,
      makerRebatePpm: (fees.makerRebatePpm as number | undefined) ?? 0,
      ordersPerFill: (fees.ordersPerFill as number | undefined) ?? 0,
      freeOrders: (fees.freeOrders as number | undefined) ?? 0,
      spamFee: big(fees.spamFee ?? 0),
    },
  };
}

export class NodeClient {
  readonly #base: string;
  readonly #fetch: typeof fetch;

  constructor(baseUrl: string, fetcher: typeof fetch = globalThis.fetch.bind(globalThis)) {
    this.#base = baseUrl.replace(/\/+$/, "");
    this.#fetch = fetcher;
  }

  async #request(path: string, body?: unknown): Promise<Json | null> {
    const response = await this.#fetch(`${this.#base}${path}`, {
      method: body === undefined ? "GET" : "POST",
      headers: body === undefined ? undefined : { "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(encode(body)),
    });
    if (response.status === 404) return null;
    const json = (await response.json().catch(() => ({}))) as Json;
    if (!response.ok) {
      throw new Error(typeof json.error === "string" ? json.error : `HTTP ${response.status}`);
    }
    return json;
  }

  async info(): Promise<NodeInfo> {
    const json = await this.#request("/v1/info");
    if (!json) throw new Error("the node has no /v1/info");
    return parseInfo(json);
  }

  async status(): Promise<NodeStatus> {
    const json = await this.#request("/v1/status");
    if (!json) throw new Error("the node has no /v1/status");
    return json as unknown as NodeStatus;
  }

  /** `null` for a market the node does not know. */
  async book(market: number, depth = 20): Promise<BookSnapshot | null> {
    const json = await this.#request(`/v1/markets/${market}/book?depth=${depth}`);
    if (!json) return null;
    const levels = (side: unknown): Level[] =>
      (side as [string, string][]).map(([price, qty]) => ({ price: big(price), qty: big(qty) }));
    return {
      market,
      bids: levels(json.bids),
      asks: levels(json.asks),
      trades: (json.trades as Json[]).map((t) => ({
        timeMs: t.timeMs as number,
        price: big(t.price),
        volume: big(t.volume),
      })),
    };
  }

  /** `null` for an account that never deposited. */
  async account(address: Address): Promise<AccountSnapshot | null> {
    const json = await this.#request(`/v1/accounts/${address}`);
    if (!json) return null;
    return {
      address: json.address as Address,
      cancelEpoch: json.cancelEpoch as number,
      balances: (json.balances as Json[]).map((b) => ({
        token: b.token as number,
        amount: big(b.amount),
      })),
      positions: (json.positions as Json[]).map((p) => ({
        market: p.market as number,
        size: big(p.size),
        cost: big(p.cost),
      })),
      orders: (json.orders as Json[]).map((o) => ({
        market: o.market as number,
        nonce: big(o.nonce),
        isBuy: o.isBuy === true,
        price: big(o.price),
        qty: big(o.qty),
        flags: o.flags as number,
        deadline: big(o.deadline),
      })),
    };
  }

  /** Sends a signed message. Returns its id, to ask for the receipt with. */
  async submit(kind: ActionKind, message: object, signature: Hex): Promise<Hex> {
    const json = await this.#request("/v1/actions", {
      auth: 0,
      sigScheme: 0,
      action: { type: kind, ...message },
      signature,
    });
    if (!json) throw new Error("the node has no /v1/actions");
    return json.id as Hex;
  }

  /** `null` for a message the node does not remember. */
  async receipt(id: Hex): Promise<Receipt | null> {
    return (await this.#request(`/v1/actions/${id}`)) as Receipt | null;
  }

  /** Asks until the message has left the queue, or the time is up. */
  async waitForReceipt(id: Hex, timeoutMs = 5_000, everyMs = 150): Promise<Receipt> {
    const until = Date.now() + timeoutMs;
    for (;;) {
      const receipt = await this.receipt(id);
      if (receipt && receipt.status !== "queued") return receipt;
      if (Date.now() >= until) return { status: "queued" };
      await new Promise((resolve) => setTimeout(resolve, everyMs));
    }
  }

  /** Development networks only: credits a deposit no Vault saw. */
  async devDeposit(account: Address, token: Address, amount: bigint): Promise<void> {
    const json = await this.#request("/v1/dev/deposit", { account, token, amount });
    if (!json) throw new Error("not a development network");
  }
}
