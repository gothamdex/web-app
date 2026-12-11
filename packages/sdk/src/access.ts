/**
 * Client of an access node: the public entry to the exchange.
 *
 * An access node is run by anyone and is not trusted with funds: what a
 * user signs names the Vault and cannot be changed by the node, and a proof
 * it gives is checked by the contract on L1. It can refuse to serve, which
 * is why an app can switch to another one (`registry.ts`).
 *
 * The node writes integers that may not fit a JSON number as decimal
 * strings. They are `bigint` here.
 */

import {
  type Address,
  concatHex,
  type Hex,
  hexToBytes,
  keccak256,
  numberToHex,
  stringToHex,
} from "viem";
import { type Level, type NodeInfo, parseInfo } from "./client";
import type { ActionKind } from "./eip712";

type Json = Record<string, unknown>;

const big = (value: unknown): bigint => BigInt(value as string | number);

/** Bigints are sent as decimal strings. */
function encode(value: unknown): unknown {
  if (typeof value === "bigint") return value.toString();
  if (Array.isArray(value)) return value.map(encode);
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, encode(v)]));
  }
  return value;
}

export type AccessStatus = {
  /** Number of the last event of the node's stream. */
  seq: bigint;
  round: bigint;
  postedBatch: bigint | null;
  finalizedBatch: bigint | null;
  /** False while the node is behind the validators, or stopped on a batch that differs on L1. */
  synced: boolean;
};

export type AccessBook = {
  market: number;
  /** Changes of the stream with a number above this one come after the snapshot. */
  seq: bigint;
  /** Best first. */
  bids: Level[];
  asks: Level[];
  /** Reference price, the price positions are valued at, and the last trade, in ticks. */
  oraclePrice: bigint | null;
  markPrice: bigint | null;
  lastPrice: bigint | null;
  /** Lots held long, which is also the lots held short. */
  openInterest: bigint;
};

/** An order that waits for the mark price. */
export type AccessStop = {
  market: number;
  nonce: bigint;
  isBuy: boolean;
  triggerPrice: bigint;
  triggerAbove: boolean;
  price: bigint;
  qty: bigint;
  flags: number;
};

/** A withdrawal the engine granted: paid on L1 against a proof once its batch is final. */
export type GrantedWithdrawal = {
  batchId: bigint;
  /** Counts every withdrawal since genesis. */
  index: bigint;
  to: Address;
  token: Address;
  amount: bigint;
};

export type AccessAccount = {
  address: Address;
  seq: bigint;
  /** The epoch an order must name. */
  cancelEpoch: number;
  balances: { token: Address; total: bigint; reserved: bigint }[];
  /** `qty` is what is left of the order. */
  orders: { market: number; nonce: bigint; isBuy: boolean; price: bigint; qty: bigint }[];
  stops: AccessStop[];
  /** `size` is negative for a short. */
  positions: { market: number; size: bigint; entryPrice: bigint }[];
  /** Shares of the LP vault, and those of them waiting to be paid out. */
  lpShares: bigint;
  lpSharesLeaving: bigint;
  fees: AccountFees;
};

/** Where an account stands with the fees. */
export type AccountFees = {
  /** What it traded in the last 14 days, in the settlement token; a spot trade counts twice. */
  volume: bigint;
  /** What of its trades it made, and what all accounts made. */
  makerVolume: bigint;
  allMakerVolume: bigint;
  /** What its tier takes off its fees, in basis points. */
  discountBps: number;
  /** Whether it gets the maker rebate now. */
  makerRebate: boolean;
  /** Who referred it; `null` when nobody did. */
  referrer: Address | null;
  /** What it keeps of the referrals of those it referred, in basis points. */
  referrerShareBps: number;
};

/**
 * What the node says when it takes a message: it had the message at
 * `receivedMs`. Not that the engine took it; that comes in the stream.
 */
export type AccessReceipt = {
  id: Hex;
  shard: number | null;
  receivedMs: bigint;
  /** Ed25519 signature of the node over the receipt, if the node has a key. */
  signature: Hex | null;
};

