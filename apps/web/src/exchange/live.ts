/**
 * What the screens show, kept current: a snapshot read over REST and the
 * changes of the stream applied on top. After the stream opens again or
 * says it missed events, the snapshots are read again.
 */

import {
  type AccessBook,
  type AccessClient,
  type AccessStream,
  applyBookChange,
  type Candle,
  type CandleInterval,
  type HistoryTrade,
  type StreamEvent,
} from "@gothamdex/sdk";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { type Address, erc20Abi } from "viem";
import { useReadContract } from "wagmi";
import { useAccess } from "./nodes";

type BookChange = Extract<StreamEvent, { type: "book" }>;
type TradeEvent = Extract<StreamEvent, { type: "trade" }>;

/** Changes kept to lay over a snapshot that was taken before they came. */
const CHANGES_KEPT = 4_000;
/** The prices of a snapshot do not come in the stream: it is read again this often. */
const BOOK_EVERY_MS = 3_000;

export function useInfo() {
  const { client } = useAccess();
  return useQuery({
    queryKey: ["access", client?.base, "info"],
    queryFn: () => (client as AccessClient).info(),
    enabled: client !== undefined,
    staleTime: Number.POSITIVE_INFINITY,
    retry: 1,
  });
}

/** Lays the changes that came after a snapshot over it. */
function settle(snapshot: AccessBook, changes: BookChange[]): AccessBook {
  let book = snapshot;
  for (const change of changes) book = applyBookChange(book, change);
  return book;
}

export function useLiveBook(market: number | undefined): AccessBook | undefined {
  const { client, stream } = useAccess();
  const [book, setBook] = useState<AccessBook>();
  const changes = useRef<BookChange[]>([]);

  useEffect(() => {
    setBook(undefined);
    changes.current = [];
    if (!client || !stream || market === undefined) return;
    let stopped = false;
    const read = async () => {
      try {
        const snapshot = await client.book(market, 50);
        if (stopped || !snapshot) return;
        // A change that reached the app before this snapshot did is not in
        // it if its number is higher: it is applied again.
        changes.current = changes.current.filter((c) => c.seq > snapshot.seq);
        setBook(settle(snapshot, changes.current));
      } catch {
        // The node watcher deals with a node that is gone.
      }
    };
    const channel = { channel: "book", market } as const;
    stream.subscribe(channel);
    const unlisten = stream.listen((event) => {
      if (event.type === "open" || event.type === "lagged") {
        changes.current = [];
        void read();
      } else if (event.type === "book" && event.market === market) {
        changes.current.push(event);
        if (changes.current.length > CHANGES_KEPT) changes.current.shift();
        setBook((old) => (old ? applyBookChange(old, event) : old));
      }
    });
    void read();
    const timer = setInterval(read, BOOK_EVERY_MS);
    return () => {
      stopped = true;
      clearInterval(timer);
      unlisten();
      stream.unsubscribe(channel);
    };
  }, [client, stream, market]);

  return book;
}

const TRADES_SHOWN = 60;

/** The last trades of a market, newest first. */
export function useLiveTrades(market: number | undefined): HistoryTrade[] {
  const { client, stream } = useAccess();
  const [trades, setTrades] = useState<HistoryTrade[]>([]);

  useEffect(() => {
    setTrades([]);
    if (!client || !stream || market === undefined) return;
    let stopped = false;
    const read = async () => {
      try {
        const past = await client.trades(market, TRADES_SHOWN);
        if (stopped || !past) return;
        setTrades((live) => {
          const oldest = live.at(-1)?.seq;
          const older = oldest === undefined ? past : past.filter((t) => t.seq < oldest);
          return [...live, ...older].slice(0, TRADES_SHOWN);
        });
      } catch {
        // A node without history serves the stream only.
      }
    };
    const channel = { channel: "trades", market } as const;
    stream.subscribe(channel);
    const unlisten = stream.listen((event) => {
      if (event.type === "trade" && event.market === market) {
        setTrades((old) => [event, ...old].slice(0, TRADES_SHOWN));
      } else if (event.type === "lagged") {
        setTrades([]);
        void read();
      }
    });
    void read();
    return () => {
      stopped = true;
      unlisten();
      stream.unsubscribe(channel);
    };
  }, [client, stream, market]);

  return trades;
}