/**
 * What a node signs when it takes a message:
 * `keccak256("GothamDEX receipt v0" ‖ chain id ‖ message id ‖ time)`, the
 * numbers as 8 bytes big-endian.
 */
export function receiptDigest(chainId: number, id: Hex, receivedMs: bigint): Hex {
  return keccak256(
    concatHex([
      stringToHex("GothamDEX receipt v0"),
      numberToHex(chainId, { size: 8 }),
      id,
      numberToHex(receivedMs, { size: 8 }),
    ]),
  );
}

/**
 * Whether a receipt is signed with the Ed25519 key the node registered on
 * L1. A signed receipt is evidence that the node had the message at that
 * time. False as well when the browser cannot check Ed25519 signatures.
 */
export async function receiptSigned(
  chainId: number,
  receipt: AccessReceipt,
  pubkey: Hex,
): Promise<boolean> {
  if (!receipt.signature) return false;
  try {
    const key = await crypto.subtle.importKey(
      "raw",
      new Uint8Array(hexToBytes(pubkey)),
      { name: "Ed25519" },
      false,
      ["verify"],
    );
    return await crypto.subtle.verify(
      { name: "Ed25519" },
      key,
      new Uint8Array(hexToBytes(receipt.signature)),
      new Uint8Array(hexToBytes(receiptDigest(chainId, receipt.id, receipt.receivedMs))),
    );
  } catch {
    return false;
  }
}

/** A Merkle proof as a contract on L1 takes it. */
export type AccessProof = {
  batchId: bigint;
  root: Hex;
  leaf: Hex;
  /** Nodes from the leaf up. */
  proof: Hex[];
};

export type HistoryTrade = {
  seq: bigint;
  timeMs: number;
  price: bigint;
  qty: bigint;
  takerIsBuy: boolean;
};

export type Candle = {
  timeMs: number;
  open: bigint;
  high: bigint;
  low: bigint;
  close: bigint;
  volume: bigint;
};

export type AccountEvent = {
  seq: bigint;
  timeMs: number;
  /** `orderAccepted`, `orderRejected`, `fill`, `orderClosed`, `balance` or `position`. */
  kind: string;
  fields: Json;
};

/** Lengths of a candle the node serves, in seconds. */
export const CANDLE_INTERVALS = [60, 300, 900, 3_600, 14_400, 86_400, 604_800] as const;
export type CandleInterval = (typeof CANDLE_INTERVALS)[number];

export class AccessClient {
  readonly base: string;
  readonly #fetch: typeof fetch;

  constructor(baseUrl: string, fetcher: typeof fetch = globalThis.fetch.bind(globalThis)) {
    this.base = baseUrl.replace(/\/+$/, "");
    this.#fetch = fetcher;
  }

  async #request(path: string, body?: unknown, signal?: AbortSignal): Promise<Json | null> {
    const response = await this.#fetch(`${this.base}${path}`, {
      method: body === undefined ? "GET" : "POST",
      headers: body === undefined ? undefined : { "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(encode(body)),
      signal,
    });
    if (response.status === 404) return null;
    const json = (await response.json().catch(() => ({}))) as Json;
    if (!response.ok) {
      throw new Error(typeof json.error === "string" ? json.error : `HTTP ${response.status}`);
    }
    return json;
  }

  /** What the network is. The same answer as a validator node gives. */
  async info(): Promise<NodeInfo> {
    const json = await this.#request("/v1/info");
    if (!json) throw new Error("the node has no /v1/info");
    return parseInfo(json);
  }

  async status(signal?: AbortSignal): Promise<AccessStatus> {
    const json = await this.#request("/v1/status", undefined, signal);
    if (!json) throw new Error("the node has no /v1/status");
    return {
      seq: big(json.seq),
      round: big(json.round),
      postedBatch: json.postedBatch == null ? null : big(json.postedBatch),
      finalizedBatch: json.finalizedBatch == null ? null : big(json.finalizedBatch),
      synced: json.synced === true,
    };
  }

  /** `null` for a market the node does not know. */
  async book(market: number, depth = 50): Promise<AccessBook | null> {
    const json = await this.#request(`/v1/markets/${market}/book?depth=${depth}`);
    if (!json) return null;
    const levels = (side: unknown): Level[] =>
      (side as [string, string][]).map(([price, qty]) => ({ price: big(price), qty: big(qty) }));
    const price = (value: unknown): bigint | null => (value == null ? null : big(value));
    return {
      market,
      seq: big(json.seq),
      bids: levels(json.bids),
      asks: levels(json.asks),
      oraclePrice: price(json.oraclePrice),
      markPrice: price(json.markPrice),
      lastPrice: price(json.lastPrice),
      openInterest: big(json.openInterest ?? 0),
    };
  }

  /** `null` for an account that never deposited. */
  async account(address: Address): Promise<AccessAccount | null> {
    const json = await this.#request(`/v1/accounts/${address}`);
    if (!json) return null;
    const fees = (json.fees as Json | undefined) ?? {};
    return {
      address: json.address as Address,
      seq: big(json.seq),
      cancelEpoch: json.cancelEpoch as number,
      balances: (json.balances as Json[]).map((b) => ({
        token: b.token as Address,
        total: big(b.total),
        reserved: big(b.reserved),
      })),
      orders: (json.orders as Json[]).map((o) => ({
        market: o.market as number,
        nonce: big(o.nonce),
        isBuy: o.isBuy === true,
        price: big(o.price),
        qty: big(o.qty),
      })),
      stops: ((json.stops as Json[] | undefined) ?? []).map((s) => ({
        market: s.market as number,
        nonce: big(s.nonce),
        isBuy: s.isBuy === true,
        triggerPrice: big(s.triggerPrice),
        triggerAbove: s.triggerAbove === true,
        price: big(s.price),
        qty: big(s.qty),
        flags: s.flags as number,
      })),
      positions: (json.positions as Json[]).map((p) => ({
        market: p.market as number,
        size: big(p.size),
        entryPrice: big(p.entryPrice),
      })),
      lpShares: big(json.lpShares ?? 0),
      lpSharesLeaving: big(json.lpSharesLeaving ?? 0),
      fees: {
        volume: big(fees.volume ?? 0),
        makerVolume: big(fees.makerVolume ?? 0),
        allMakerVolume: big(fees.allMakerVolume ?? 0),
        discountBps: (fees.discountBps as number | undefined) ?? 0,
        makerRebate: fees.makerRebate === true,
        referrer: (fees.referrer as Address | null | undefined) ?? null,
        referrerShareBps: (fees.referrerShareBps as number | undefined) ?? 0,
      },
    };
  }

  /**
   * The withdrawals granted to an account, oldest first, and the last
   * batch that is final on L1: those of a later batch cannot be paid yet.
   */
  async withdrawals(
    address: Address,
  ): Promise<{ finalizedBatch: bigint | null; withdrawals: GrantedWithdrawal[] }> {
    const json = await this.#request(`/v1/accounts/${address}/withdrawals`);
    if (!json) return { finalizedBatch: null, withdrawals: [] };
    return {
      finalizedBatch: json.finalizedBatch == null ? null : big(json.finalizedBatch),
      withdrawals: (json.withdrawals as Json[]).map((w) => ({
        batchId: big(w.batchId),
        index: big(w.index),
        to: w.to as Address,
        token: w.token as Address,
        amount: big(w.amount),
      })),
    };
  }

  /** Sends a signed message. What the engine made of it comes in the stream. */
  async submit(kind: ActionKind, message: object, signature: Hex): Promise<AccessReceipt> {
    const json = await this.#request("/v1/actions", {
      auth: 0,
      sigScheme: 0,
      action: { type: kind, ...message },
      signature,
    });
    if (!json) throw new Error("the node has no /v1/actions");
    return {
      id: json.id as Hex,
      shard: (json.shard as number | null) ?? null,
      receivedMs: big(json.receivedMs),
      signature: (json.signature as Hex | null) ?? null,
    };
  }

  async #proof(path: string): Promise<AccessProof | null> {
    const json = await this.#request(path);
    if (!json) return null;
    return {
      batchId: big(json.batchId),
      root: json.root as Hex,
      leaf: json.leaf as Hex,
      proof: json.proof as Hex[],
    };
  }

  /** The account's leaf under the accounts root of the last final batch. */
  accountProof(address: Address): Promise<AccessProof | null> {
    return this.#proof(`/v1/proofs/accounts/${address}`);
  }

  /** The price of a market under the prices root of the last final batch. */
  priceProof(market: number): Promise<AccessProof | null> {
    return this.#proof(`/v1/proofs/prices/${market}`);
  }

  /** A withdrawal under the withdrawals root of a final batch. */
  withdrawalProof(batchId: bigint, account: Address, index: bigint): Promise<AccessProof | null> {
    return this.#proof(`/v1/proofs/withdrawals/${batchId}/${account}/${index}`);
  }

  /** The last trades of a market, newest first. `null` when the node keeps no history. */
  async trades(market: number, limit = 100): Promise<HistoryTrade[] | null> {
    const json = await this.#request(`/v1/markets/${market}/trades?limit=${limit}`);
    if (!json) return null;
    return (json.trades as Json[]).map((t) => ({
      seq: big(t.seq),
      timeMs: Number(t.timeMs),
      price: big(t.price),
      qty: big(t.qty),
      takerIsBuy: t.takerIsBuy === true || t.takerIsBuy === 1,
    }));
  }

  /** Candles of a market, oldest first. `null` when the node keeps no history. */
  async candles(
    market: number,
    interval: CandleInterval,
    range: { fromMs?: number; toMs?: number; limit?: number } = {},
  ): Promise<Candle[] | null> {
    const query = new URLSearchParams({ interval: String(interval) });
    if (range.fromMs !== undefined) query.set("fromMs", String(range.fromMs));
    if (range.toMs !== undefined) query.set("toMs", String(range.toMs));
    if (range.limit !== undefined) query.set("limit", String(range.limit));
    const json = await this.#request(`/v1/markets/${market}/candles?${query}`);
    if (!json) return null;
    return (json.candles as Json[]).map((c) => ({
      timeMs: Number(c.timeMs),
      open: big(c.open),
      high: big(c.high),
      low: big(c.low),
      close: big(c.close),
      volume: big(c.volume),
    }));
  }

  /** What happened to an account, newest first. `null` when the node keeps no history. */
  async accountHistory(
    address: Address,
    page: { before?: bigint; limit?: number } = {},
  ): Promise<AccountEvent[] | null> {
    const query = new URLSearchParams();
    if (page.before !== undefined) query.set("before", page.before.toString());
    if (page.limit !== undefined) query.set("limit", String(page.limit));
    const json = await this.#request(`/v1/accounts/${address}/history?${query}`);
    if (!json) return null;
    return (json.events as Json[]).map((e) => ({
      seq: big(e.seq),
      timeMs: Number(e.timeMs),
      kind: e.kind as AccountEvent["kind"],
      fields: JSON.parse(e.fields as string) as Json,
    }));
  }
}