/** Adds a trade to the candles it falls in. */
function addTrade(candles: Candle[], trade: TradeEvent, intervalMs: number): Candle[] {
  const start = Math.floor(trade.timeMs / intervalMs) * intervalMs;
  const last = candles.at(-1);
  if (last && start < last.timeMs) return candles;
  if (last && last.timeMs === start) {
    // `Math.max` does not take a bigint.
    const merged: Candle = { ...last, close: trade.price, volume: last.volume + trade.qty };
    if (trade.price > merged.high) merged.high = trade.price;
    if (trade.price < merged.low) merged.low = trade.price;
    return [...candles.slice(0, -1), merged];
  }
  return [
    ...candles,
    {
      timeMs: start,
      open: trade.price,
      high: trade.price,
      low: trade.price,
      close: trade.price,
      volume: trade.qty,
    },
  ];
}

/**
 * Candles of a market, oldest first. `history` is false for a node that
 * keeps none: the candles then begin with what the stream brings.
 */
export function useCandles(
  market: number | undefined,
  interval: CandleInterval,
): { candles: Candle[]; history: boolean } {
  const { client, stream } = useAccess();
  const [candles, setCandles] = useState<Candle[]>([]);
  const [history, setHistory] = useState(true);

  useEffect(() => {
    setCandles([]);
    setHistory(true);
    if (!client || !stream || market === undefined) return;
    let stopped = false;
    // Trades that came while the history was being read.
    let early: TradeEvent[] | undefined = [];
    const intervalMs = interval * 1_000;
    const read = async () => {
      let past: Candle[] | null = null;
      try {
        past = await client.candles(market, interval, { limit: 500 });
      } catch {
        past = null;
      }
      if (stopped) return;
      setHistory(past !== null);
      let merged = past ?? [];
      for (const trade of early ?? []) merged = addTrade(merged, trade, intervalMs);
      early = undefined;
      setCandles(merged);
    };
    const channel = { channel: "trades", market } as const;
    stream.subscribe(channel);
    const unlisten = stream.listen((event) => {
      if (event.type === "trade" && event.market === market) {
        if (early) early.push(event);
        else setCandles((old) => addTrade(old, event, intervalMs));
      } else if (event.type === "lagged") {
        early = [];
        void read();
      }
    });
    void read();
    return () => {
      stopped = true;
      unlisten();
      stream.unsubscribe(channel);
    };
  }, [client, stream, market, interval]);

  return { candles, history };
}

/**
 * An account, read again whenever the stream reports a change of it.
 * `listen` is called with every such change.
 */
export function useLiveAccount(
  address: Address | undefined,
  listen?: (event: Extract<StreamEvent, { type: "account" }>) => void,
) {
  const { client, stream } = useAccess();
  const queries = useQueryClient();
  const listener = useRef(listen);
  listener.current = listen;
  const key = ["access", client?.base, "account", address];

  useEffect(() => {
    if (!stream || !address) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const refresh = () => {
      // One read for a burst of changes.
      timer ??= setTimeout(() => {
        timer = undefined;
        void queries.invalidateQueries({ queryKey: ["access", client?.base, "account", address] });
      }, 150);
    };
    const channel = { channel: "account", account: address } as const;
    stream.subscribe(channel);
    const unlisten = stream.listen((event) => {
      if (event.type === "account" && event.account.toLowerCase() === address.toLowerCase()) {
        listener.current?.(event);
        refresh();
      } else if (event.type === "open" || event.type === "lagged") {
        refresh();
      }
    });
    return () => {
      if (timer) clearTimeout(timer);
      unlisten();
      stream.unsubscribe(channel);
    };
  }, [client, stream, address, queries]);

  return useQuery({
    queryKey: key,
    queryFn: () => (client as AccessClient).account(address as Address),
    enabled: client !== undefined && address !== undefined,
    refetchInterval: 5_000,
  });
}

export function useWithdrawals(address: Address | undefined) {
  const { client } = useAccess();
  return useQuery({
    queryKey: ["access", client?.base, "withdrawals", address],
    queryFn: () => (client as AccessClient).withdrawals(address as Address),
    enabled: client !== undefined && address !== undefined,
    refetchInterval: 10_000,
  });
}

export function useAccountHistory(address: Address | undefined) {
  const { client } = useAccess();
  return useQuery({
    queryKey: ["access", client?.base, "history", address],
    queryFn: () => (client as AccessClient).accountHistory(address as Address, { limit: 100 }),
    enabled: client !== undefined && address !== undefined,
    refetchInterval: 15_000,
  });
}

/** Decimals of a token, read from the token itself; 6 until it answers. */
export function useDecimals(token: Address | undefined, chainId: number): number {
  const read = useReadContract({
    address: token,
    abi: erc20Abi,
    functionName: "decimals",
    chainId: chainId as never,
    query: { enabled: token !== undefined, staleTime: Number.POSITIVE_INFINITY },
  });
  return typeof read.data === "number" ? read.data : 6;
}

/** The stream of the node in use, for a component that listens itself. */
export function useStream(): AccessStream | undefined {
  return useAccess().stream;
}