// ------------------------------------------------------------------ stream

export type Channel =
  | { channel: "book"; market: number }
  | { channel: "trades"; market: number }
  | { channel: "account"; account: Address }
  | { channel: "progress" };

export type StreamEvent =
  | {
      type: "trade";
      seq: bigint;
      market: number;
      price: bigint;
      qty: bigint;
      takerIsBuy: boolean;
      timeMs: number;
    }
  | { type: "book"; seq: bigint; market: number; side: "bid" | "ask"; price: bigint; qty: bigint }
  | { type: "account"; seq: bigint; account: Address; change: string; fields: Json }
  | { type: "settled" | "voided" | "posted" | "finalized"; seq: bigint; raw: Json }
  /** The connection missed events: snapshots have to be read again. */
  | { type: "lagged" }
  /** The connection opened, or opened again after it was lost. */
  | { type: "open" };

function parseEvent(json: Json): StreamEvent | undefined {
  switch (json.type) {
    case "trade":
      return {
        type: "trade",
        seq: big(json.seq),
        market: json.market as number,
        price: big(json.price),
        qty: big(json.qty),
        takerIsBuy: json.takerIsBuy === true,
        timeMs: Number(json.timeMs),
      };
    case "book":
      return {
        type: "book",
        seq: big(json.seq),
        market: json.market as number,
        side: json.side === "bid" ? "bid" : "ask",
        price: big(json.price),
        qty: big(json.qty),
      };
    case "account":
      return {
        type: "account",
        seq: big(json.seq),
        account: json.account as Address,
        change: json.change as string,
        fields: (json.fields ?? {}) as Json,
      };
    case "settled":
    case "voided":
    case "posted":
    case "finalized":
      return { type: json.type, seq: big(json.seq), raw: json };
    case "lagged":
      return { type: "lagged" };
    default:
      return undefined;
  }
}

const channelKey = (c: Channel): string => JSON.stringify(c);

/**
 * The WebSocket stream of an access node. It connects again after the
 * connection is lost and subscribes again to what was asked for; after
 * every `open` and `lagged` a listener has to read its snapshots again,
 * because events in between are gone.
 */
export class AccessStream {
  readonly #url: string;
  /** What is subscribed to, with how many asked for it. */
  readonly #channels = new Map<string, { channel: Channel; users: number }>();
  readonly #listeners = new Set<(event: StreamEvent) => void>();
  #socket: WebSocket | undefined;
  #closed = false;
  #retryMs = 500;

  constructor(baseUrl: string) {
    this.#url = `${baseUrl.replace(/\/+$/, "").replace(/^http/, "ws")}/v1/ws`;
    this.#connect();
  }

  #connect(): void {
    if (this.#closed) return;
    const socket = new WebSocket(this.#url);
    this.#socket = socket;
    socket.onopen = () => {
      this.#retryMs = 500;
      for (const { channel } of this.#channels.values()) {
        socket.send(JSON.stringify({ op: "subscribe", ...channel }));
      }
      this.#emit({ type: "open" });
    };
    socket.onmessage = (message) => {
      try {
        const event = parseEvent(JSON.parse(String(message.data)) as Json);
        if (event) this.#emit(event);
      } catch {
        // Not JSON: nothing this client knows.
      }
    };
    socket.onclose = () => {
      if (this.#closed) return;
      setTimeout(() => this.#connect(), this.#retryMs);
      this.#retryMs = Math.min(this.#retryMs * 2, 10_000);
    };
  }

  #emit(event: StreamEvent): void {
    for (const listener of this.#listeners) listener(event);
  }

  #send(op: "subscribe" | "unsubscribe", channel: Channel): void {
    if (this.#socket?.readyState === WebSocket.OPEN) {
      this.#socket.send(JSON.stringify({ op, ...channel }));
    }
  }

  /** Several parts of an app may ask for one channel: it is left when the last one leaves. */
  subscribe(channel: Channel): void {
    const key = channelKey(channel);
    const held = this.#channels.get(key);
    if (held) {
      held.users += 1;
      return;
    }
    this.#channels.set(key, { channel, users: 1 });
    this.#send("subscribe", channel);
  }

  unsubscribe(channel: Channel): void {
    const key = channelKey(channel);
    const held = this.#channels.get(key);
    if (!held) return;
    held.users -= 1;
    if (held.users > 0) return;
    this.#channels.delete(key);
    this.#send("unsubscribe", channel);
  }

  /** Returns the function that removes the listener. */
  listen(listener: (event: StreamEvent) => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  close(): void {
    this.#closed = true;
    this.#socket?.close();
  }
}

/**
 * Applies one change of the stream to a book read over REST. A change
 * whose number is not above the snapshot's is already in it.
 */
export function applyBookChange(
  book: AccessBook,
  change: Extract<StreamEvent, { type: "book" }>,
): AccessBook {
  if (change.market !== book.market || change.seq <= book.seq) return book;
  const isBid = change.side === "bid";
  const side = (isBid ? book.bids : book.asks).filter((level) => level.price !== change.price);
  if (change.qty > 0n) side.push({ price: change.price, qty: change.qty });
  // Best first: bids from the highest price, asks from the lowest.
  side.sort((a, b) => (a.price === b.price ? 0 : a.price > b.price === isBid ? -1 : 1));
  return isBid
    ? { ...book, seq: change.seq, bids: side }
    : { ...book, seq: change.seq, asks: side };
}
